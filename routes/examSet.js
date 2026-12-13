// ============ routes/examSet.js ============

import express from "express";
import mongoose from "mongoose";
import ExamSet from "../models/ExamSet.js";
import CbtQuestion from "../models/CbtQuestion.js";
import ExamReport from "../models/ExamReport.js";
import Department from "../models/Department.js";
import { authenticate } from "../middleware/authenticate.js";
import { sendNotificationToAllUsers } from "../services/notificationService.js";

const router = express.Router();

/**
 * Create an ExamSet
 * POST /api/exam-set
 */
router.post("/", authenticate, async (req, res) => {
  try {
    const {
      subject,
      title,
      accessCode,
      duration,
      examType,
      examCategory,
      institutionName = "",
      studyLevel = "",
      academicLevel = "",
      departmentId = null
    } = req.body;
    let { tags } = req.body;

    if (!subject || !title || !accessCode) {
      return res.status(400).json({
        error: "Missing required fields"
      });
    }

    // Validate the examination classification sent by the uploader.
    const allowedCategories = [
      "University",
      "Polytechnic",
      "College",
      "Post-UTME",
      "WAEC",
      "NECO",
      "JAMB"
    ];

    if (!allowedCategories.includes(examCategory)) {
      return res.status(400).json({
        error: "A valid examCategory is required"
      });
    }

    if (examCategory === "University") {
      if (!String(institutionName).trim()) {
        return res.status(400).json({ error: "University name is required for University exams" });
      }
      if (!["Undergraduate", "Postgraduate"].includes(studyLevel)) {
        return res.status(400).json({
          error: "University exams must be classified as Undergraduate or Postgraduate"
        });
      }

      if (
        studyLevel === "Undergraduate" &&
        !["100", "200", "300", "400", "500"].includes(String(academicLevel))
      ) {
        return res.status(400).json({
          error: "Undergraduate exams must have an academicLevel from 100 to 500"
        });
      }

      if (studyLevel === "Postgraduate" && academicLevel) {
        return res.status(400).json({
          error: "Postgraduate exams must not have an undergraduate academicLevel"
        });
      }
    } else if (studyLevel || academicLevel) {
      return res.status(400).json({
        error: "studyLevel and academicLevel are only applicable to University exams"
      });
    }

    const normalizedStudyLevel = examCategory === "University" ? studyLevel : "";
    const normalizedAcademicLevel =
      examCategory === "University" && studyLevel === "Undergraduate"
        ? String(academicLevel)
        : "";

    let tagsArr = [];

    if (Array.isArray(tags)) {
      tagsArr = tags.filter(Boolean);
    } else if (typeof tags === "string" && tags.length) {
      tagsArr = tags
        .split(",")
        .map(t => t.trim())
        .filter(Boolean);
    }

    // Add classification tags for compatibility with existing tag-based filters.
    const classificationTags = [
      `exam-category:${examCategory.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`
    ];

    if (normalizedStudyLevel) {
      classificationTags.push(`study-level:${normalizedStudyLevel.toLowerCase()}`);
    }

    if (normalizedAcademicLevel) {
      classificationTags.push(`academic-level:${normalizedAcademicLevel}`);
    }

    tagsArr = [...new Set([...tagsArr, ...classificationTags])];

    const existing = await ExamSet.findOne({ accessCode });

    if (existing) {
      return res.status(409).json({
        error: "Access code already exists"
      });
    }

    if (departmentId) {
      if (!mongoose.Types.ObjectId.isValid(String(departmentId))) {
        return res.status(400).json({ error: "Invalid departmentId" });
      }
      const department = await Department.findById(departmentId).select("staff");
      if (!department) return res.status(404).json({ error: "Department not found" });
      const userId = String(req.user?._id || req.user?.id || "");
      const isGlobalAdmin = ["admin", "superadmin"].includes(String(req.user?.role || "").toLowerCase());
      const staff = department.staff.find(item => String(item.user) === userId);
      if (!isGlobalAdmin && !staff) return res.status(403).json({ error: "You are not assigned to this department" });
    }

    const createdBy = req.user?._id || req.user?.id;

    if (!createdBy) {
      return res.status(401).json({
        error: "Unable to determine authenticated user"
      });
    }

    const set = await ExamSet.create({
      subject: subject.trim(),
      title: title.trim(),
      accessCode: accessCode.trim(),
      duration: duration ? Number(duration) : 3600,
      tags: tagsArr,
      examCategory,
      institutionName: examCategory === "University" ? String(institutionName).trim() : "",
      studyLevel: normalizedStudyLevel,
      academicLevel: normalizedAcademicLevel,
      examType: examType || "cbt",
      departmentId: departmentId || null,
      createdBy
    });

    try {
      const notificationPayload = {
        title: `🎓 New Mock Exam Available!`,
        message: `${subject} - ${title}`,
        image: "https://oau.examguard.com.ng/logo.png",
        icon: "https://oau.examguard.com.ng/logo.png",
        url: `https://oau.examguard.com.ng/tutor/mock.html?accessCode=${set.accessCode}`,
        type: "exam",
        examCode: set.accessCode
      };

      await sendNotificationToAllUsers(notificationPayload);
    } catch (notifErr) {
      console.error(
        "⚠ Notification failed:",
        notifErr.message
      );
    }

    res.status(201).json(set);

  } catch (e) {
    console.error("Create ExamSet error:", e);
    res.status(500).json({
      error: e.message
    });
  }
});


