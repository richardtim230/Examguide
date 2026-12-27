import express from "express";
import authMiddleware from "../middleware/auth.js";
import ExamSet from "../models/ExamSet.js";
import CbtQuestion from "../models/CbtQuestion.js";
import User from "../models/User.js";

const router = express.Router();

/**
 * GET /api/streak/me
 * Returns the authenticated student's real account details. auth.js resolves
 * both standard ExamCompass and RCCG accounts and academic references.
 */
router.get("/me", authMiddleware, async (req, res) => {
  try {
    const user = req.user || {};
    const fullName =
      user.fullname || user.fullName ||
      [user.firstName, user.middleName, user.lastName].filter(Boolean).join(" ") ||
      user.name || user.username || "Student";

    return res.json({
      success: true,
      user: {
        id: String(user._id || user.id || ""),
        fullName,
        username: user.username || "",
        email: user.email || "",
        phone: user.phone || user.phoneNumber || "",
        profilePic: user.profilePic || user.avatar || "",
        matricNumber: user.matricNumber || user.registrationNumber || "",
        userType: user.userType || "",
        role: user.role || "",
        institution: user.institution || user.institutionName || "",
        faculty: user.faculty || "",
        department: user.department || "",
        level: user.level || user.academicLevel || "",
        points: Number(user.points ?? 0),
        creditPoints: Number(user.creditPoints ?? 0),
        hasCreditPoints: req.userSource === "standard" && user.creditPoints !== undefined
      }
    });
  } catch (error) {
    console.error("Streak profile error:", error);
    return res.status(500).json({ success: false, message: "Unable to load student profile." });
  }
});

/**
 * POST /api/streak/points/charge
 * Deducts the actual ExamCompass creditPoints balance atomically.
 */
router.post("/points/charge", authMiddleware, async (req, res) => {
  try {
    if (req.userSource !== "standard") return res.status(403).json({ success: false, message: "Credit-point streak practice is not enabled for this account type." });
    const amount = 0.5;
    const updated = await User.findOneAndUpdate(
      { _id: req.user._id, creditPoints: { $gte: amount } },
      { $inc: { creditPoints: -amount } },
      { new: true, select: "creditPoints" }
    ).lean();
    if (!updated) {
      const latest = await User.findById(req.user._id).select("creditPoints").lean();
      return res.status(402).json({ success: false, message: "Insufficient credit points. Please top up your account to continue.", creditPoints: Number(latest?.creditPoints || 0) });
    }
    return res.json({ success: true, deducted: amount, creditPoints: Number(updated.creditPoints || 0) });
  } catch (error) {
    console.error("Streak credit deduction error:", error);
    return res.status(500).json({ success: false, message: "Unable to deduct credit points." });
  }
});

/**
 * POST /api/streak/points/bonus
 * Awards the fixed 12-point streak reward to the authenticated student.
 */
router.post("/points/bonus", authMiddleware, async (req, res) => {
  try {
    if (req.userSource !== "standard") return res.status(403).json({ success: false, message: "Credit-point streak rewards are not enabled for this account type." });
    const proof = Array.isArray(req.body?.proof) ? req.body.proof : [];
    if (proof.length !== 5) return res.status(400).json({ success: false, message: "Five consecutive correct answers are required for this reward." });
    const ids = proof.map(item => String(item?.questionId || ""));
    if (ids.some(id => !/^[a-f0-9]{24}$/i.test(id)) || new Set(ids).size !== 5) {
      return res.status(400).json({ success: false, message: "Invalid streak verification data." });
    }
    const verifiedQuestions = await CbtQuestion.find({ _id: { $in: ids } }).select("_id answer").lean();
    const answerMap = new Map(verifiedQuestions.map(question => [String(question._id), String(question.answer || "").trim()]));
    const allCorrect = verifiedQuestions.length === 5 && proof.every(item => answerMap.get(String(item.questionId)) === String(item.selectedAnswer || "").trim());
    if (!allCorrect) return res.status(400).json({ success: false, message: "The five answers could not be verified as correct." });
    const updated = await User.findByIdAndUpdate(
      req.user._id,
      { $inc: { creditPoints: 12 } },
      { new: true, select: "creditPoints" }
    ).lean();
    if (!updated) return res.status(404).json({ success: false, message: "Student account not found." });
    return res.json({ success: true, awarded: 12, creditPoints: Number(updated.creditPoints || 0) });
  } catch (error) {
    console.error("Streak bonus award error:", error);
    return res.status(500).json({ success: false, message: "Unable to award streak bonus." });
  }
});

