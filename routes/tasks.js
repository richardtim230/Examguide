import express from "express";
import Task from "../models/Task.js";
import User from "../models/User.js";
import { awardTaskPoints } from "../utils/awardTaskPoints.js";
import { authenticate } from "../middleware/authenticate.js";
import Post from "../models/Post.js";
import Resources from "../models/Resources.js";
import ExamSet from "../models/ExamSet.js";
import CbtQuestion from "../models/CbtQuestion.js";
const router = express.Router();

/**
 * GET: All tasks (admin only) - supports filters (status, activityType, user, level, faculty, department, sex, q)
 * This endpoint returns paginated tasks and populates basic user info.
 */
router.get("/", authenticate, async (req, res) => {
  try {
    if (req.user.role !== "admin") {
      return res.status(403).json({ message: "Forbidden" });
    }

    const {
      status,
      activityType,
      user, // explicit user id
      level,
      faculty,
      department,
      sex,
      q, // free text search on title/description
      page = 1,
      limit = 100
    } = req.query;

    const taskQuery = {};
    if (status) taskQuery.status = status;
    if (activityType) taskQuery.activityType = activityType;

    // If explicit user ID provided, use it directly
    if (user) {
      taskQuery.user = user;
    } else {
      // If any user-related filters provided, find matching users first.
      const userFilters = {};
      if (level) userFilters.level = level;
      if (faculty) userFilters.faculty = faculty;
      if (department) userFilters.department = department;

      let userIds = null;

      if (Object.keys(userFilters).length || sex) {
        const userQuery = { ...userFilters };
        if (sex) {
          // accept sex or gender field names
          userQuery.$or = [{ sex }, { gender: sex }];
        }
        const users = await User.find(userQuery).select("_id").lean();
        userIds = users.map(u => u._id);
        if (!userIds.length) {
          return res.json({ meta: { page: 1, limit: 0, total: 0, pages: 0 }, tasks: [] });
        }
        taskQuery.user = { $in: userIds };
      }
    }

    // Text search on title/description (simple regex)
    if (q && q.trim()) {
      const reg = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      taskQuery.$or = taskQuery.$or || [];
      taskQuery.$or.push({ title: reg }, { description: reg });
    }

    const pg = Math.max(1, parseInt(page, 10) || 1);
    const lim = Math.max(1, Math.min(1000, parseInt(limit, 10) || 100));

    const [tasks, total] = await Promise.all([
      Task.find(taskQuery)
        .sort({ createdAt: -1 })
        .skip((pg - 1) * lim)
        .limit(lim)
        .populate("user", "fullname username email faculty department level sex")
        .lean(),
      Task.countDocuments(taskQuery)
    ]);

    res.json({
      meta: { page: pg, limit: lim, total, pages: Math.ceil(total / lim) },
      tasks
    });
  } catch (e) {
    console.error("GET /api/tasks error:", e);
    res.status(500).json({ error: e.message });
  }
});

/**
 * GET /match-users
 * Admin-only. Return number (and optional sample) of users matching filters:
 * Query params: level, faculty, department, sex, q (search by name/email/username), limitSample
 */
router.get("/match-users", authenticate, async (req, res) => {
  try {
    if (req.user.role !== "admin") return res.status(403).json({ message: "Forbidden" });

    const { level, faculty, department, sex, q, limitSample = 20 } = req.query;
    const userQuery = {};
    if (level) userQuery.level = level;
    if (faculty) userQuery.faculty = faculty;
    if (department) userQuery.department = department;
    if (sex) userQuery.$or = [{ sex }, { gender: sex }];

    if (q && q.trim()) {
      const reg = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      userQuery.$or = userQuery.$or || [];
      userQuery.$or.push({ fullname: reg }, { username: reg }, { email: reg });
    }

    const total = await User.countDocuments(userQuery);
    const sample = await User.find(userQuery).limit(parseInt(limitSample, 10)).select("_id fullname username email level faculty department sex").lean();

    res.json({ total, sample });
  } catch (e) {
    console.error("GET /api/tasks/match-users error:", e);
    res.status(500).json({ error: e.message });
  }
});

