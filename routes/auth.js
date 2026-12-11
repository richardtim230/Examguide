import express from "express";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import User from "../models/User.js";
import DeviceRegistration from "../models/DeviceRegistration.js";
import Faculty from "../models/Faculty.js";
import Department from "../models/Department.js";
import Institution from "../models/Institution.js";
import { descriptorFromBuffer, loadFaceModels } from "../lib/face-verify-setup.js";
import { euclideanDistance, averageDescriptors, encryptDescriptor, decryptDescriptor } from "../lib/face-verify-helpers.js";
import { uploadMultiple } from "../middleware/multer.js";
import authMiddleware from "../middleware/auth.js";
import { sendEmail } from "../services/emailService.js";
import { processPendingReferralReward } from "./wallet.js";
import { authenticate, authorizeRole } from "../middleware/authenticate.js";

const router = express.Router();
const DIST_THRESHOLD = Number(process.env.FACE_VERIFY_DISTANCE_THRESHOLD || 0.6);
const REQUIRED_SIMILARITY = Number(process.env.FACE_VERIFY_NORMALIZED_MIN || 0.6);
const FACE_MATCH_THRESHOLD = Number(process.env.FACE_MATCH_THRESHOLD || 0.45);
const MAX_FACE_FAILS = Number(process.env.FACE_MAX_FAILS || 5);
const JWT_SECRET = process.env.JWT_SECRET || "change-this-secret";
const JWT_EXPIRES = process.env.JWT_EXPIRES || "7d";

function looksLikeObjectId(v) {
  return typeof v === "string" && /^[0-9a-fA-F]{24}$/.test(v);
}

// Resolve only active, approved ambassadors. Ordinary users must never be
// counted as ambassador referrals.
async function findApprovedAmbassador(ref) {
  if (typeof ref !== "string" || !ref.trim()) return null;

  return User.findOne({
    referralCode: ref.trim().toUpperCase(),
    role: "ambassador",
    status: "approved",
    approved: true,
    active: true
  }).select("_id referralCode").exec();
}

// Keep both sides of the referral relationship consistent:
// student.referredBy -> ambassador._id, and ambassador.referrals contains student._id.
async function recordAmbassadorReferral(ambassadorId, studentId) {
  if (!ambassadorId || !studentId || String(ambassadorId) === String(studentId)) {
    return false;
  }

  const updated = await User.findOneAndUpdate(
    {
      _id: ambassadorId,
      role: "ambassador",
      status: "approved",
      approved: true,
      active: true,
      referrals: { $ne: studentId }
    },
    {
      $addToSet: { referrals: studentId },
      $inc: { totalReferrals: 1 }
    },
    { new: true }
  ).exec();

  return Boolean(updated);
}

