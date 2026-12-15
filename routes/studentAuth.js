import express from "express";
import mongoose from "mongoose";
import multer from "multer";
import path from "path";
import fs from "fs";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import User from "../models/User.js";
import Department from "../models/Department.js";
import ExamSet from "../models/ExamSet.js";
import {
  creditEarnedCash,
  TASK_POINT_VALUE_NAIRA
} from "./wallet.js";

const router = express.Router();

// JWT secret
const JWT_SECRET = process.env.JWT_SECRET || "devsecret";

// Multer setup
const passportUploadDir = "./uploads/passports";

if (!fs.existsSync(passportUploadDir)) {
  fs.mkdirSync(passportUploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, passportUploadDir);
  },
  filename: function (req, file, cb) {
    const ext = path.extname(file.originalname);
    const base = path.basename(file.originalname, ext);

    cb(
      null,
      `${base.replace(/\s+/g, "_")}_${Date.now()}${ext}`
    );
  }
});

const upload = multer({
  storage,
  limits: {
    fileSize: 2 * 1024 * 1024
  },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith("image/")) {
      cb(null, true);
    } else {
      cb(new Error("Only image files allowed!"));
    }
  }
});

// Authentication middleware
function authenticate(req, res, next) {
  const auth = req.headers.authorization;

  if (!auth) {
    return res.status(401).json({
      message: "No authorization token."
    });
  }

  const token = auth.replace(/^Bearer\s/, "");

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch (err) {
    return res.status(401).json({
      message: "Invalid/expired token."
    });
  }
}

// Fixed reward paid to the mock-test owner whenever a student
// successfully gains access to start the mock test.
const MOCK_CREATOR_TASK_POINT_REWARD = 16;

/**
 * Credit the exam creator's reward. If the creator is formally assigned to the
 * exam's department, the cash reward is redirected to that department wallet
 * and is not also added to the creator's personal task-point balance.
 */
async function creditCreatorTaskPoints(creatorId, departmentId = null) {
  if (!creatorId) {
    console.warn("Cannot award mock creator: creatorId is missing.");
    return null;
  }

  let taskPointsCredited = false;

  try {
    let assignedDepartment = null;
    if (departmentId && mongoose.isValidObjectId(String(departmentId))) {
      assignedDepartment = await Department.findOne({ _id: departmentId, "staff.user": creatorId }).select("_id").lean();
    } else {
      const memberships = await Department.find({ "staff.user": creatorId }).select("_id").limit(2).lean();
      if (memberships.length === 1) assignedDepartment = memberships[0];
    }
    const creator = assignedDepartment
      ? await User.findById(creatorId).select("points creditPoints fullname email")
      : await User.findByIdAndUpdate(creatorId, { $inc: { points: MOCK_CREATOR_TASK_POINT_REWARD } }, { new: true, runValidators: true }).select("points creditPoints fullname email");

    if (!creator) return null;
    taskPointsCredited = !assignedDepartment;

    // Convert 16 Task Points to withdrawable cash using wallet.js's rate.
    // At ₦0.50 per point, the withdrawable reward is ₦8.00.
    const cashReward = Number(
      (MOCK_CREATOR_TASK_POINT_REWARD * TASK_POINT_VALUE_NAIRA).toFixed(2)
    );

    const wallet = await creditEarnedCash(
      creatorId,
      cashReward,
      "Mock test creator reward",
      null,
      {
        source: "mock_test_creator_reward",
        departmentId: departmentId ? String(departmentId) : null,
        taskPoints: MOCK_CREATOR_TASK_POINT_REWARD,
        pointValueNaira: TASK_POINT_VALUE_NAIRA
      }
    );

    return {
      ...creator.toObject(),
      withdrawableCashReward: cashReward,
      earnedCashBalance: Number(wallet?.earnedCashBalance || 0)
    };
  } catch (err) {
    // Reverse Task Points if the corresponding cash credit fails.
    if (taskPointsCredited) {
      await User.updateOne(
        { _id: creatorId },
        { $inc: { points: -MOCK_CREATOR_TASK_POINT_REWARD } }
      ).catch(rollbackError => {
        console.error("Failed to roll back mock creator Task Points:", rollbackError);
      });
    }

    console.error("Failed to award mock creator Task Points and withdrawable cash:", err);
    return null;
  }
}
/**
 * Register student
 * POST /api/student/register
 */