/**
 * POST: Create a single Task (existing behavior)
 * If body.user provided, must be same as req.user or admin.
 */
router.post("/", authenticate, async (req, res) => {
  try {
    const userId = req.body.user || req.user.id;
    if (userId !== req.user.id && req.user.role !== "admin") {
      return res.status(403).json({ message: "Forbidden" });
    }
    const task = await Task.create({ ...req.body, user: userId });
    res.status(201).json(task);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});


router.post("/bulk", authenticate, async (req, res) => {
  try {
    if (req.user.role !== "admin") return res.status(403).json({ message: "Forbidden" });

    const {
      title,
      description = "",
      points = 0,
      activityType = "custom",
      meta = {},
      dueDate,
      userIds,
      filters,
      skipIfExists = false,
      maxUsers = process.env.MAX_BULK_USERS ? parseInt(process.env.MAX_BULK_USERS, 10) : 2000
    } = req.body;

    if (!title) return res.status(400).json({ message: "title is required" });

    // Resolve target users
    let targets = [];
    if (Array.isArray(userIds) && userIds.length) {
      // sanitize and unique
      const uniq = [...new Set(userIds.map(String))];
      targets = await User.find({ _id: { $in: uniq } }).select("_id").lean();
    } else if (filters && Object.keys(filters).length) {
      const { level, faculty, department, sex, q } = filters;
      const userQuery = {};
      if (level) userQuery.level = level;
      if (faculty) userQuery.faculty = faculty;
      if (department) userQuery.department = department;
      if (sex) userQuery.$or = [{ sex }, { gender: sex }];
      if (q && q.trim()) {
        const reg = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
        userQuery.$or = userQuery.$or || [];
        userQuery.$or.push({ fullname: reg }, { username: reg }, { email: reg });
      }
      targets = await User.find(userQuery).select("_id").lean();
    } else {
      return res.status(400).json({ message: "Provide userIds array or filters object to select users" });
    }

    if (!targets.length) return res.status(200).json({ message: "No users matched filters", totalMatched: 0, created: 0 });

    if (targets.length > maxUsers) {
      return res.status(413).json({ message: `Matched ${targets.length} users which exceeds max allowed (${maxUsers}). Narrow your filters.` });
    }

    const targetIds = targets.map(u => u._id);

    // If skipIfExists: find existing tasks with same title
    let existingMap = {};
    if (skipIfExists) {
      const existing = await Task.find({ user: { $in: targetIds }, title: title }).select("user title status").lean();
      existing.forEach(e => {
        // only consider non-done as "exists"
        if (!e.status || e.status !== "done") existingMap[String(e.user)] = true;
      });
    }

    // Build docs
    const docs = [];
    for (const uid of targetIds) {
      if (skipIfExists && existingMap[String(uid)]) continue;
      docs.push({
        user: uid,
        title,
        description,
        points,
        activityType,
        meta,
        dueDate,
        status: "active"
      });
    }

    if (!docs.length) {
      return res.status(200).json({ message: "No tasks to create after applying skipIfExists", totalMatched: targetIds.length, created: 0 });
    }

    // Insert many (unordered to continue on errors)
    const inserted = await Task.insertMany(docs, { ordered: false });
    res.status(201).json({
      message: "Bulk tasks created",
      totalMatched: targetIds.length,
      created: inserted.length,
      skipped: targetIds.length - docs.length,
      createdSample: inserted.slice(0, 10)
    });
  } catch (e) {
    console.error("POST /api/tasks/bulk error:", e);
    // If insertMany threw a BulkWriteError, try to extract insertedCount
    if (e && e.insertedDocs) {
      return res.status(201).json({
        message: "Bulk partial success",
        created: e.insertedDocs.length,
        error: e.message
      });
    }
    res.status(500).json({ error: e.message });
  }
});

/**
 * POST /api/tasks/auto-allocate
 * Automatic credit point allocation for active task completions (e.g., article reading, quizzes, resources).
 */
router.post("/auto-allocate", authenticate, async (req, res) => {
  try {
    const { taskId, expectedPoints } = req.body;
    const userId = req.user.id;

    if (!taskId) {
      return res.status(400).json({ success: false, message: "taskId is required" });
    }

    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ success: false, message: "User not found" });
    }

    let pointsToAward = Number(expectedPoints) || 0;
    let rewardKey = `task:${taskId}`;
    let activityType = "task";
    let title = "Task Completed";

    // -------------------------------------------------------------
    // CASE 1: Standard Mongoose ObjectId (Task Document in DB)
    // -------------------------------------------------------------
    if (taskId.match(/^[0-9a-fA-F]{24}$/)) {
      const task = await Task.findById(taskId);

      if (task) {
        if (task.user.toString() !== userId && req.user.role !== "admin") {
          return res.status(403).json({ success: false, message: "Forbidden" });
        }

        if (task.status === "done") {
          return res.status(400).json({
            success: false,
            message: "Credit points have already been awarded for this task."
          });
        }

        task.status = "done";
        task.completedAt = new Date();
        await task.save();

        pointsToAward = task.points || pointsToAward;
        rewardKey = task.meta?.key || `task:${task._id}`;
        activityType = task.activityType || "task";
        title = task.title || "Task completed";

        await awardTaskPoints(user, pointsToAward, {
          key: rewardKey,
          type: activityType,
          title,
          by: String(userId),
          referenceId: task._id.toString()
        });

        return res.json({
          success: true,
          message: `🎉 ${pointsToAward} credit points allocated!`,
          pointsAwarded: pointsToAward
        });
      }
    }

    // -------------------------------------------------------------
    // CASE 2: Dynamic Article Reading Task (Prefix: "article_")
    // -------------------------------------------------------------
    if (taskId.startsWith("article_")) {
      const postId = taskId.replace("article_", "");
      const completedArticles = new Set((user.completedArticles || []).map(String));

      if (completedArticles.has(postId)) {
        return res.status(400).json({
          success: false,
          message: "You have already earned points for reading this article."
        });
      }

      const post = await Post.findOne({ _id: postId, status: "Published", rewardEnabled: true }).lean();
      if (!post) {
        return res.status(404).json({ success: false, message: "Article not found or not reward-enabled" });
      }
      const readingTask = await Task.findOne({ user: userId, action: "read_post", targetModel: "Post", target: postId }).sort({ createdAt: -1 });
      if (!readingTask || !readingTask.startedAt) return res.status(400).json({ success: false, message: "Start this article from the earning page first." });
      if (readingTask.expiresAt && new Date(readingTask.expiresAt) <= new Date()) return res.status(410).json({ success: false, message: "This daily reading task has expired." });
      const requiredSeconds = Math.max(15, Number(readingTask.meta?.requiredSeconds) || 120);
      const elapsedSeconds = Math.floor((Date.now() - new Date(readingTask.startedAt).getTime()) / 1000);
      if (elapsedSeconds < requiredSeconds) return res.status(400).json({ success: false, remainingSeconds: requiredSeconds - elapsedSeconds, message: `Keep reading for ${requiredSeconds - elapsedSeconds} more seconds.` });

      // Backend security validation for points
      let verifiedPoints = post.rewardPoints || 20;
      if (post.category === "Academics") verifiedPoints = Math.max(verifiedPoints, 30);
      if (post.category === "Opportunities") verifiedPoints = Math.max(verifiedPoints, 25);
      if (post.category === "Scholarships") verifiedPoints = Math.max(verifiedPoints, 35);
      if (post.category === "Tips & Hacks") verifiedPoints = Math.max(verifiedPoints, 20);

      pointsToAward = verifiedPoints;
      rewardKey = `article:${postId}`;
      activityType = "article";
      title = `Read: ${post.title}`;

      // Mark article as completed on user record
      await User.findByIdAndUpdate(userId, {
        $addToSet: { completedArticles: postId }
      });

      await awardTaskPoints(user, pointsToAward, {
        key: rewardKey,
        type: activityType,
        title,
        by: String(userId),
        referenceId: postId
      });
      await User.updateOne({ _id: userId }, { $addToSet: { completedArticles: postId } });
      await Task.updateOne({ _id: readingTask._id }, { $set: { status: "done", verificationStatus: "verified", rewardGranted: true, completedAt: new Date(), "completionData.duration": elapsedSeconds } });

      return res.json({
        success: true,
        message: `🎉 ${pointsToAward} credit points allocated for reading!`,
        pointsAwarded: pointsToAward
      });
    }

    // -------------------------------------------------------------
    // CASE 3: Dynamic Resource Task (Prefix: "resource_")
    // -------------------------------------------------------------
    if (taskId.startsWith("resource_")) {
      const resourceId = taskId.replace("resource_", "");
      const completedRewards = new Set([
        ...(user.rewardHistory?.reading || []).map(r => r.key),
        ...(user.rewardHistory?.practiced || []).map(r => r.key),
        ...(user.rewardHistory?.bonus || []).map(r => r.key)
      ]);

      rewardKey = `resource:${resourceId}`;
      if (completedRewards.has(rewardKey)) {
        return res.status(400).json({
          success: false,
          message: "Points already claimed for this study resource."
        });
      }

      const resource = await Resources.findById(resourceId).lean();
      if (!resource) {
        return res.status(404).json({ success: false, message: "Resource not found" });
      }

      let verifiedPoints = 25;
      if (resource.level && resource.level === user.level) verifiedPoints += 10;

      pointsToAward = verifiedPoints;
      activityType = "resource";
      title = `Studied ${resource.title}`;

      await awardTaskPoints(user, pointsToAward, {
        key: rewardKey,
        type: activityType,
        title,
        by: String(userId),
        referenceId: resourceId
      });

      return res.json({
        success: true,
        message: `🎉 ${pointsToAward} credit points allocated!`,
        pointsAwarded: pointsToAward
      });
    }

    // -------------------------------------------------------------
    // CASE 4: Dynamic Quiz/CBT Task (Prefix: "quiz_")
    // -------------------------------------------------------------
    if (taskId.startsWith("quiz_")) {
      const examSetId = taskId.replace("quiz_", "");
      rewardKey = `quiz:${examSetId}`;

      const completedRewards = new Set([
        ...(user.rewardHistory?.reading || []).map(r => r.key),
        ...(user.rewardHistory?.practiced || []).map(r => r.key),
        ...(user.rewardHistory?.bonus || []).map(r => r.key)
      ]);

      if (completedRewards.has(rewardKey)) {
        return res.status(400).json({
          success: false,
          message: "Points already claimed for this quiz."
        });
      }

      const exam = await ExamSet.findById(examSetId).lean();
      if (!exam) {
        return res.status(404).json({ success: false, message: "Quiz not found" });
      }

      const totalQuestions = await CbtQuestion.countDocuments({ examSet: examSetId });
      pointsToAward = Math.min(100, totalQuestions || pointsToAward);
      activityType = "quiz";
      title = `Practiced ${exam.subject}`;

      await awardTaskPoints(user, pointsToAward, {
        key: rewardKey,
        type: activityType,
        title,
        by: String(userId),
        referenceId: examSetId
      });

      return res.json({
        success: true,
        message: `🎉 ${pointsToAward} credit points allocated!`,
        pointsAwarded: pointsToAward
      });
    }

    // -------------------------------------------------------------
    // CASE 5: Daily Login Task
    // -------------------------------------------------------------
    if (taskId === "daily_login") {
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
      const todayTask = (user.dailyTasks || []).find(d => d.date === today);

      if (todayTask?.done?.includes("daily_login")) {
        return res.status(400).json({
          success: false,
          message: "Daily login reward already claimed for today."
        });
      }

      pointsToAward = 5;
      activityType = "login";
      title = "Daily Login";

      await User.updateOne(
        { _id: userId, "dailyTasks.date": today },
        { $addToSet: { "dailyTasks.$.done": "daily_login" } }
      );

      await awardTaskPoints(user, pointsToAward, {
        key: "daily_login",
        type: activityType,
        title,
        by: String(userId)
      });

      return res.json({
        success: true,
        message: `🎉 ${pointsToAward} daily login points allocated!`,
        pointsAwarded: pointsToAward
      });
    }

    // -------------------------------------------------------------
    // CASE 6: Fallback Generic / Custom Task Handler
    // -------------------------------------------------------------
    if (pointsToAward <= 0) {
      return res.status(400).json({ success: false, message: "Invalid allocation points" });
    }

    await awardTaskPoints(user, pointsToAward, {
      key: rewardKey,
      type: "custom",
      title,
      by: String(userId)
    });

    return res.json({
      success: true,
      message: `🎉 ${pointsToAward} credit points allocated!`,
      pointsAwarded: pointsToAward
    });

  } catch (err) {
    console.error("POST /api/tasks/auto-allocate error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});


// Start a server-tracked article-reading task.
router.post("/reading/start", authenticate, async (req, res) => {
  try {
    const { postId, requiredSeconds = 120 } = req.body || {};
    if (!postId || !/^[0-9a-fA-F]{24}$/.test(String(postId))) return res.status(400).json({ success: false, message: "A valid postId is required." });
    const post = await Post.findOne({ _id: postId, status: "Published", rewardEnabled: true }).lean();
    if (!post) return res.status(404).json({ success: false, message: "This article is not eligible for a reading reward." });
    const existingReward = await User.findOne({ _id: req.user.id, "rewardHistory.key": `article:${postId}` }).select("_id").lean();
    if (existingReward) return res.json({ success: true, alreadyCompleted: true, message: "This article has already been rewarded." });
    const seconds = Math.max(15, Math.min(1800, Number(requiredSeconds) || 120));
    const now = new Date();
    const lagosDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
    const dayEnd = new Date(`${lagosDate}T23:59:59.999+01:00`);
    let task = await Task.findOne({ user: req.user.id, action: "read_post", targetModel: "Post", target: postId, status: { $nin: ["done", "cancelled", "overdue"] }, $or: [{ expiresAt: { $exists: false } }, { expiresAt: null }, { expiresAt: { $gt: now } }] });
    if (!task) {
      task = await Task.create({
        user: req.user.id, activityType: "reading", action: "read_post", targetModel: "Post", target: postId,
        title: `Read: ${post.title || "Article"}`, points: Number(post.rewardPoints) || 20,
        status: "active", verificationStatus: "pending", source: "system",
        startedAt: now, expiresAt: dayEnd,
        meta: { key: `article:${postId}`, requiredSeconds: seconds }
      });
    } else if (!task.startedAt) {
      task.startedAt = new Date();
      task.meta = { ...(task.meta || {}), requiredSeconds: seconds };
      await task.save();
    }
    return res.json({ success: true, taskId: task._id, requiredSeconds: seconds, startedAt: task.startedAt });
  } catch (err) {
    console.error("Reading task start error:", err);
    return res.status(500).json({ success: false, message: "Could not start reading task." });
  }
});

// Complete the article task after the server-side reading duration has elapsed.
router.post("/reading/complete", authenticate, async (req, res) => {
  try {
    const { postId } = req.body || {};
    if (!postId || !/^[0-9a-fA-F]{24}$/.test(String(postId))) return res.status(400).json({ success: false, message: "A valid postId is required." });
    const post = await Post.findOne({ _id: postId, status: "Published", rewardEnabled: true }).lean();
    if (!post) return res.status(404).json({ success: false, message: "Article not found or not reward-enabled." });
    const task = await Task.findOne({ user: req.user.id, action: "read_post", targetModel: "Post", target: postId }).sort({ createdAt: -1 });
    if (!task || !task.startedAt) return res.status(400).json({ success: false, message: "Start this reading task from the earning page first." });
    if (task.expiresAt && new Date(task.expiresAt) <= new Date()) return res.status(410).json({ success: false, message: "This daily reading task has expired. A new task may be assigned tomorrow." });
    if (task.status === "done" || task.rewardGranted) return res.json({ success: true, alreadyCompleted: true, message: "This article has already been rewarded." });
    const requiredSeconds = Math.max(15, Number(task.meta?.requiredSeconds) || 120);
    const elapsedSeconds = Math.floor((Date.now() - new Date(task.startedAt).getTime()) / 1000);
    if (elapsedSeconds < requiredSeconds) return res.status(400).json({ success: false, remainingSeconds: requiredSeconds - elapsedSeconds, message: `Keep reading for ${requiredSeconds - elapsedSeconds} more seconds.` });
    let points = Number(post.rewardPoints) || 20;
    if (post.category === "Academics") points = Math.max(points, 30);
    if (post.category === "Opportunities") points = Math.max(points, 25);
    if (post.category === "Scholarships") points = Math.max(points, 35);
    if (post.category === "Tips & Hacks") points = Math.max(points, 20);
    const updatedUser = await awardTaskPoints(req.user.id, points, {
      key: `article:${postId}`, type: "reading", title: `Read: ${post.title || "Article"}`,
      referenceId: String(postId), by: String(req.user.id)
    });
    await User.updateOne({ _id: req.user.id }, { $addToSet: { completedArticles: postId } });
    await Task.updateOne({ _id: task._id, user: req.user.id }, { $set: { status: "done", verificationStatus: "verified", rewardGranted: true, completedAt: new Date(), "completionData.duration": elapsedSeconds } });
    return res.json({ success: true, pointsAwarded: points, totalPoints: updatedUser.points, message: "Article completed and reward credited." });
  } catch (err) {
    console.error("Reading task completion error:", err);
    return res.status(500).json({ success: false, message: "Could not complete reading task." });
  }
});

    router.get("/user/:id", authenticate, async (req, res) => {
    try {
        if (req.user.id !== req.params.id && req.user.role !== "admin") {
            return res.status(403).json({ message: "Forbidden" });
        }

        const user = await User.findById(req.params.id).lean();
        if (!user) return res.status(404).json({ message: "User not found" });

        const { status, activityType } = req.query;
        const manualTasks = await Task.find({
            user: user._id,
            ...(status && { status }),
            ...(activityType && { activityType }),
            $or: [{ expiresAt: { $exists: false } }, { expiresAt: null }, { expiresAt: { $gt: new Date() } }]
        }).lean();

        const generatedTasks = [];
        const completedArticles = new Set((user.completedArticles || []).map(String));
        const rewardEntries = Array.isArray(user.rewardHistory) ? user.rewardHistory : [];
        const completedRewards = new Set(rewardEntries.flatMap(r => [r?.key, r?.referenceId].filter(Boolean).map(String)));
        const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
        const todayTask = (user.dailyTasks || []).find(d => d.date === today);
        const completedToday = new Set(todayTask?.done || []);

        const profileFields = [user.fullname, user.username, user.email, user.profilePic, user.faculty, user.department, user.level, user.bio];
        const profilePercent = Math.round((profileFields.filter(Boolean).length / profileFields.length) * 100);

        if (!completedToday.has("daily_login")) {
            generatedTasks.push({
                _id: "daily_login",
                title: "Daily Login",
                description: "Open the app today.",
                activityType: "login",
                status: "active",
                points: 5,
                priority: 1,
                createdAt: new Date(),
                meta: { icon: "login", key: "daily_login" }
            });
        }

        if (profilePercent < 100 && !completedRewards.has("profile_complete")) {
            generatedTasks.push({
                _id: "profile_complete",
                title: "Complete your profile",
                description: `Your profile is ${profilePercent}% complete.`,
                activityType: "profile",
                status: "active",
                points: 30,
                priority: 2,
                createdAt: new Date(),
                meta: { progress: profilePercent, key: "profile_complete" }
            });
        }

        if ((user.totalReferrals || 0) < 1 && !completedRewards.has("refer_friend")) {
            generatedTasks.push({
                _id: "refer_friend",
                title: "Invite your first friend",
                description: "Refer a student. Your reward is pending until they verify their email, verify a bank account, and successfully deposit at least ₦500.",
                activityType: "referral",
                status: "active",
                points: user.role === "ambassador" ? 30 : 15,
                priority: 3,
                createdAt: new Date(),
                meta: { referralCode: user.referralCode, key: "refer_friend" }
            });
        }

        const posts = await Post.find({ status: "Published", rewardEnabled: true })
            .sort({ createdAt: -1 })
            .limit(20)
            .select("title content category imageUrl rewardPoints minimumReadTime createdAt")
            .lean();

        for (const post of posts) {
            if (completedArticles.has(String(post._id)) || completedRewards.has(`article:${post._id}`)) continue;

            let points = post.rewardPoints || 20;
            if (post.category === "Academics") points = Math.max(points, 30);
            if (post.category === "Opportunities") points = Math.max(points, 25);
            if (post.category === "Scholarships") points = Math.max(points, 35);
            if (post.category === "Tips & Hacks") points = Math.max(points, 20);

            generatedTasks.push({
                _id: `article_${post._id}`,
                title: `Read: ${post.title}`,
                description: (post.content || "").replace(/<[^>]+>/g, "").substring(0, 180),
                activityType: "article",
                status: "active",
                points,
                priority: 5,
                createdAt: post.createdAt,
                image: post.imageUrl,
                meta: {
                    key: `article:${post._id}`,
                    postId: post._id,
                    readTime: post.minimumReadTime || 60,
                    url: `/blog-details.html?id=${post._id}`
                }
            });
        }

        const resources = await Resources.find({
            published: true,
            $or: [
                { visibility: "public" },
                { visibility: "campus", institution: user.institution },
                { visibility: "department", faculty: user.faculty, department: user.department }
            ]
        }).sort({ createdAt: -1 }).limit(20).lean();

        for (const resource of resources) {
            if (completedRewards.has(`resource:${resource._id}`)) continue;

            let score = 25;
            if (resource.level && resource.level === user.level) score += 10;

            generatedTasks.push({
                _id: `resource_${resource._id}`,
                title: `Study ${resource.title}`,
                description: resource.description || resource.subtitle || "",
                activityType: "resource",
                status: "active",
                points: score,
                priority: 6,
                createdAt: resource.createdAt,
                image: resource.cover?.url,
                meta: {
                    key: `resource:${resource._id}`,
                    resourceId: resource._id,
                    resourceType: resource.resourceType,
                    faculty: resource.faculty,
                    department: resource.department,
                    level: resource.level
                }
            });
        }

        const examSets = await ExamSet.find({ examType: "cbt" })
            .sort({ createdAt: -1 })
            .limit(15)
            .lean();

        for (const exam of examSets) {
            if (completedRewards.has(`quiz:${exam._id}`)) continue;

            const totalQuestions = await CbtQuestion.countDocuments({ examSet: exam._id });
            if (!totalQuestions) continue;

            generatedTasks.push({
                _id: `quiz_${exam._id}`,
                title: `Practice ${exam.subject}`,
                description: exam.title,
                activityType: "quiz",
                status: "active",
                points: Math.min(100, totalQuestions),
                priority: 7,
                createdAt: exam.createdAt,
                meta: {
                    key: `quiz:${exam._id}`,
                    examSetId: exam._id,
                    subject: exam.subject,
                    questions: totalQuestions,
                    duration: exam.duration
                }
            });
        }

        const manualIds = new Set();
        for (const task of manualTasks) {
            manualIds.add(String(task._id));
            if (task.meta?.key) manualIds.add(task.meta.key);
            if (task.status === "done") completedRewards.add(task.meta?.key || String(task._id));
        }

        const merged = [...manualTasks];
        for (const task of generatedTasks) {
            if (task.meta?.key && completedRewards.has(task.meta.key)) continue;

            const exists = merged.some(existing => {
                if (existing.meta?.key && task.meta?.key) return existing.meta.key === task.meta.key;
                return existing.activityType === task.activityType && existing.title === task.title;
            });

            if (!exists) merged.push(task);
        }

        merged.sort((a, b) => {
            const pa = a.priority || 999;
            const pb = b.priority || 999;
            if (pa !== pb) return pa - pb;
            return new Date(b.createdAt) - new Date(a.createdAt);
        });



const filtered = merged.filter(task => {
    if (status && task.status !== status) return false;
    if (activityType && task.activityType !== activityType) return false;
    return true;
});

if (
    user.dailyTaskPool &&
    user.dailyTaskPool.date === today &&
    Array.isArray(user.dailyTaskPool.tasks)
) {
    const activePool = user.dailyTaskPool.tasks.filter(task => {
        const key = String(task.meta?.key || task._id || "");
        if (["done", "cancelled", "overdue"].includes(String(task.status || "").toLowerCase())) return false;
        if (key && (completedRewards.has(key) || completedRewards.has(`task:${key}`))) return false;
        if (String(task._id) === "daily_login" && completedToday.has("daily_login")) return false;
        return true;
    }).slice(0, 5);
    if (activePool.length !== user.dailyTaskPool.tasks.length) {
        await User.findByIdAndUpdate(user._id, { $set: { "dailyTaskPool.tasks": activePool } });
    }
    return res.json(activePool);
}

// First request today: create today's task list
const todaysTasks = filtered
    .filter(task => task.status !== "done" && task.status !== "cancelled")
    .slice(0, 5)
    .map(task => ({ ...task, expiresAt: new Date(`${today}T23:59:59.999+01:00`) }));

// Save it
await User.findByIdAndUpdate(user._id, {
    dailyTaskPool: {
        date: today,
        tasks: todaysTasks
    }
});

return res.json(todaysTasks);

    } catch (err) {
        console.error(err);
        res.status(500).json({ error: err.message });
    }
});
// PATCH: Update a task (status, progress, etc.)
router.patch("/:taskId", authenticate, async (req, res) => {
  try {
    const task = await Task.findById(req.params.taskId);

    if (!task) {
      return res.status(404).json({ error: "Task not found" });
    }

    if (
      task.user.toString() !== req.user.id &&
      req.user.role !== "admin"
    ) {
      return res.status(403).json({ message: "Forbidden" });
    }

    const wasCompleted = task.status === "done";

    Object.assign(task, req.body);

    if (req.body.status === "done" && !task.completedAt) {
      task.completedAt = new Date();
    }

    await task.save();

    // Award points only once
    if (!wasCompleted && task.status === "done") {
      const user = await User.findById(task.user);

      if (user) {
await awardTaskPoints(user, task.points || 0, {
  key: `task:${task._id}`,
  type: task.activityType || "task",
  title: task.title || "Task completed",
  by: String(req.user.id),
  referenceId: task._id.toString()
});
      }
    }

    res.json(task);

  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// DELETE: Remove a task (owner or admin)
router.delete("/:taskId", authenticate, async (req, res) => {
  try {
    const task = await Task.findById(req.params.taskId);
    if (!task) return res.status(404).json({ error: "Task not found" });

    if (task.user.toString() !== req.user.id && req.user.role !== "admin") {
      return res.status(403).json({ message: "Forbidden" });
    }

    await task.remove();
    res.json({ message: "Task deleted" });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// [OPTIONAL] GET: Single task details
router.get("/:taskId", authenticate, async (req, res) => {
  try {
    const task = await Task.findById(req.params.taskId);
    if (!task) return res.status(404).json({ error: "Task not found" });
    if (task.user.toString() !== req.user.id && req.user.role !== "admin") {
      return res.status(403).json({ message: "Forbidden" });
    }
    res.json(task);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

export default router;
