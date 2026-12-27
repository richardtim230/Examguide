import express from "express";
import authMiddleware from "../middleware/auth.js";
import ExamSet from "../models/ExamSet.js";
import CbtQuestion from "../models/CbtQuestion.js";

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
        creditPoints: Number(user.creditPoints ?? 0)
      }
    });
  } catch (error) {
    console.error("Streak profile error:", error);
    return res.status(500).json({ success: false, message: "Unable to load student profile." });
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
      const key = subject.toLocaleLowerCase().replace(/\s+/g, " ");
      if (!groups.has(key)) {
        groups.set(key, {
          id: key,
          name: subject,
          title: set.title || subject,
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
      if (set.title && !group.examSetTitles.includes(set.title)) group.examSetTitles.push(set.title);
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
        if (set.title) group.title = set.title;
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