router.post("/register", upload.single("passport"), async (req, res) => {
  try {
    let {
      fullName,
      email,
      phone,
      dob,
      gender,
      address,
      program,
      password,
      referral,
      guardianName,
      guardianPhone
    } = req.body;

    // Normalize input
    fullName = (fullName || "").trim();
    email = (email || "").trim().toLowerCase();
    phone = (phone || "").trim();

    if (!fullName || !email || !phone || !program || !password) {
      return res.status(400).json({
        message: "All required fields not provided."
      });
    }

    if (!req.file) {
      return res.status(400).json({
        message: "Passport photo required."
      });
    }

    // Check email uniqueness
    const existingEmail = await User.findOne({ email });

    if (existingEmail) {
      return res.status(409).json({
        message: "Email already registered."
      });
    }

    // Check phone uniqueness
    const existingPhone = await User.findOne({ phone });

    if (existingPhone) {
      return res.status(409).json({
        message: "Phone already registered."
      });
    }

    // Password strength validation
    if (!/^(?=.*[A-Za-z])(?=.*\d)[A-Za-z\d]{8,}$/.test(password)) {
      return res.status(400).json({
        message:
          "Password too weak. Minimum 8 characters, letters and at least 1 digit."
      });
    }

    const hash = await bcrypt.hash(password, 12);

    const user = new User({
      fullName,
      email,
      phone,
      dob,
      gender,
      address,
      program,
      password: hash,
      passport: `/uploads/passports/${req.file.filename}`,
      role: "student",
      paymentStatus: "pending",
      referral: referral || "",
      guardianName: guardianName || "",
      guardianPhone: guardianPhone || ""
    });

    await user.save();

    // Generate login token
    const token = jwt.sign(
      {
        id: user._id,
        email: user.email,
        role: user.role
      },
      JWT_SECRET,
      {
        expiresIn: "14d"
      }
    );

    return res.status(201).json({
      message: "Registration successful",
      token,
      user: {
        id: user._id,
        fullName: user.fullName,
        email: user.email,
        program: user.program,
        role: user.role,
        paymentStatus: user.paymentStatus,
        passport: user.passport
      }
    });
  } catch (err) {
    console.error("Student registration error:", err);

    return res.status(500).json({
      message: "Server error",
      error: err.message
    });
  }
});

router.post(
  "/exam-set/use-credit-v2",
  authenticate,
  async (req, res) => {
    try {
      const { accessCode } = req.body;
      const cost = 20;

      if (!accessCode) {
        return res.status(400).json({
          message: "Access code required."
        });
      }

      // Find the authenticated student using the User model.
      const user = await User.findById(req.user.id);

      if (!user) {
        return res.status(404).json({
          message: "Student not found."
        });
      }

      if (user.role !== "student") {
        return res.status(403).json({
          message: "Only students can use credit points to access exams."
        });
      }

      // Find the exam set.
      const examSet = await ExamSet.findOne({ accessCode });

      if (!examSet) {
        return res.status(404).json({
          message: "Invalid/expired Exam Access code."
        });
      }

      // Read the student's current balance.
      const currentCredits = Number(user.creditPoints ?? 0);

      if (
        !Number.isFinite(currentCredits) ||
        currentCredits < cost
      ) {
        return res.status(403).json({
          message: "Insufficient credit points to access this exam.",
          creditPoints: Number.isFinite(currentCredits)
            ? currentCredits
            : 0,
          remainingCredits: Number.isFinite(currentCredits)
            ? currentCredits
            : 0,
          requiredCredits: cost
        });
      }

      // Atomically deduct credits from MongoDB.
      // This prevents concurrent requests from spending the
      // same credit balance.
      const updatedUser = await User.findOneAndUpdate(
        {
          _id: user._id,
          role: "student",
          creditPoints: { $gte: cost }
        },
        {
          $inc: { creditPoints: -cost }
        },
        {
          new: true,
          runValidators: true
        }
      ).select("creditPoints fullname email");

      if (!updatedUser) {
        const latestUser = await User.findById(user._id)
          .select("creditPoints");

        const latestBalance = Number(
          latestUser?.creditPoints ?? 0
        );

        return res.status(409).json({
          message:
            "Your credit balance changed or is insufficient. Please refresh and try again.",
          creditPoints: latestBalance,
          remainingCredits: latestBalance,
          requiredCredits: cost
        });
      }

      // Use the balance returned by MongoDB after the deduction.
      const remainingCredits = Number(updatedUser.creditPoints);

      // Credit the exam creator using the User model.
      // Failure to credit the creator must not hide the
      // student's actual remaining balance.
      let creditedCreator = null;
      let creatorCreditError = false;

      try {
        const creatorId = examSet.createdBy;

        if (creatorId) {
          creditedCreator = await creditCreatorTaskPoints(creatorId, examSet.departmentId);
        }

        if (!creditedCreator) {
          creatorCreditError = true;
        }
      } catch (creatorError) {
        creatorCreditError = true;

        console.error(
          "Exam creator crediting error:",
          creatorError
        );
      }

      const response = {
        message: `Exam access granted. ${cost} credit points deducted. The mock creator received ${MOCK_CREATOR_TASK_POINT_REWARD} task points.`,
        deductedCredits: cost,
        creditPoints: remainingCredits,
        remainingCredits,
        creatorTaskPointReward: MOCK_CREATOR_TASK_POINT_REWARD,
        examSet
      };

      if (creditedCreator) {
        response.creditedTo = {
          id: creditedCreator._id,
          taskPoints: Number(creditedCreator.points || 0),
          withdrawableCashReward: Number(creditedCreator.withdrawableCashReward || 0),
          earnedCashBalance: Number(creditedCreator.earnedCashBalance || 0)
        };
      } else if (creatorCreditError) {
        response.warning =
          "Exam access was granted, but the creator could not be credited. Please check the creator's User record.";
      }

      return res.status(200).json(response);

    } catch (err) {
      console.error("Exam credit v2 error:", err);

      return res.status(500).json({
        message: "Server error while processing exam credits."
      });
    }
  }
);

