import express from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import User from "../models/User.js";
import authMiddleware from "../middleware/auth.js";

const router = express.Router();
const JWT_SECRET = process.env.JWT_SECRET || "please_set_a_strong_secret";
const JWT_EXPIRES = process.env.JWT_EXPIRES || "7d";
const CONSENT_VERSION = "1.0";

function clean(value, max = 300) {
  return String(value ?? "").trim().slice(0, max);
}
function safeAmbassador(user) {
  const meta = user.meta && typeof user.meta === "object" ? user.meta : {};
  return meta.ambassador && typeof meta.ambassador === "object" ? meta.ambassador : {};
}
function isAmbassador(user) {
  return user && ["ambassador", "pending_ambassador"].includes(user.role);
}
function signToken(user) {
  return jwt.sign(
    { id: user._id, username: user.username, role: user.role },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES }
  );
}

// Public application endpoint. It deliberately does not use the standard
// student registration route, which in this project requires face enrollment.
router.post("/register", async (req, res) => {
  try {
    const {
      fullname, username, email, phone, institutionName, campus,
      department, studyLevel, motivation, password, ref,
      consentAccepted, guardianConsent
    } = req.body || {};

    const name = clean(fullname, 100);
    const handle = clean(username, 30).toLowerCase();
    const mail = clean(email, 160).toLowerCase();
    const mobile = clean(phone, 30);
    const institution = clean(institutionName, 180);
    const reason = clean(motivation, 1200);

    if (!name || !handle || !mail || !mobile || !institution || !reason || !password) {
      return res.status(400).json({ message: "Please complete all required fields." });
    }
    if (!/^[a-z0-9._-]{3,30}$/.test(handle)) {
      return res.status(400).json({ message: "Username must be 3–30 characters and use letters, numbers, dots, underscores or hyphens." });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) {
      return res.status(400).json({ message: "Enter a valid email address." });
    }
    if (String(password).length < 8) {
      return res.status(400).json({ message: "Password must contain at least 8 characters." });
    }
    if (consentAccepted !== true) {
      return res.status(400).json({ message: "You must accept the consent and programme policy." });
    }
    if (await User.exists({ username: handle })) {
      return res.status(409).json({ message: "That username is already in use." });
    }
    if (await User.exists({ email: mail })) {
      return res.status(409).json({ message: "That email address is already in use." });
    }

    const passwordHash = await bcrypt.hash(String(password), 12);
    const meta = {
      ambassador: {
        institutionName: institution,
        campus: clean(campus, 140),
        department: clean(department, 140),
        studyLevel: clean(studyLevel, 60),
        motivation: reason,
        applicationStatus: "pending",
        consentAccepted: true,
        consentVersion: CONSENT_VERSION,
        consentAt: new Date(),
        guardianConsent: guardianConsent === true,
        appliedAt: new Date()
      }
    };

    const user = new User({
      fullname: name,
      username: handle,
      email: mail,
      phone: mobile,
      password: passwordHash,
      role: "ambassador",
      userType: "student",
      status: "pending",
      approved: false,
      active: true,
      meta
    });
    await user.save();

    // Store a referral attribution only when a valid existing account is found.
    // The inviter is not rewarded here; reward rules should be implemented by
    // the platform's central referral/reward process to avoid double-crediting.
    const referral = clean(ref, 40).toUpperCase();
    if (referral) {
      const inviter = await User.findOne({ referralCode: referral }).select("_id").lean();
      if (inviter && String(inviter._id) !== String(user._id)) {
        user.referredBy = inviter._id;
        await user.save();
      }
    }

    return res.status(201).json({
      success: true,
      message: "Your ambassador application has been received. You can sign in to check its status after review."
    });
  } catch (error) {
    console.error("Ambassador registration error:", error);
    if (error?.code === 11000) {
      return res.status(409).json({ message: "This username, email or referral identifier is already in use." });
    }
    return res.status(500).json({ message: "Unable to submit your application right now." });
  }
});