router.post("/register", uploadMultiple, async (req, res) => {
  try {
    const deviceId = req.cookies?.device_id;
    if (!deviceId) return res.status(400).json({ message: "Device ID missing. Please enable cookies." });
    const regExists = await DeviceRegistration.findOne({ deviceId });
    if (regExists) return res.status(403).json({ message: "This device has already been used to register an account." });

    const { username, password, role, level, phone, email, faculty, department, fullname, ref, institution, userType } = req.body;
    if (!username || !password) return res.status(400).json({ message: "All fields required" });
    if (username.length < 3) return res.status(400).json({ message: "Username must be at least 3 characters" });

    const normalizedEmail = String(email || "").trim().toLowerCase();
    if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return res.status(400).json({ message: "A valid email address is required. You must verify your email before you can log in." });
    }

    const exists = await User.findOne({ username });
    if (exists) return res.status(409).json({ message: "Username already exists" });
    if (email) {
      const emailExists = await User.findOne({ email: normalizedEmail });
      if (emailExists) return res.status(409).json({ message: "Email already in use" });
    }

    let facultyId = null;
    let departmentId = null;
    let institutionDoc = null;

    if (faculty && faculty !== "") {
      if (looksLikeObjectId(faculty)) {
        const fac = await Faculty.findById(faculty);
        if (!fac) return res.status(400).json({ message: "Faculty not found." });
        facultyId = fac._id;
      } else {
        let fac = await Faculty.findOne({ name: faculty });
        if (!fac) fac = await Faculty.create({ name: faculty });
        facultyId = fac._id;
      }
    }

    if (department && department !== "") {
      if (looksLikeObjectId(department)) {
        const dept = await Department.findById(department);
        if (!dept) return res.status(400).json({ message: "Department not found." });
        departmentId = dept._id;
      } else {
        let d = await Department.findOne({ name: department });
        if (!d) d = await Department.create({ name: department, faculty: facultyId });
        departmentId = d._id;
      }
    }

    if (institution && institution !== "") {
      if (looksLikeObjectId(institution)) {
        institutionDoc = await Institution.findById(institution);
        if (!institutionDoc) return res.status(400).json({ message: "Institution not found." });
      } else {
        const instName = String(institution).trim();
        if (instName.length > 0) {
          institutionDoc = await Institution.findOne({ name: { $regex: `^${instName}$`, $options: "i" } }).collation({ locale: "en", strength: 2 }).exec();
          if (!institutionDoc) institutionDoc = await Institution.create({ name: instName, abbreviation: instName.toUpperCase() });
        }
      }
    }

    let profilePicUrl = "";
    let profileBuffer = null;
    if (req.files?.profilePic?.[0]) {
      const profileFile = req.files.profilePic[0];
      const profileDir = path.join(process.cwd(), "uploads/profilepics");
      if (!fs.existsSync(profileDir)) fs.mkdirSync(profileDir, { recursive: true });
      const profileFileName = `profile_${Date.now()}_${Math.round(Math.random()*1e9)}${path.extname(profileFile.originalname)}`;
      const profileFilePath = path.join(profileDir, profileFileName);
      fs.writeFileSync(profileFilePath, profileFile.buffer);
      profilePicUrl = `/uploads/profilepics/${profileFileName}`;
      profileBuffer = profileFile.buffer;
    } else if (req.body.profilePic && req.body.profilePic.startsWith("data:image")) {
      const matches = req.body.profilePic.match(/^data:image\/([a-zA-Z]+);base64,(.+)$/);
      if (matches) {
        const ext = matches[1];
        const data = matches[2];
        const buffer = Buffer.from(data, "base64");
        const filename = `profile_${Date.now()}.${ext}`;
        const filePath = path.join(process.cwd(), "uploads/profilepics", filename);
        if (!fs.existsSync(path.dirname(filePath))) fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, buffer);
        profilePicUrl = `/uploads/profilepics/${filename}`;
        profileBuffer = buffer;
      }
    }

    const faceFiles = req.files?.faceImages || [];
    if (faceFiles.length === 0) return res.status(400).json({ message: "At least one face capture (faceImage) is required for secure enrollment." });

    const faceDir = path.join(process.cwd(), "uploads/faces");
    if (!fs.existsSync(faceDir)) fs.mkdirSync(faceDir, { recursive: true });
    const faceImageUrls = [];
    const faceBuffers = [];
    for (const f of faceFiles) {
      const faceFileName = `face_${Date.now()}_${Math.round(Math.random()*1e9)}${path.extname(f.originalname)}`;
      const faceFilePath = path.join(faceDir, faceFileName);
      fs.writeFileSync(faceFilePath, f.buffer);
      faceImageUrls.push(`/uploads/faces/${faceFileName}`);
      faceBuffers.push(f.buffer);
    }

    let faceImageUrl = faceImageUrls[0] || "";

// Use the captured face image as the profile picture if none was uploaded.
if (!profilePicUrl && faceImageUrl) {
    profilePicUrl = faceImageUrl;
    profileBuffer = faceBuffers[0];
}

    await loadFaceModels();

    const profileDesc = profileBuffer ? await descriptorFromBuffer(profileBuffer) : null;
    const profileDescriptor = profileDesc || await descriptorFromBuffer(faceBuffers[0]);
    if (!profileDescriptor) return res.status(400).json({ message: "Could not extract face from the profile or captured images. Ensure images clearly show your face." });

    const capturedDescriptors = [];
    for (const buf of faceBuffers) {
      const d = await descriptorFromBuffer(buf);
      if (d) capturedDescriptors.push(d);
    }
    if (capturedDescriptors.length === 0) return res.status(400).json({ message: "Could not extract face descriptors from the captured images." });

    const capturedTemplate = averageDescriptors(capturedDescriptors);
    if (!capturedTemplate) return res.status(500).json({ message: "Failed to create captured face template." });

    const distance = euclideanDistance(profileDescriptor, capturedTemplate);
    const verificationScore = Math.max(0, (DIST_THRESHOLD - distance) / DIST_THRESHOLD);
    const normalizedScore = Math.min(1, verificationScore);
    const passed = normalizedScore >= REQUIRED_SIMILARITY;
    if (!passed) return res.status(400).json({ message: "Face verification failed. Make sure profile and webcam captures are of the same person.", distance, verificationScore: normalizedScore });

    const hashed = await bcrypt.hash(password, 12);
    const encryptedTemplate = encryptDescriptor(JSON.stringify(capturedTemplate));

    // Attribute this new student only when the supplied code belongs to an
    // approved ambassador. The referral code is never trusted as a user ID.
    const referralAmbassador =
      (role || "student") === "student" ? await findApprovedAmbassador(ref) : null;

    const userPayload = {
      username,
      password: hashed,
      role: role || "student",
      faculty: facultyId,
      department: departmentId,
      email: normalizedEmail,
      level: level || "",
      phone: phone || "",
      fullname: fullname || "",
      profilePic: profilePicUrl,
      faceImage: faceImageUrl,
      faceDescriptor: [],
      faceDescriptorEncrypted: encryptedTemplate,
      faceVerified: true,
      verificationScore: normalizedScore,
      lastFaceVerification: new Date(),
      emailVerified: false,
      emailVerificationToken: crypto.randomBytes(32).toString("hex"),
      userType: userType || "student",
      institution: institutionDoc ? institutionDoc._id : undefined,
      referredBy: referralAmbassador ? referralAmbassador._id : undefined
    };

    const user = new User(userPayload);
    await user.save();

    let verificationEmailSent = false;
    if (user.email) {
      const frontendOrigin = String(process.env.FRONTEND_ORIGIN || process.env.FROTEND_ORIGIN || "https://oau.examguard.com.ng").replace(/\/$/, "");
      const verifyUrl = `${frontendOrigin}/verify-email?token=${encodeURIComponent(user.emailVerificationToken)}&id=${user._id}`;
      try {
        await sendEmail({
        to: user.email,
        subject: "Verify your email - Welcome to ExamCompass",
        html: `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;padding:28px;color:#172033"><h2 style="color:#123b70">Welcome to ExamCompass, ${String(user.fullname || user.username || "there").replace(/[&<>\"']/g, "")}!</h2><p>Please confirm your email address to secure your account and access ExamCompass.</p><p style="margin:28px 0"><a href="${verifyUrl}" style="background:#1557a0;color:#fff;padding:13px 22px;border-radius:8px;text-decoration:none;font-weight:700">Verify my email</a></p><p>If the button does not work, copy this link into your browser:<br><a href="${verifyUrl}">${verifyUrl}</a></p><p>If you did not create this account, you can ignore this email.</p><p>Regards,<br><strong>ExamCompass Team</strong></p></div>`
        });
        verificationEmailSent = true;
      } catch (emailError) {
        console.error("[Resend] Registration verification email failed:", emailError.message);
      }
    }

    if (referralAmbassador) {
      try {
        await recordAmbassadorReferral(referralAmbassador._id, user._id);
        const referralKey = `referral:${String(user._id)}`;
        await User.updateOne(
          { _id: referralAmbassador._id, "rewardHistory.key": { $ne: referralKey } },
          { $push: { rewardHistory: {
            key: referralKey, type: "referral", title: "Student referral reward (pending)",
            points: 30, date: new Date(), by: String(user._id),
            referenceId: String(user._id), status: "pending"
          } } }
        );
        await User.updateOne({ _id: user._id }, { $set: { "meta.referralReward": {
          status: "pending", referrer: String(referralAmbassador._id), points: 30,
          rewardType: "task_points", createdAt: new Date()
        } } });
      } catch (referralError) {
        // Do not turn a successful student registration into a failed response.
        // The student's referredBy field is saved and can be reconciled later.
        console.error("Ambassador referral sync error:", referralError);
      }
    }

    await DeviceRegistration.create({ deviceId, userId: user._id });

    if (!verificationEmailSent) {
      return res.status(503).json({
        success: false,
        code: "VERIFICATION_EMAIL_NOT_SENT",
        registrationPending: true,
        emailVerified: false,
        message: "Your account has been created but registration is not complete. We could not send the verification email. Please use Resend Verification and try again."
      });
    }

    return res.status(202).json({
      success: false,
      code: "EMAIL_VERIFICATION_REQUIRED",
      registrationPending: true,
      emailVerified: false,
      verificationEmailSent: true,
      message: "Face enrollment is complete. Your account is pending email verification. Open the verification link sent to your email before logging in.",
      verificationScore: normalizedScore,
      profilePic: profilePicUrl,
      faceRegistered: true
    });
  } catch (err) {
    console.error("register error:", err);
    return res.status(500).json({ message: "Server error", error: err.message });
  }
});