/**
 * Get only ExamSets created by the logged-in user
 *
 * GET /api/exam-set/mine
 */
router.get("/mine", authenticate, async (req, res) => {
  try {
    const userId = req.user?._id || req.user?.id;

    if (!userId) {
      return res.status(401).json({
        error: "Authentication required"
      });
    }

    const filter = {
      createdBy: userId
    };

    if (req.query.subject) {
      filter.subject = req.query.subject;
    }

    if (req.query.tag) {
      filter.tags = req.query.tag;
    }

    if (req.query.tags) {
      const tagsArr = Array.isArray(req.query.tags)
        ? req.query.tags
        : req.query.tags
            .split(",")
            .map(t => t.trim())
            .filter(Boolean);

      filter.tags = {
        $in: tagsArr
      };
    }

    const sets = await ExamSet
      .find(filter)
      .populate("createdBy", "fullname username email profilePic")
      .sort({ createdAt: -1 });

    res.json(sets);

  } catch (e) {
    console.error("Fetch my ExamSets error:", e);

    res.status(500).json({
      error: e.message
    });
  }
});


/**
 * List all ExamSets
 *
 * GET /api/exam-set
 */
router.get("/", async (req, res) => {
  try {
    const filter = {};

    if (req.query.subject) {
      filter.subject = req.query.subject;
    }

    if (req.query.tag) {
      filter.tags = req.query.tag;
    }

    if (req.query.tags) {
      const tagsArr = Array.isArray(req.query.tags)
        ? req.query.tags
        : req.query.tags
            .split(",")
            .map(t => t.trim())
            .filter(Boolean);

      filter.tags = {
        $in: tagsArr
      };
    }

    const sets = await ExamSet
      .find(filter)
      .populate("createdBy", "fullname username email profilePic")
      .sort({ createdAt: -1 });

    res.json(sets);

  } catch (e) {
    console.error("Fetch ExamSets error:", e);

    res.status(500).json({
      error: e.message
    });
  }
});


/**
 * Get random ExamSets for homepage announcements
 *
 * GET /api/exam-set/random?limit=3
 */
