// ============ routes/examSet.js ============

import express from "express";
import ExamSet from "../models/ExamSet.js";
import CbtQuestion from "../models/CbtQuestion.js";
import ExamReport from "../models/ExamReport.js";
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
      academicLevel = ""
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
 * Public leaderboard for completed CBT/mock exams created from ExamSets.
 * GET /api/exam-set/leaderboard?limit=10
 *
 * A student appears only once, using their highest percentage across eligible
 * exam sets. Ties are broken by shorter time spent, then earlier submission.
 */
router.get("/leaderboard", async (req, res) => {
  try {
    const requestedLimit = Number.parseInt(req.query.limit, 10);
    const limit = Math.min(Math.max(requestedLimit || 10, 1), 50);

    const eligibleExamSets = await ExamSet.find({
      examType: { $in: ["cbt", "mock", "CBT", "MOCK"] }
    })
      .select("_id subject title examType")
      .lean();

    if (!eligibleExamSets.length) {
      return res.json({ leaderboard: [], topScorers: [], total: 0 });
    }

    const examSetIds = eligibleExamSets.map(set => set._id);
    const examSetById = new Map(
      eligibleExamSets.map(set => [String(set._id), set])
    );

    const reports = await ExamReport.find({
      examSetId: { $in: examSetIds },
      status: "submitted",
      percentage: { $type: "number" },
      userId: { $ne: null }
    })
      .sort({ percentage: -1, timeSpent: 1, createdAt: 1 })
      .populate("userId", "fullname username profilePic")
      .select("userId examSetId score percentage correctAnswers totalQuestions timeSpent createdAt")
      .lean();

    // Keep only each student's best completed attempt across all eligible sets.
    const bestByStudent = new Map();

    for (const report of reports) {
      const student = report.userId;
      if (!student?._id) continue;

      const studentId = String(student._id);
      if (bestByStudent.has(studentId)) continue;

      const examSet = examSetById.get(String(report.examSetId));
      if (!examSet) continue;

      bestByStudent.set(studentId, {
        id: studentId,
        fullname: student.fullname || student.username || "Student",
        username: student.username || "",
        profilePic: student.profilePic || "",
        score: Number(report.score ?? report.percentage),
        percentage: Number(report.percentage),
        correctAnswers: Number(report.correctAnswers || 0),
        totalQuestions: Number(report.totalQuestions || 0),
        timeSpent: Number(report.timeSpent || 0),
        exam: examSet.title || examSet.subject || "Mock Exam",
        subject: examSet.subject || "",
        examSetId: String(examSet._id),
        submittedAt: report.createdAt || null
      });
    }

    const leaderboard = [...bestByStudent.values()]
      .slice(0, limit)
      .map((entry, index) => ({ rank: index + 1, ...entry }));

    return res.json({
      leaderboard,
      topScorers: leaderboard,
      total: bestByStudent.size
    });
  } catch (e) {
    console.error("Fetch mock exam leaderboard error:", e);
    return res.status(500).json({
      error: "Unable to load leaderboard"
    });
  }
});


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