// Google Sign-In / Sign-Up.
// The ID token is verified with Google's tokeninfo endpoint on the server;
// never trust profile details supplied separately by the browser.
router.post("/google", async (req, res) => {
  try {
    const { credential, ref } = req.body || {};
    const googleClientId = process.env.GOOGLE_CLIENT_ID;

    if (!googleClientId) {
      return res.status(503).json({
        message: "Google sign-in is not configured on the server. Set GOOGLE_CLIENT_ID."
      });
    }

    if (!credential || typeof credential !== "string") {
      return res.status(400).json({ message: "Google credential is missing." });
    }

    const verifyResponse = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`,
      { signal: AbortSignal.timeout(10000) }
    );

    if (!verifyResponse.ok) {
      return res.status(401).json({ message: "Google credential is invalid or expired." });
    }

    const googleProfile = await verifyResponse.json();
    const validIssuer = [
      "accounts.google.com",
      "https://accounts.google.com"
    ].includes(googleProfile.iss);

    if (
      googleProfile.aud !== googleClientId ||
      !validIssuer ||
      !googleProfile.sub ||
      !googleProfile.email ||
      String(googleProfile.email_verified).toLowerCase() !== "true" ||
      !googleProfile.exp ||
      Number(googleProfile.exp) * 1000 <= Date.now()
    ) {
      return res.status(401).json({
        message: "Google account could not be verified. Please try again."
      });
    }

    const email = String(googleProfile.email).trim().toLowerCase();
    const googleId = String(googleProfile.sub);
    const profileName = String(googleProfile.name || "").trim();
    const profilePicture = String(googleProfile.picture || "").trim();

    // Prefer an already-linked Google identity, then safely match a verified email.
    let user = await User.findOne({ "meta.googleId": googleId }).exec();
    if (!user) {
      user = await User.findOne({ email }).exec();
    }

    let isNewUser = false;

    if (user) {
      const existingGoogleId = user.meta?.googleId;
      if (existingGoogleId && String(existingGoogleId) !== googleId) {
        return res.status(409).json({
          message: "This email is already linked to a different Google account. Please use your existing sign-in method."
        });
      }

      user.meta = {
        ...(user.meta && typeof user.meta === "object" ? user.meta : {}),
        googleId,
        googleEmail: email
      };
      user.emailVerified = true;

      if (!user.fullname && profileName) user.fullname = profileName;
      if (!user.profilePic && profilePicture) user.profilePic = profilePicture;
    } else {
      isNewUser = true;

      // User.password is required by the existing schema. Generate an unknown,
      // high-entropy password so Google users can authenticate only through Google
      // unless they later use the platform's password-reset flow.
      const randomPassword = crypto.randomBytes(48).toString("hex");
      const hashedPassword = await bcrypt.hash(randomPassword, 12);

      const baseUsername = (email.split("@")[0] || "googleuser")
        .toLowerCase()
        .replace(/[^a-z0-9._-]/g, "")
        .slice(0, 24) || "googleuser";

      let username = baseUsername;
      let suffix = 0;
      while (await User.exists({ username })) {
        suffix += 1;
        username = `${baseUsername.slice(0, 20)}${suffix}`;
      }

      user = new User({
        fullname: profileName,
        username,
        email,
        password: hashedPassword,
        emailVerified: true,
        profilePic: profilePicture,
        role: "student",
        userType: "student",
        active: true,
        meta: {
          googleId,
          googleEmail: email,
          googleName: profileName,
          googlePicture: profilePicture
        }
      });

      await user.save();

      // Preserve referral attribution only for a newly created student and
      // only when the code belongs to an approved ambassador.
      const referralAmbassador = await findApprovedAmbassador(ref);
      if (referralAmbassador && String(referralAmbassador._id) !== String(user._id)) {
        user.referredBy = referralAmbassador._id;
        await user.save();
        try {
          await recordAmbassadorReferral(referralAmbassador._id, user._id);
          const referralKey = `referral:${String(user._id)}`;
          await User.updateOne(
            { _id: referralAmbassador._id, "rewardHistory.key": { $ne: referralKey } },
            { $push: { rewardHistory: {
              key: referralKey, type: "referral", title: "Student referral reward (pending)",
              points: 30, date: new Date(), by: String(user._id),
              referenceId: String(user._id), status: "pending"
            } } }
          );
          await User.updateOne({ _id: user._id }, { $set: { "meta.referralReward": {
            status: "pending", referrer: String(referralAmbassador._id), points: 30,
            rewardType: "task_points", createdAt: new Date()
          } } });
          await processPendingReferralReward(user._id).catch(err => console.error("[Auth] referral release check failed:", err));
        } catch (referralError) {
          // Preserve Google sign-in even if the ambassador-side counter sync fails.
          console.error("Google ambassador referral sync error:", referralError);
        }
      }
    }

    user.lastLoginAt = new Date();
    await user.save();

    const token = jwt.sign(
      { id: user._id, username: user.username, role: user.role },
      JWT_SECRET,
      { expiresIn: JWT_EXPIRES }
    );

    return res.json({
      token,
      user: user.toJSON(),
      isNewUser
    });
  } catch (err) {
    console.error("Google authentication error:", err);
    return res.status(500).json({
      message: "Google sign-in failed. Please try again."
    });
  }
});

router.post("/login", async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) return res.status(400).json({ message: "Missing credentials" });
    const user = await User.findOne({ username }).exec();
    if (!user) return res.status(401).json({ message: "Invalid username or password" });
    const pwOk = await user.comparePassword(password);
    if (!pwOk) return res.status(401).json({ message: "Invalid username or password" });
    if (user.emailVerified !== true) {
      return res.status(403).json({
        success: false,
        code: "EMAIL_NOT_VERIFIED",
        emailVerified: false,
        message: "Please verify your email address before logging in. Check your inbox or request a new verification email."
      });
    }
    const payload = { id: user._id, username: user.username, role: user.role };
    const token = jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES });
    await User.findByIdAndUpdate(user._id, { lastLoginAt: new Date() }).exec();
    return res.json({ token, user: user.toJSON() });
  } catch (err) {
    console.error("login error:", err);
    return res.status(500).json({ message: "Server error" });
  }
});

router.get("/me", authMiddleware, async (req, res) => {
  try {
    return res.json({ user: req.user });
  } catch (err) {
    console.error("me error:", err);
    return res.status(500).json({ message: "Server error" });
  }
});

router.post("/verify-face", authMiddleware, uploadMultiple, async (req, res) => {
  try {
    const userObj = req.user;
    if (!userObj || !userObj._id) return res.status(401).json({ message: "Unauthorized" });

    let currentDescriptor = null;
    if (req.body.faceDescriptor) {
      try { currentDescriptor = typeof req.body.faceDescriptor === "string" ? JSON.parse(req.body.faceDescriptor) : req.body.faceDescriptor; } catch (e) { return res.status(400).json({ message: "Invalid faceDescriptor JSON." }); }
    } else if (req.files?.verificationImage?.[0]) {
      currentDescriptor = await descriptorFromBuffer(req.files.verificationImage[0].buffer);
    } else if (req.files?.faceImage?.[0]) {
      currentDescriptor = await descriptorFromBuffer(req.files.faceImage[0].buffer);
    } else if (req.file && req.file.buffer) {
      currentDescriptor = await descriptorFromBuffer(req.file.buffer);
    } else {
      return res.status(400).json({ message: "No face descriptor or image provided." });
    }

    if (!Array.isArray(currentDescriptor) || currentDescriptor.length !== 128) return res.status(400).json({ message: "Invalid face descriptor." });

    const user = await User.findById(userObj._id).exec();
    if (!user) return res.status(404).json({ message: "User not found." });

    let storedDescriptor = null;
    if (Array.isArray(user.faceDescriptor) && user.faceDescriptor.length === 128) {
      storedDescriptor = user.faceDescriptor.map(Number);
    } else if (user.faceDescriptorEncrypted) {
      try {
        const decrypted = decryptDescriptor(user.faceDescriptorEncrypted);
        storedDescriptor = JSON.parse(decrypted);
      } catch (e) {
        return res.status(500).json({ message: "Stored descriptor invalid or decrypt failed." });
      }
    } else {
      return res.status(400).json({ message: "No enrolled face on record." });
    }

    if (!Array.isArray(storedDescriptor) || storedDescriptor.length !== currentDescriptor.length) return res.status(400).json({ message: "Descriptor size mismatch." });

    const distance = euclideanDistance(currentDescriptor.map(Number), storedDescriptor.map(Number));
    const isMatch = distance <= FACE_MATCH_THRESHOLD;
    if (isMatch) {
      user.faceVerificationAttempts = 0;
      user.lastFaceVerification = new Date();
      user.lastLoginWithFace = new Date();
      user.verificationScore = Math.max(0, (FACE_MATCH_THRESHOLD - distance) / FACE_MATCH_THRESHOLD);
      user.faceVerified = true;
      await user.save();
      console.log(`Face verify SUCCESS for user=${user.username} dist=${distance.toFixed(4)}`);
      return res.json({ match: true, distance, verificationScore: user.verificationScore, message: "Face verified successfully" });
    } else {
      user.faceVerificationAttempts = (user.faceVerificationAttempts || 0) + 1;
      user.lastFailedFaceVerification = new Date();
      await user.save();
      console.log(`Face verify FAIL for user=${user.username} dist=${distance.toFixed(4)} attempts=${user.faceVerificationAttempts}`);
      if (user.faceVerificationAttempts >= MAX_FACE_FAILS) return res.status(429).json({ match: false, distance, message: "Too many failed attempts. Try again later." });
      return res.status(403).json({ match: false, distance, attempts: user.faceVerificationAttempts, message: "Face verification failed" });
    }
  } catch (err) {
    console.error("verify-face error:", err);
    return res.status(500).json({ message: "Server error", error: err.message });
  }
});

export default router;