router.get("/random", async (req, res) => {
  try {
    let limit = Number(req.query.limit) || 3;

    // Keep the limit reasonable
    limit = Math.min(Math.max(limit, 1), 10);

    const sets = await ExamSet.aggregate([
      {
        $match: {
          examType: { $in: ["cbt", "mock"] }
        }
      },
      {
        $sample: {
          size: limit
        }
      }
    ]);

    // Populate createdBy after aggregation
    const populatedSets = await ExamSet.populate(sets, {
      path: "createdBy",
      select: "fullname username email profilePic"
    });

    res.json(populatedSets);

  } catch (e) {
    console.error("Fetch random ExamSets error:", e);

    res.status(500).json({
      error: e.message
    });
  }
});
router.get("/by-access", async (req, res) => {
  try {
    const {
      accessCode
    } = req.query;

    if (!accessCode) {
      return res.status(400).json({
        error: "accessCode required"
      });
    }

    const examSet = await ExamSet
      .findOne({ accessCode: accessCode.trim() })
      .populate("createdBy", "fullname username email profilePic");

    if (!examSet) {
      return res.status(404).json({
        error: "Exam set not found"
      });
    }

    const questions = await CbtQuestion.find({
      examSet: examSet._id
    });

    res.json({
      examSet,
      questions
    });

  } catch (e) {
    console.error("Get ExamSet by access error:", e);

    res.status(500).json({
      error: e.message
    });
  }
});


/**
 * Cumulative student leaderboard and automatic achievement ranks.
 * GET /api/exam-set/leaderboard?limit=10
 * Counts each completed submitted mock/CBT attempt once per attemptId.
 * Ranking priority: tests completed, cumulative percentage points, average percentage.
 */
router.get("/leaderboard", async (req, res) => {
  try {
    const requestedLimit = Number.parseInt(req.query.limit, 10);
    const limit = Math.min(Math.max(requestedLimit || 10, 1), 50);

    // This route creates mock examinations. examType describes the format
    // (cbt, theory, or hybrid), not whether the set is a mock examination.
    // Include every supported format instead of searching for "mock".
    const eligibleExamSets = await ExamSet.find({
      examType: { $in: ["cbt", "theory", "hybrid"] }
    }).select("_id subject title examType").lean();

    if (!eligibleExamSets.length) {
      return res.json({ leaderboard: [], topScorers: [], total: 0, rankingTiers: getRankingTiers() });
    }

    const examSetIds = eligibleExamSets.map(set => set._id);
    const examSetById = new Map(eligibleExamSets.map(set => [String(set._id), set]));

    const reports = await ExamReport.find({
      examSetId: { $in: examSetIds },
      status: { $in: ["submitted", "graded"] },
      percentage: { $type: "number" },
      userId: { $exists: true, $ne: null }
    })
      .sort({ createdAt: -1 })
      .populate("userId", "fullname username profilePic")
      .select("_id userId examSetId attemptId score percentage correctAnswers totalQuestions timeSpent createdAt")
      .lean();

    const students = new Map();
    const seenAttempts = new Set();

    for (const report of reports) {
      const student = report.userId;
      if (!student?._id) continue;
      const studentId = String(student._id);
      // attemptId is optional in the schema. Use it when present, scoped to
      // the exam set; otherwise use the report document ID so valid legacy
      // submissions are still counted and separate attempts are not dropped.
      const attemptKey = report.attemptId
        ? `${studentId}:${String(report.examSetId)}:${String(report.attemptId)}`
        : `${studentId}:report:${String(report._id)}`;
      if (seenAttempts.has(attemptKey)) continue;
      seenAttempts.add(attemptKey);

      const examSet = examSetById.get(String(report.examSetId));
      if (!examSet) continue;
      const percentage = Number(report.percentage);
      if (!Number.isFinite(percentage)) continue;

      if (!students.has(studentId)) {
        students.set(studentId, {
          id: studentId,
          fullname: student.fullname || student.username || "Student",
          username: student.username || "",
          profilePic: student.profilePic || "",
          testsTaken: 0,
          cumulativeScore: 0,
          averageScore: 0,
          totalCorrectAnswers: 0,
          totalQuestions: 0,
          latestTestAt: report.createdAt || null
        });
      }

      const entry = students.get(studentId);
      entry.testsTaken += 1;
      entry.cumulativeScore += percentage;
      entry.totalCorrectAnswers += Number(report.correctAnswers || 0);
      entry.totalQuestions += Number(report.totalQuestions || 0);
    }

    const allStudents = [...students.values()].map(entry => {
      entry.cumulativeScore = Number(entry.cumulativeScore.toFixed(2));
      entry.averageScore = entry.testsTaken
        ? Number((entry.cumulativeScore / entry.testsTaken).toFixed(2))
        : 0;
      const tier = getStudentRank(entry.testsTaken);
      return { ...entry, rankLevel: tier.name, rankKey: tier.key, rankIcon: tier.icon, nextRank: tier.nextRank, testsToNextRank: tier.testsToNextRank };
    });

    allStudents.sort((a, b) =>
      b.testsTaken - a.testsTaken ||
      b.cumulativeScore - a.cumulativeScore ||
      b.averageScore - a.averageScore ||
      a.fullname.localeCompare(b.fullname)
    );

    const leaderboard = allStudents.slice(0, limit).map((entry, index) => ({ rank: index + 1, ...entry }));
    return res.json({ leaderboard, topScorers: leaderboard, total: allStudents.length, rankingTiers: getRankingTiers() });
  } catch (e) {
    console.error("Fetch cumulative mock exam leaderboard error:", e);
    return res.status(500).json({ error: "Unable to load leaderboard" });
  }
});