/**
 * Use 10 credit points to access an exam.
 * POST /api/student/exam-set/use-credit
 *
 * Uses the User model exclusively.
 */
router.post(
  "/exam-set/use-credit",
  authenticate,
  async (req, res) => {
    try {
      const { accessCode } = req.body;

      if (!accessCode) {
        return res.status(400).json({
          message: "Access code required."
        });
      }

      // Fetch the authenticated student using User only.
      const user = await User.findById(req.user.id);

      if (!user) {
        return res.status(404).json({
          message: "Student not found."
        });
      }

      if (user.role !== "student") {
        return res.status(403).json({
          message: "Only students can use credit points to access exams."
        });
      }

      const examSet = await ExamSet.findOne({ accessCode });

      if (!examSet) {
        return res.status(404).json({
          message: "Invalid/expired Exam Access code."
        });
      }

      const cost = 10;
      const currentCredits = Number(user.creditPoints || 0);

      if (currentCredits < cost) {
        return res.status(403).json({
          message: "Insufficient credit points to access this exam.",
          creditPoints: currentCredits,
          requiredCredits: cost
        });
      }

      // Deduct credits from the student.
      user.creditPoints = currentCredits - cost;
      await user.save();

      // Credit the exam creator using User only.
      const creatorId = examSet.createdBy;
      const creditedCreator = await creditCreatorTaskPoints(creatorId, examSet.departmentId);

      const response = {
        message: `Exam access granted. ${cost} credit points deducted. The mock creator received ${MOCK_CREATOR_TASK_POINT_REWARD} task points.`,
        creditPoints: user.creditPoints,
        creatorTaskPointReward: MOCK_CREATOR_TASK_POINT_REWARD,
        examSet
      };

      if (creditedCreator) {
        response.creditedTo = {
          id: creditedCreator._id,
          taskPoints: Number(creditedCreator.points || 0),
          withdrawableCashReward: Number(creditedCreator.withdrawableCashReward || 0),
          earnedCashBalance: Number(creditedCreator.earnedCashBalance || 0)
        };
      } else {
        response.warning =
          "Exam access was granted, but the exam creator could not be credited. Please check the creator's User record.";
      }

      return res.json(response);
    } catch (err) {
      console.error("Exam credit error:", err);

      return res.status(500).json({
        message: "Server error",
        error: err.message
      });
    }
  }
);

/**
 * Login
 * POST /api/student/login
 */
router.post("/login", async (req, res) => {
  try {
    const { emailOrPhone, password } = req.body;

    if (!emailOrPhone || !password) {
      return res.status(400).json({
        message: "Email/Phone and password required."
      });
    }

    const identifier = emailOrPhone.trim();

    const user = await User.findOne({
      $or: [
        { email: identifier.toLowerCase() },
        { phone: identifier }
      ]
    });

    if (!user) {
      return res.status(401).json({
        message: "Student not found."
      });
    }

    const isMatch = await bcrypt.compare(password, user.password);

    if (!isMatch) {
      return res.status(401).json({
        message: "Incorrect password."
      });
    }

    const token = jwt.sign(
      {
        id: user._id,
        email: user.email,
        role: user.role
      },
      JWT_SECRET,
      {
        expiresIn: "14d"
      }
    );

    return res.json({
      message: "Login successful",
      token,
      user: {
        id: user._id,
        fullName: user.fullName,
        email: user.email,
        phone: user.phone,
        program: user.program,
        role: user.role,
        paymentStatus: user.paymentStatus,
        passport: user.passport
      }
    });
  } catch (err) {
    console.error("Student login error:", err);

    return res.status(500).json({
      message: "Server error",
      error: err.message
    });
  }
});

/**
 * Get all students
 * GET /api/student/
 * Admin only.
 */
router.get("/", authenticate, async (req, res) => {
  try {
    if (
      req.user.role !== "admin" &&
      req.user.role !== "superadmin"
    ) {
      return res.status(403).json({
        message: "Unauthorized."
      });
    }

    const students = await User.find({
      role: "student"
    }).select("-password -emailVerificationToken");

    return res.json(students);
  } catch (err) {
    console.error("Get students error:", err);

    return res.status(500).json({
      message: "Server error",
      error: err.message
    });
  }
});

/**
 * Get authenticated student's profile
 * GET /api/student/me
 */
router.get("/me", authenticate, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select(
      "-password -emailVerificationToken"
    );

    if (!user) {
      return res.status(404).json({
        message: "Student not found."
      });
    }

    return res.json(user);
  } catch (err) {
    console.error("Get student profile error:", err);

    return res.status(500).json({
      message: "Server error",
      error: err.message
    });
  }
});

export default router;