/**
 * GET /api/streak/exams
 * Groups every available CBT ExamSet by course (subject), then combines
 * questions from all sets belonging to that course into one practice course.
 */
router.get("/exams", async (req, res) => {
  try {
    const examSets = await ExamSet.find({})
      .select("_id subject title duration examType examCategory institutionName studyLevel academicLevel departmentId createdAt")
      .sort({ createdAt: -1 })
      .lean();

    if (!examSets.length) return res.json({ success: true, courses: [] });

    const setIds = examSets.map(set => set._id);
    const questions = await CbtQuestion.find({ examSet: { $in: setIds } })
      .select("_id examSet question options answer explanation image createdAt")
      .lean();

    const questionsBySet = new Map();
    for (const question of questions) {
      const key = String(question.examSet);
      if (!questionsBySet.has(key)) questionsBySet.set(key, []);
      questionsBySet.get(key).push({
        id: String(question._id),
        question: question.question || "",
        options: Array.isArray(question.options) ? question.options : [],
        answer: question.answer || "",
        explanation: question.explanation || "",
        image: question.image || ""
      });
    }

    const groups = new Map();
    for (const set of examSets) {
      const subject = String(set.subject || "").trim();
      if (!subject) continue;
      const validTitle = String(set.title || "").trim().split(/\s+/).filter(Boolean).length >= 2 ? String(set.title).trim() : "";
      const key = subject.toLocaleLowerCase().replace(/\s+/g, " ");
      if (!groups.has(key)) {
        groups.set(key, {
          id: key,
          name: subject,
          title: validTitle || `${subject} Practice Questions`,
          courseCode: subject,
          examSetTitles: [],
          examSetIds: [],
          questionCount: 0,
          questions: [],
          examCategories: new Set(),
          institutions: new Set(),
          studyLevels: new Set(),
          academicLevels: new Set(),
          updatedAt: set.createdAt || null
        });
      }

      const group = groups.get(key);
      if (validTitle && !group.examSetTitles.includes(validTitle)) group.examSetTitles.push(validTitle);
      group.examSetIds.push(String(set._id));
      const setQuestions = questionsBySet.get(String(set._id)) || [];
      group.questions.push(...setQuestions);
      group.questionCount += setQuestions.length;
      if (set.examCategory) group.examCategories.add(set.examCategory);
      if (set.institutionName) group.institutions.add(set.institutionName);
      if (set.studyLevel) group.studyLevels.add(set.studyLevel);
      if (set.academicLevel) group.academicLevels.add(set.academicLevel);
      if (set.createdAt && (!group.updatedAt || new Date(set.createdAt) > new Date(group.updatedAt))) {
        group.updatedAt = set.createdAt;
        // Use a real ExamSet title as the course title, preferring the latest set.
        if (validTitle) group.title = validTitle;
      }
    }

    const courses = [...groups.values()]
      .filter(course => course.questionCount > 0)
      .map(course => ({
        ...course,
        examCategories: [...course.examCategories],
        institutions: [...course.institutions],
        studyLevels: [...course.studyLevels],
        academicLevels: [...course.academicLevels]
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    return res.json({ success: true, courses, totalCourses: courses.length });
  } catch (error) {
    console.error("Streak exam catalogue error:", error);
    return res.status(500).json({ success: false, message: "Unable to load practice courses." });
  }
});

export default router;