function getRankingTiers() {
  return [
    { key: "starter", name: "Starter", minTests: 1, maxTests: 30, icon: "🌱" },
    { key: "rising-star-1", name: "Rising Star 1", minTests: 31, maxTests: 49, icon: "⭐" },
    { key: "rising-star-2", name: "Rising Star 2", minTests: 50, maxTests: 99, icon: "🌟" },
    { key: "rising-star-3", name: "Rising Star 3", minTests: 100, maxTests: 149, icon: "🚀" },
    { key: "diamond", name: "Diamond", minTests: 150, maxTests: 299, icon: "💎" },
    { key: "emerald", name: "Emerald", minTests: 300, maxTests: 399, icon: "🟢" },
    { key: "master", name: "Master", minTests: 400, maxTests: 499, icon: "🏅" },
    { key: "doctor", name: "Doctor", minTests: 500, maxTests: 999, icon: "🎓" },
    { key: "professor", name: "Professor", minTests: 1000, maxTests: null, icon: "👑" }
  ];
}

function getStudentRank(testsTaken) {
  const tiers = getRankingTiers();
  let current = { key: "newcomer", name: "Newcomer", icon: "✨", nextRank: "Starter", testsToNextRank: Math.max(0, 1 - testsTaken) };
  for (let index = 0; index < tiers.length; index++) {
    const tier = tiers[index];
    if (testsTaken >= tier.minTests && (tier.maxTests === null || testsTaken <= tier.maxTests)) {
      const next = tiers[index + 1];
      current = {
        ...tier,
        nextRank: next ? next.name : null,
        testsToNextRank: next ? Math.max(0, next.minTests - testsTaken) : 0
      };
      break;
    }
  }
  return current;
}

/**
 * Get a single ExamSet by ID
 *
 * GET /api/exam-set/:id
 */
router.get("/:id", async (req, res) => {
  try {
    const examSet = await ExamSet
      .findById(req.params.id)
      .populate("createdBy", "fullname username email profilePic");

    if (!examSet) {
      return res.status(404).json({
        error: "Exam set not found"
      });
    }

    const questions = await CbtQuestion.find({
      examSet: examSet._id
    });

    res.json({
      examSet,
      questions
    });

  } catch (e) {
    console.error("Get ExamSet error:", e);

    res.status(500).json({
      error: e.message
    });
  }
});


/**
 * Update ExamSet
 *
 * PUT /api/exam-set/:id
 *
 * Only the owner can update it.
 */
