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

// Resolve referral codes for either ordinary students or approved ambassadors.
async function findReferralOwner(ref) {
  if (typeof ref !== "string" || !ref.trim()) return null;
  const owner = await User.findOne({ referralCode: ref.trim().toUpperCase() })
    .select("_id role status approved active")
    .exec();
  if (!owner || owner.active === false || String(owner._id) === "") return null;
  if (owner.role === "ambassador" && (owner.status !== "approved" || owner.approved !== true)) return null;
  if (owner.role !== "student" && owner.role !== "ambassador") return null;
  return owner;
}

// Keep both sides of the referral relationship consistent and award exactly
// one referral reward for each newly-created student account.
async function recordReferralReward(referrer, studentId) {
  if (!referrer?._id || !studentId || String(referrer._id) === String(studentId)) return false;

  const rewardKey = `referral:${String(studentId)}`;
  const rewardExists = await User.exists({ _id: referrer._id, "rewardHistory.key": rewardKey });
  if (rewardExists) return false;

  const student = await User.findById(studentId).select("role").lean();
  if (!student || student.role !== "student") return false;

  const reward = referrer.role === "ambassador" ? 50 : 15;
  const update = referrer.role === "ambassador"
    ? {
        $inc: { points: reward, totalReferrals: 1, "meta.ambassador.rewardPoints": reward },
        $addToSet: { referrals: studentId },
        $push: { rewardHistory: { key: rewardKey, type: "referral", title: "Student referral bonus", points: reward, date: new Date(), by: "system", referenceId: String(studentId) } }
      }
    : {
        $inc: { creditPoints: reward, totalReferrals: 1 },
        $addToSet: { referrals: studentId },
        $push: { rewardHistory: { key: rewardKey, type: "referral", title: "Student referral bonus", points: reward, date: new Date(), by: "system", referenceId: String(studentId) } }
      };

  const updated = await User.findOneAndUpdate(
    { _id: referrer._id, "rewardHistory.key": { $ne: rewardKey } },
    update,
    { new: true, runValidators: true }
  ).exec();
  if (!updated) return false;

  await User.updateOne(
    { _id: studentId, role: "student", referredBy: { $in: [null, referrer._id] } },
    { $set: { referredBy: referrer._id } }
  ).exec();
  return true;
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

    const exists = await User.findOne({ username });
    if (exists) return res.status(409).json({ message: "Username already exists" });
    if (email) {
      const emailExists = await User.findOne({ email: (email || "").toLowerCase() });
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

    // Resolve the supplied code against an existing student or approved ambassador.
    const referralOwner =
      (role || "student") === "student" ? await findReferralOwner(ref) : null;

    const userPayload = {
      username,
      password: hashed,
      role: role || "student",
      faculty: facultyId,
      department: departmentId,
      email: email || "",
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
      referredBy: referralOwner ? referralOwner._id : undefined
    };

    const user = new User(userPayload);
    await user.save();

    if (referralOwner) {
      try {
        await recordReferralReward(referralOwner, user._id);
      } catch (referralError) {
        // Registration must succeed even if referral reward processing needs retry.
        console.error("Referral reward processing error:", referralError);
      }
    }

    await DeviceRegistration.create({ deviceId, userId: user._id });

    return res.status(201).json({ message: "Registration successful. Face enrollment complete.", verificationScore: normalizedScore, profilePic: profilePicUrl, faceRegistered: true });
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

      // Apply the same referral reward rules to newly-created Google accounts.
      const referralOwner = await findReferralOwner(ref);
      if (referralOwner && String(referralOwner._id) !== String(user._id)) {
        user.referredBy = referralOwner._id;
        await user.save();
        try {
          await recordReferralReward(referralOwner, user._id);
        } catch (referralError) {
          console.error("Google referral reward processing error:", referralError);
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