router.post("/login", async (req, res) => {
  try {
    const identifier = clean(req.body?.username, 160).toLowerCase();
    const password = String(req.body?.password || "");
    if (!identifier || !password) {
      return res.status(400).json({ message: "Enter your username/email and password." });
    }
    const user = await User.findOne({
      $or: [{ username: identifier }, { email: identifier }],
      role: { $in: ["ambassador", "pending_ambassador"] }
    });
    if (!user || !(await user.comparePassword(password))) {
      return res.status(401).json({ message: "Invalid ambassador login details." });
    }
    if (user.active === false || user.status === "banned") {
      return res.status(403).json({ message: "This ambassador account is currently suspended. Contact the programme team." });
    }
    user.lastLoginAt = new Date();
    await user.save();
    return res.json({
      success: true,
      token: signToken(user),
      user: {
        id: user._id, fullname: user.fullname, username: user.username,
        status: user.status, referralCode: user.referralCode
      }
    });
  } catch (error) {
    console.error("Ambassador login error:", error);
    return res.status(500).json({ message: "Unable to sign in right now." });
  }
});

router.get("/dashboard", authMiddleware, async (req, res) => {
  try {
    if (!isAmbassador(req.user)) {
      return res.status(403).json({ message: "This account is not an ambassador account." });
    }
    const user = await User.findById(req.user._id)
      .select("-password -emailVerificationToken -resetPasswordToken -resetPasswordCode -faceDescriptor -faceDescriptorEncrypted")
      .lean();
    if (!user) return res.status(404).json({ message: "Ambassador account not found." });

    const [totalReferrals, activeReferrals, recentReferrals] = await Promise.all([
      User.countDocuments({ referredBy: user._id }),
      User.countDocuments({ referredBy: user._id, active: true, status: { $in: ["active", "approved"] } }),
      User.find({ referredBy: user._id })
        .select("fullname username createdAt")
        .sort({ createdAt: -1 })
        .limit(8)
        .lean()
    ]);

    const ambassador = safeAmbassador(user);
    const stats = {
      totalReferrals,
      activeReferrals,
      // Points are not automatically issued by this module. An admin/reward
      // workflow must approve rewards before this number changes.
      rewardPoints: Number(ambassador.rewardPoints || 0)
    };
    return res.json({
      success: true,
      user: {
        _id: user._id,
        fullname: user.fullname,
        username: user.username,
        email: user.email,
        role: user.role,
        status: user.status,
        approved: user.approved,
        referralCode: user.referralCode,
        ambassador
      },
      stats,
      recentReferrals
    });
  } catch (error) {
    console.error("Ambassador dashboard error:", error);
    return res.status(500).json({ message: "Unable to load ambassador dashboard." });
  }
});

// Admin approval endpoint. Protect with the existing auth middleware and
// explicit admin-role check; it does not expose a public approval operation.
router.patch("/:userId/approval", authMiddleware, async (req, res) => {
  try {
    if (!["admin", "superadmin"].includes(req.user?.role)) {
      return res.status(403).json({ message: "Administrator access required." });
    }
    if (!mongoose.Types.ObjectId.isValid(req.params.userId)) {
      return res.status(400).json({ message: "Invalid ambassador account ID." });
    }
    const decision = clean(req.body?.decision, 20).toLowerCase();
    if (!["approved", "rejected", "pending"].includes(decision)) {
      return res.status(400).json({ message: "Decision must be approved, rejected or pending." });
    }
    const user = await User.findById(req.params.userId);
    if (!user || !isAmbassador(user)) {
      return res.status(404).json({ message: "Ambassador application not found." });
    }
    user.status = decision === "approved" ? "approved" : "pending";
    user.approved = decision === "approved";
    user.active = decision !== "rejected";
    const meta = user.meta && typeof user.meta === "object" ? user.meta : {};
    const ambassador = safeAmbassador(user);
    user.meta = {
      ...meta,
      ambassador: {
        ...ambassador,
        applicationStatus: decision,
        reviewedAt: new Date(),
        reviewedBy: String(req.user._id)
      }
    };
    await user.save();
    return res.json({ success: true, message: `Ambassador application ${decision}.` });
  } catch (error) {
    console.error("Ambassador approval error:", error);
    return res.status(500).json({ message: "Unable to update application status." });
  }
});

export default router;