router.put("/:id", authenticate, async (req, res) => {
  try {
    const userId = req.user?._id || req.user?.id;

    if (!userId) {
      return res.status(401).json({
        error: "Authentication required"
      });
    }

    const examSet = await ExamSet.findById(req.params.id);

    if (!examSet) {
      return res.status(404).json({
        error: "Exam set not found"
      });
    }

    if (
      !examSet.createdBy ||
      String(examSet.createdBy) !== String(userId)
    ) {
      return res.status(403).json({
        error: "You are not allowed to modify this exam set"
      });
    }

    const update = {
      ...req.body
    };

    delete update.createdBy;
    delete update.accessCode;

    if (update.tags && typeof update.tags === "string") {
      update.tags = update.tags
        .split(",")
        .map(t => t.trim())
        .filter(Boolean);
    }

    // Keep classification fields consistent when an existing set is edited.
    if (update.examCategory !== undefined) {
      const allowedCategories = [
        "University",
        "Polytechnic",
        "College",
        "Post-UTME",
        "WAEC",
        "NECO",
        "JAMB"
      ];

      if (!allowedCategories.includes(update.examCategory)) {
        return res.status(400).json({ error: "Invalid examCategory" });
      }

      if (update.examCategory === "University") {
        const nextInstitution = update.institutionName ?? examSet.institutionName;
        if (!String(nextInstitution || "").trim()) {
          return res.status(400).json({ error: "University name is required for University exams" });
        }
        update.institutionName = String(nextInstitution).trim();
        if (!["Undergraduate", "Postgraduate"].includes(update.studyLevel ?? examSet.studyLevel)) {
          return res.status(400).json({
            error: "University exams must be classified as Undergraduate or Postgraduate"
          });
        }

        update.studyLevel = update.studyLevel ?? examSet.studyLevel;
        update.academicLevel = update.academicLevel ?? examSet.academicLevel;
        if (
          update.studyLevel === "Undergraduate" &&
          !["100", "200", "300", "400", "500"].includes(String(update.academicLevel))
        ) {
          return res.status(400).json({
            error: "Undergraduate exams must have an academicLevel from 100 to 500"
          });
        }

        if (update.studyLevel === "Postgraduate") {
          update.academicLevel = "";
        }
      } else {
        update.institutionName = "";
        update.studyLevel = "";
        update.academicLevel = "";
      }

      const nextTags = Array.isArray(update.tags)
        ? update.tags
        : [...(examSet.tags || [])];

      const retainedTags = nextTags.filter(
        tag => !/^(exam-category|study-level|academic-level):/.test(String(tag))
      );

      retainedTags.push(
        `exam-category:${update.examCategory.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`
      );

      if (update.studyLevel) {
        retainedTags.push(`study-level:${update.studyLevel.toLowerCase()}`);
      }

      if (update.academicLevel) {
        retainedTags.push(`academic-level:${update.academicLevel}`);
      }

      update.tags = [...new Set(retainedTags)];
    }

    const updatedSet = await ExamSet.findByIdAndUpdate(
      req.params.id,
      update,
      {
        new: true,
        runValidators: true
      }
    ).populate(
      "createdBy",
      "fullname username email profilePic"
    );

    res.json(updatedSet);

  } catch (e) {
    console.error("Update ExamSet error:", e);

    res.status(500).json({
      error: e.message
    });
  }
});


/**
 * Delete ExamSet and its questions
 *
 * DELETE /api/exam-set/:id
 *
 * Only the owner can delete it.
 */
router.delete("/:id", authenticate, async (req, res) => {
  try {
    const userId = req.user?._id || req.user?.id;

    if (!userId) {
      return res.status(401).json({
        error: "Authentication required"
      });
    }

    const examSet = await ExamSet.findById(req.params.id);

    if (!examSet) {
      return res.status(404).json({
        error: "Exam set not found"
      });
    }

    if (
      !examSet.createdBy ||
      String(examSet.createdBy) !== String(userId)
    ) {
      return res.status(403).json({
        error: "You are not allowed to delete this exam set"
      });
    }

    await CbtQuestion.deleteMany({
      examSet: examSet._id
    });

    await ExamSet.findByIdAndDelete(examSet._id);

    res.json({
      message: "Exam set and its questions deleted successfully",
      id: examSet._id
    });

  } catch (e) {
    console.error("Delete ExamSet error:", e);

    res.status(500).json({
      error: e.message
    });
  }
});


export default router;
