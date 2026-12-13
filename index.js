
import express from "express";
const app = express();
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import cors from "cors";
import dotenv from "dotenv";
import path from "path";
import Institution from "./models/Institution.js";
import DeviceRegistration from "./models/DeviceRegistration.js";
import cookieParser from 'cookie-parser';
import { v4 as uuidv4 } from 'uuid';
import fetch from 'node-fetch';
import tutorsRoutes from "./routes/tutors.js";
import Faculty from "./models/Faculty.js";
import Department from "./models/Department.js";
import User from "./models/User.js";
import departmentPortalRoutes from "./routes/departmentPortal.js";
const router = express.Router();
import cloudinary from 'cloudinary';
import streamifier from 'streamifier';
import nodemailer from 'nodemailer';
import crypto from 'crypto';  
import { sendEmail } from "./services/emailService.js";
import liveclassRoutes, { setupLiveClassSocket } from './routes/liveclass.js';
import { Server } from 'socket.io';
import http from "http";
import { Server as IOServer } from "socket.io";
import OneSignal from "onesignal-node";
import studentRouter from "./routes/studentDashboard.js";
import chatbotRoutes from "./routes/chatbot.js";
import authMiddleware from "./middleware/auth.js";
import authRouter from './routes/auth.js';
import { loadFaceModels } from './lib/face-verify-setup.js';



import resourceRoutes from "./routes/resourceRoutes.js";
import { uploadPaths } from "./middleware/upload.js"; 

// apply global limiter if desired:
import { globalLimiter } from "./middleware/rateLimitUser.js";

import examReportsRouter from "./routes/examReport.js";

const server = http.createServer(app);
dotenv.config();

cloudinary.v2.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});

import multer from "multer";

// Profile pic uploads
import pastQuestionsRoutes from "./routes/pastQuestions.js";
import fs from "fs";
const profilePicsDir = "./uploads/profilepics";
if (!fs.existsSync(profilePicsDir)) {
  fs.mkdirSync(profilePicsDir, { recursive: true });
}
const theoryAnswersDir = "./uploads/theory-answers";

const profilePicStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, profilePicsDir);
  },
  filename: function (req, file, cb) {
    const ext = path.extname(file.originalname);
    const base = path.basename(file.originalname, ext);
    cb(null, `${base.replace(/\s+/g,'_')}_${Date.now()}${ext}`);
  }
});
const uploadProfilePic = multer({
  storage: profilePicStorage,
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith("image/")) cb(null, true);
    else cb(new Error("Only image files allowed!"));
  }
});
// Editor image uploads
const editorUploadsDir = "./uploads/editor";
if (!fs.existsSync(editorUploadsDir)) {
  fs.mkdirSync(editorUploadsDir, { recursive: true });
}
const editorImageStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, editorUploadsDir);
  },
  filename: function (req, file, cb) {
    const ext = path.extname(file.originalname);
    const base = path.basename(file.originalname, ext);
    cb(null, `${base.replace(/\s+/g,'_')}_${Date.now()}${ext}`);
  }
});
const uploadEditorImage = multer({
  storage: editorImageStorage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith("image/")) cb(null, true);
    else cb(new Error("Only image files allowed!"));
  }
});
const theoryAnswersStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, theoryAnswersDir);
  },
  filename: function (req, file, cb) {
    const uniqueName = `${Date.now()}-${Math.round(Math.random() * 1e9)}${path.extname(file.originalname)}`;
    cb(null, uniqueName);
  }
});

const theoryAnswersFilter = (req, file, cb) => {
  const allowedMimes = [
    "image/jpeg",
    "image/png",
    "image/webp",
    "application/pdf"
  ];
  if (allowedMimes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error("Only image (JPEG, PNG, WebP) and PDF files allowed for theory answers!"));
  }
};
const uploadMultiple = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowedMimes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
    if (allowedMimes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Only image files allowed'));
    }
  }
}).fields([
  { name: 'profilePic', maxCount: 1 },
  { name: 'faceImage', maxCount: 1 }
]);
export const uploadTheoryAnswers = multer({
  storage: theoryAnswersStorage,
  fileFilter: theoryAnswersFilter,
  limits: { fileSize: 20 * 1024 * 1024 } // 20MB for theory answers
});

async function sendBlogNotification({ title, message, url }) {
  const ONESIGNAL_APP_ID = process.env.ONESIGNAL_APP_ID;
  const ONESIGNAL_API_KEY = process.env.ONESIGNAL_API_KEY;

  const payload = {
    app_id: ONESIGNAL_APP_ID,
    included_segments: ["Subscribed Users"],
    headings: { en: title },
    contents: { en: message },
    url: url,
    chrome_web_image: "https://oau.examguard.com.ng/logo.png" // Or your blog's main image
  };

  await fetch("https://onesignal.com/api/v1/notifications", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Basic ${ONESIGNAL_API_KEY}`
    },
    body: JSON.stringify(payload)
  });
}
// ============ PUSH NOTIFICATION SERVICE ============

// 1. Add this to your index.js (backend)

const oneSignalClient = new OneSignal.Client({
  userAuthKey: process.env.ONESIGNAL_USER_AUTH_KEY,
  app: {
    appAuthKey: process.env.ONESIGNAL_APP_AUTH_KEY,
    id: process.env.ONESIGNAL_APP_ID
  }
});

// ============ FUNCTION: Send Notification to All Users ============
async function sendNotificationToAllUsers(notificationData) {
  try {
    const notification = {
      contents: { en: notificationData.message },
      headings: { en: notificationData.title },
      big_picture: notificationData.image || "",
      large_icon: notificationData.icon || "",
      data: {
        url: notificationData.url || "",
        type: notificationData.type || "exam",
        examCode: notificationData.examCode || ""
      },
      included_segments: ["All"], // Send to all users
      ios_badgeType: "Increase",
      ios_badgeCount: 1
    };

    const response = await oneSignalClient.createNotification(notification);
    console.log("✓ Notification sent to all users:", response.body.id);
    return response.body;
  } catch (err) {
    console.error("❌ Failed to send notification:", err.message);
    return null;
  }
}

// ============ FUNCTION: Send Notification to Specific Segment ============
async function sendNotificationToSegment(segment, notificationData) {
  try {
    const notification = {
      contents: { en: notificationData.message },
      headings: { en: notificationData.title },
      big_picture: notificationData.image || "",
      large_icon: notificationData.icon || "",
      data: {
        url: notificationData.url || "",
        type: notificationData.type || "exam",
        examCode: notificationData.examCode || ""
      },
      included_segments: [segment],
      ios_badgeType: "Increase",
      ios_badgeCount: 1
    };

    const response = await oneSignalClient.createNotification(notification);
    console.log(`✓ Notification sent to ${segment}:`, response.body.id);
    return response.body;
  } catch (err) {
    console.error("❌ Failed to send notification:", err.message);
    return null;
  }
}


const uploadDir = "./uploads/broadcasts";
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

import newsletterRoutes from "./routes/newsletter.js";
import Broadcast from "./models/Broadcast.js";
import broadcastsRoutes from "./routes/broadcasts.js";
import adminRoutes from "./routes/admin.js";
import responsesRoutes from "./routes/responses.js";
import settingsRoutes from "./routes/settings.js";
import intelliClassRoutes from './routes/intelliClass.js';
import marketplaceRoutes from "./routes/marketplace.js";
import bloggerAuthRoutes from "./routes/bloggerAuth.js";
import offerRoutes from "./routes/offers.js";
import postsRoutes from './routes/posts.js';
import adminPostsRoutes from './routes/adminPosts.js';
import myPostsRoutes from './routes/myPosts.js';
import accountSettingsRouter from './routes/accountSettings.js';
import taxonomyRoutes from './routes/taxonomy.js';
import buyerDashboardRoutes from "./routes/buyerDashboard.js";
import ambassadorRoutes from "./routes/ambassadors.js";
import resourcesRoutes from "./routes/resources.js";
import Progress from "./models/Progress.js";
import { authenticate, authorizeRole } from "./middleware/authenticate.js";
import affiliateRoutes from "./routes/affiliate.js";
import massagesRoutes from './routes/massages.js';
import cartRoutes from './routes/cart.js';
import schoolRegistrationRoutes from "./routes/schoolRegistration.js";
import ordersRoutes from './routes/orders.js';
import studypadiRoutes from "./routes/studypadi.js";
import studypadiAiRoutes from "./routes/studypadi-ai.js";
import studentsRouter from './routes/students.js';
import assignmentsRouter from './routes/assignments.js';
import resourcesGridFSRoutes from "./routes/resources-gridfs.js";
import discussionsRouter from "./routes/discussions.js";
import letRoutes from "./routes/let.js";
import walletRoutes from "./routes/wallet.js";
import banksRoutes from "./routes/banks.js";
import lecturerDashboardRoutes from "./routes/lecturerDashboard.js";
import aiMaterialRoutes from "./routes/aiMaterial.js";
import theoryAnswersRoutes from "./routes/theoryAnswers.js";
import theoryAttemptsRoutes from "./routes/theoryAttempts.js";
import theoryQuestionsRoutes from "./routes/theoryQuestions.js";
import codecxregRoutes from "./routes/codecxreg.js";
import withdrawalRoutes from "./routes/withdrawals.js";
import rewardsRoutes from "./routes/rewards.js";
import questionSetRoutes from "./routes/questionsets.js";
import resultsRoutes from "./routes/results.js";
import scheduleRoutes from "./routes/schedule.js";
import notificationsRoutes from "./routes/notifications.js";
import adminStatsRoutes from "./routes/adminStats.js";
import superadminRoutes from "./routes/superadmin.js";
import messagesRoutes from "./routes/messages.js";
import usersRoutes from "./routes/users.js";
import formsRoutes from "./routes/forms.js";
import tasksRoutes from './routes/tasks.js';
import resourceChapterRoutes from "./routes/resourceChapter.js";
import registrationsRoutes from "./routes/registrations.js";
import applicationsRoutes from "./routes/applications.js";
import bloggerDashboardRoutes from "./routes/bloggerDashboard.js";
import BloggerDashboard from "./models/BloggerDashboard.js";
import reviewsRoutes from "./routes/reviews.js";
import supportRoutes from "./routes/support.js";
import Ad from "./models/Ad.js";
import affiliateAuthRoutes from "./routes/affiliateAuth.js";
import creditRoutes from "./routes/credit.js";
import kiaChatEndpoint from "./routes/kiaChatEndpoint.js";
import lectureNotesRoutes from "./routes/lectureNotes.js";
import aiChatRoutes from "./routes/aiChat.js";
import aiPracticeRoutes from "./routes/aiPractice.js";
import studentAuthRoutes from "./routes/studentAuth.js";
import oauWizardChatRoutes from "./routes/oauWizardChat.js";
import examSetRoutes from "./routes/examSet.js";
import cbtQuestionsRoutes from "./routes/cbtQuestions.js";
const memStorage = multer.memoryStorage();
import pastQuestionsRoute from "./routes/pastQuestion.js";
const uploadToMemory = multer({ storage: memStorage });
import { avatarUpload } from "./middleware/upload.js";
import publishersRouter from "./routes/publishers.js";
import taskActionsRouter from "./routes/taskActions.js";
import coursesRouter from "./routes/courses.js";
import subcoursesRouter from "./routes/subcourses.js";
import rccgUsersRouter from "./routes/rccg_users.js";
import adminWalletRoutes from './routes/adminWallet.js';


router.post(
  "/upload-avatar",
  authMiddleware,
  avatarUpload.single("avatar"),
  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({
          error: "Please upload an image."
        });
      }

      const user = await User.findByIdAndUpdate(
        req.user.id,
        {
          profilePic: req.file.publicUrl
        },
        {
          new: true
        }
      ).select("-password");

      res.json({
        success: true,
        message: "Profile picture updated successfully.",
        profilePicture: req.file.publicUrl,
        user
      });
    } catch (err) {
      console.error(err);
      res.status(500).json({
        error: "Failed to upload profile picture."
      });
    }
  }
);
const {
  MONGODB_URI,
  JWT_SECRET,
  FRONTEND_ORIGIN,
  FROTEND_ORIGIN
} = process.env;
const PORT = process.env.PORT || 10000;

if (!MONGODB_URI || !JWT_SECRET || !FRONTEND_ORIGIN) {
  throw new Error("Missing required environment variables. Check MONGODB_URI, JWT_SECRET, FRONTEND_ORIGIN.");
}
// Serve uploaded files (make sure UPLOAD_DIR matches middleware/upload.js — default is ./uploads)
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(process.cwd(), "uploads");
app.use("/uploads", express.static(UPLOAD_DIR, { maxAge: "100d" }));

const rawOrigins = (process.env.ALLOWED_ORIGINS || "https://newschapp.vercel.app")
  .split(",").map(value => value.trim()).filter(Boolean);
const devOrigins = [
  "https://drich.examguard.com.ng",
  "https://ambassadors-phi.vercel.app",
  "https://ambassador.examguard.com.ng",
  "https://newschapp-g3nxqj96q-richardtim230s-projects.vercel.app",
  "https://tutor-rosy.vercel.app",
  "https://www.examguard.com.ng",
  "https://codecx.examguard.com.ng",
  "https://new-sch-app-je3v.vercel.app",
  "https://registrar.examguard.com.ng",
  "https://newschapp.vercel.app",
  "https://oau.examguard.com.ng",
  "https://examguard.goldlincschools.com.ng"
];

// Keep the configured production frontend origins, legacy environment variable
// spelling, and existing explicitly trusted origins working.
const ALLOWED_ORIGINS = Array.from(new Set([
  ...rawOrigins,
  FRONTEND_ORIGIN,
  FROTEND_ORIGIN,
  ...devOrigins
].filter(value => typeof value === "string" && value.trim()).map(value => value.trim().replace(/\/$/, ""))));

// Department websites use one DNS label directly under examguard.com.ng:
// chemistry.examguard.com.ng, physics.examguard.com.ng, etc.
// Accept HTTPS origins only, with no port/path/query/hash and no nested subdomains.
const DEPARTMENT_SUBDOMAIN_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.examguard\.com\.ng$/i;
const RESERVED_EXAMCOMPASS_SUBDOMAINS = new Set([
  "www", "api", "admin", "mail", "ftp", "cdn", "static", "app",
  "drich", "ambassador", "ambassadors", "codecx", "registrar", "newschapp", "oau"
]);

function isAllowedDepartmentOrigin(origin) {
  if (typeof origin !== "string" || !origin) return false;

  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return false;
    // Browser Origin headers are serialized origins, not full URLs.
    if (parsed.origin !== origin) return false;

    const hostname = parsed.hostname.toLowerCase();
    if (!DEPARTMENT_SUBDOMAIN_PATTERN.test(hostname)) return false;

    const departmentSlug = hostname.slice(0, -".examguard.com.ng".length);
    return !RESERVED_EXAMCOMPASS_SUBDOMAINS.has(departmentSlug);
  } catch {
    return false;
  }
}

// Shared by Express CORS and Socket.IO so both transports enforce identical rules.
function isAllowedOrigin(origin) {
  return !origin || ALLOWED_ORIGINS.includes(origin) || isAllowedDepartmentOrigin(origin);
}

const corsOptions = {
  origin: function (origin, callback) {
    if (isAllowedOrigin(origin)) return callback(null, true);
    return callback(new Error("CORS policy: This origin is not allowed: " + origin));
  },
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "Accept", "X-Requested-With"],
  exposedHeaders: ["Authorization"], // expose if your API returns auth headers
  credentials: true,
  optionsSuccessStatus: 204
};

// Register middleware (make sure this runs BEFORE route registrations)
app.use(cors(corsOptions));
app.options("*", cors(corsOptions)); 
// Increase limits for JSON and urlencoded bodies
app.use(express.json({
  limit: "20mb",
  verify: (req, res, buf) => {
    req.rawBody = Buffer.from(buf);
  }
}));
app.use(express.urlencoded({ limit: '20mb', extended: true }));

// Do not add a second permissive CORS middleware here; corsOptions above is authoritative.
app.use(cookieParser());
// Render runs behind one trusted reverse proxy. Avoid trust-proxy=true, which
// lets clients spoof forwarded IP headers and breaks express-rate-limit validation.
app.set("trust proxy", 1);
// Set device_id cookie if not present
app.use((req, res, next) => {
  if (!req.cookies.device_id) {
    const deviceId = uuidv4();
    res.cookie('device_id', deviceId, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production', // only over HTTPS in prod
      sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
      maxAge: 1000 * 60 * 60 * 24 * 365 * 5 // 5 years
    });
    req.cookies.device_id = deviceId; // so it's available during this request
  }
  next();
});
// parse form fields
app.use(express.json());
app.use(express.urlencoded({ extended: true }));


// Mount API
app.use("/api/resource", resourceRoutes);


app.use("/api/forms", formsRoutes);
app.use("/api/credit", creditRoutes);
app.use("/uploads/broadcasts", express.static(path.join(process.cwd(), "uploads/broadcasts")));
app.use("/api/broadcasts", broadcastsRoutes);
app.use("/api/oau-wizard", oauWizardChatRoutes);
// ONE-TIME OAU ACADEMIC DATA + SHORT DEPARTMENT PORTAL SLUG MIGRATION.
// A MongoDB marker makes this safe to leave in place after the first successful run.
async function runOAUAcademicMigrationOnce() {
  const migrationName = "oau-academic-link-and-short-slugs-v1";
  const migrations = mongoose.connection.collection("system_migrations");
  const alreadyCompleted = await migrations.findOne({ _id: migrationName });
  if (alreadyCompleted) {
    console.log("OAU academic migration already completed; skipping.");
    return;
  }

  const institutionCandidates = await Institution.find({
    $or: [
      { name: { $regex: "Obafemi\\s+Awolowo\\s+University", $options: "i" } },
      { abbreviation: { $regex: "^OAU$", $options: "i" } }
    ]
  }).sort({ createdAt: 1 }).exec();

  const oau = institutionCandidates.find(item =>
    /^Obafemi\s+Awolowo\s+University(?:\s*\(OAU\))?$/i.test(String(item.name || "").trim())
  ) || institutionCandidates.find(item => /^OAU$/i.test(String(item.abbreviation || "").trim()));

  if (!oau) {
    throw new Error("Obafemi Awolowo University (OAU) institution record was not found. Create/confirm it in the Institutions collection, then restart to retry.");
  }

  if (!String(oau.abbreviation || "").trim()) {
    oau.abbreviation = "OAU";
    await oau.save();
  }

  const normalizeFacultyName = value => String(value || "")
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .trim().replace(/\s+/g, " ").toLowerCase();

  // Merge same-named faculties before assigning them all to OAU. References in
  // Departments and Users are redirected to the retained faculty document.
  const faculties = await Faculty.find({}).sort({ createdAt: 1, _id: 1 }).exec();
  const facultyGroups = new Map();
  for (const faculty of faculties) {
    const key = normalizeFacultyName(faculty.name);
    if (!key) {
      faculty.institution = oau._id;
      await faculty.save();
      continue;
    }
    if (!facultyGroups.has(key)) facultyGroups.set(key, []);
    facultyGroups.get(key).push(faculty);
  }

  let mergedFacultyCount = 0;
  for (const group of facultyGroups.values()) {
    group.sort((a, b) => {
      const aOau = String(a.institution || "") === String(oau._id) ? 0 : 1;
      const bOau = String(b.institution || "") === String(oau._id) ? 0 : 1;
      return aOau - bOau || String(a._id).localeCompare(String(b._id));
    });
    const canonical = group[0];

    for (const duplicate of group.slice(1)) {
      await Department.updateMany(
        { faculty: duplicate._id },
        { $set: { faculty: canonical._id } }
      );
      await User.collection.updateMany(
        { faculty: { $in: [duplicate._id, String(duplicate._id)] } },
        { $set: { faculty: canonical._id } }
      );
      await Faculty.deleteOne({ _id: duplicate._id });
      mergedFacultyCount += 1;
    }

    if (String(canonical.institution || "") !== String(oau._id)) {
      canonical.institution = oau._id;
      await canonical.save();
    }
  }

  // Ensure even legacy departments with a missing/broken faculty reference can
  // be placed under OAU without deleting their department records.
  let fallbackFaculty = await Faculty.findOne({
    institution: oau._id,
    name: "Unassigned Faculty"
  }).exec();

  const departments = await Department.find({}).sort({ _id: 1 }).exec();
  const validFacultyIds = new Set((await Faculty.find({ institution: oau._id }).select("_id").lean())
    .map(item => String(item._id)));

  for (const department of departments) {
    if (!department.faculty || !validFacultyIds.has(String(department.faculty))) {
      if (!fallbackFaculty) {
        fallbackFaculty = await Faculty.create({
          name: "Unassigned Faculty",
          institution: oau._id
        });
        validFacultyIds.add(String(fallbackFaculty._id));
      }
      department.faculty = fallbackFaculty._id;
    }
    department.institution = oau._id;
    await department.save();
    await User.collection.updateMany(
      { department: { $in: [department._id, String(department._id)] } },
      { $set: { institution: oau._id, faculty: department.faculty, department: department._id } }
    );
  }

  // Faculty-only users are also brought into the same institution scope.
  const oauFacultyIds = (await Faculty.find({ institution: oau._id }).select("_id").lean()).map(item => item._id);
  if (oauFacultyIds.length) {
    await User.collection.updateMany(
      { faculty: { $in: oauFacultyIds.concat(oauFacultyIds.map(String)) } },
      { $set: { institution: oau._id } }
    );
  }

  // Compact, readable portal labels. Department display names are NOT changed.
  const shortTerms = {
    biochemistry: "biochem", molecular: "mol", biology: "bio",
    computer: "comp", computing: "comp", science: "sci",
    engineering: "eng", technology: "tech", electrical: "elect",
    electronic: "elect", electronics: "elect", mechanical: "mech",
    agricultural: "agric", agriculture: "agric", medicine: "med",
    medical: "med", pharmacy: "pharm", education: "edu",
    environmental: "env", management: "mgt", accounting: "acct",
    political: "pol", sociology: "socio", linguistics: "ling",
    statistics: "stats", mathematics: "math", mathematical: "math",
    physics: "phys", chemistry: "chem", microbiology: "micro",
    anatomy: "anat", physiology: "physio", dentistry: "dent",
    nursing: "nurs", architecture: "arch", law: "law",
    economics: "econ", history: "hist", philosophy: "philo",
    psychology: "psych", geology: "geo", geography: "geog",
    zoology: "zool", botany: "bot", agricultural: "agric",
    production: "prod", animal: "anim", veterinary: "vet",
    communication: "comm", journalism: "journ", theatre: "theatre",
    performing: "perform", arts: "arts", language: "lang",
    literature: "lit", public: "pub", administration: "admin",
    international: "intl", relations: "rel", social: "soc",
    statistics: "stats", information: "info", materials: "mat",
    metallurgical: "met", mining: "min", petroleum: "petro",
    civil: "civil", structural: "struct", quantity: "qst",
    surveying: "survey", estate: "estate", urban: "urban",
    regional: "reg", planning: "plan", food: "food",
    nutrition: "nutri", family: "family", consumer: "cons",
    primary: "prim", health: "health", technology: "tech"
  };
  const ignoredWords = new Set(["department", "faculty", "of", "and", "the", "in", "for"]);

  const compactDepartmentPart = value => {
    const words = String(value || "").toLowerCase().normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .match(/[a-z0-9]+/g) || [];
    const useful = words.filter(word => !ignoredWords.has(word));
    if (!useful.length) return "dept";
    let parts = useful.map(word => shortTerms[word] || (word.length > 7 ? word.slice(0, 6) : word));
    parts = parts.filter((part, index) => parts.indexOf(part) === index);
    // For long multi-part titles, keep the portal identity compact while
    // retaining enough of the subject name to be recognizable.
    if (parts.length > 3) parts = [parts[0], parts.slice(1, 3).join("")];
    let result = parts.slice(0, 3).join("-");
    result = result.replace(/[^a-z0-9-]/g, "").replace(/-+/g, "-").replace(/^-|-$/g, "");
    return result.slice(0, 25).replace(/-+$/g, "") || "dept";
  };

  // First move every existing slug out of the way so the unique MongoDB slug
  // index cannot collide with a new compact slug during the migration.
  for (const department of departments) {
    const temporarySlug = `oau-mig-${String(department._id).replace(/[^a-f0-9]/gi, "").slice(-18)}`;
    await Department.updateOne({ _id: department._id }, { $set: { slug: temporarySlug } });
  }

  const usedSlugs = new Set();
  for (const department of departments) {
    const base = `${compactDepartmentPart(department.name)}-oau`.slice(0, 40).replace(/-+$/g, "");
    let candidate = base;
    let suffix = 2;
    while (usedSlugs.has(candidate) || await Department.exists({ slug: candidate, _id: { $ne: department._id } })) {
      const tail = `-${suffix++}`;
      candidate = `${base.slice(0, 40 - tail.length)}${tail}`;
    }
    usedSlugs.add(candidate);
    await Department.updateOne(
      { _id: department._id },
      { $set: { slug: candidate, institution: oau._id } }
    );
  }

  await migrations.insertOne({
    _id: migrationName,
    completedAt: new Date(),
    institutionId: oau._id,
    facultyCount: await Faculty.countDocuments({ institution: oau._id }),
    departmentCount: departments.length,
    mergedFacultyCount
  });

  console.log(
    `OAU academic migration complete: ${departments.length} department(s), ` +
    `${await Faculty.countDocuments({ institution: oau._id })} faculty/faculties, ` +
    `${mergedFacultyCount} duplicate faculty record(s) merged.`
  );
}

// TEMPORARY ONE-TIME DEPARTMENT PORTAL MIGRATION.
// The database marker prevents this from running again on later restarts.
// Remove this block after the deployment logs show "Department portal migration complete".
async function runDepartmentPortalMigrationOnce() {
  const migrationName = "department-portal-slugs-v1";
  const migrations = mongoose.connection.collection("system_migrations");
  const alreadyCompleted = await migrations.findOne({ _id: migrationName });
  if (alreadyCompleted) {
    console.log("Department portal migration already completed; skipping.");
    return;
  }

  const slugifyDepartment = value => String(value || "").toLowerCase().normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
    .slice(0, 55).replace(/-+$/g, "");

  const departments = await Department.find({}).select("_id name slug").sort({ _id: 1 }).lean();
  const usedSlugs = new Set();
  for (const department of departments) {
    const base = slugifyDepartment(department.name) || `department-${String(department._id).slice(-6)}`;
    let slug = base;
    let suffix = 2;
    while (usedSlugs.has(slug)) {
      slug = `${base.slice(0, 63 - String(suffix).length - 1)}-${suffix++}`;
    }
    usedSlugs.add(slug);
    if (department.slug !== slug) {
      await Department.updateOne({ _id: department._id }, { $set: { slug } });
    }
  }

  await migrations.insertOne({ _id: migrationName, completedAt: new Date(), departmentCount: departments.length });
  console.log(`Department portal migration complete: ${departments.length} department(s) processed.`);
}

mongoose.connect(MONGODB_URI)
  .then(async () => {
    console.log("MongoDB connected");
    try {
      const facultyIndexes = await Faculty.collection.indexes().catch(() => []);
      const legacyUniqueName = facultyIndexes.find(index => index.name === "name_1" && index.unique);
      if (legacyUniqueName) await Faculty.collection.dropIndex("name_1");
      await Faculty.collection.createIndex({ institution: 1, name: 1 }, { unique: true, collation: { locale: "en", strength: 2 }, partialFilterExpression: { institution: { $type: "objectId" } }, name: "institution_1_name_1" });
    } catch (facultyIndexError) { console.error("Faculty index migration warning:", facultyIndexError.message); }
    try {
      await runDepartmentPortalMigrationOnce();
      await runOAUAcademicMigrationOnce();
    } catch (migrationError) {
      // Do not prevent the API from starting; the migration can retry on the next restart.
      console.error("Department portal migration failed:", migrationError);
    }
  })
  .catch(err => console.error("MongoDB error", err));

app.use("/api/users", usersRoutes);

// Institution directory for the central academic administration page.
app.get("/api/institutions", async (req, res) => {
  try {
    const institutions = await Institution.find().sort({ name: 1 }).select("name abbreviation slug domain isDefault");
    res.json(institutions);
  } catch (e) {
    res.status(500).json({ message: "Unable to load institutions." });
  }
});

// ===== INSTITUTION-SCOPED FACULTY ROUTES =====
app.get("/api/faculties", async (req, res) => {
  try {
    const filter = {};
    if (req.query.institution) filter.institution = req.query.institution;
    const list = await Faculty.find(filter).sort({ name: 1 }).populate("institution", "name abbreviation slug");
    res.json(list);
  } catch (e) { res.status(500).json({ message: "Unable to load faculties" }); }
});
app.post("/api/faculties", authenticate, authorizeRole("admin", "superadmin"), async (req, res) => {
  try {
    const name = String(req.body.name || "").trim();
    const institutionId = req.body.institution;
    if (!name || !institutionId) return res.status(400).json({ message: "Faculty name and institution are required." });
    const institutionDoc = await Institution.findById(institutionId);
    if (!institutionDoc) return res.status(400).json({ message: "Institution not found." });
    const faculty = await Faculty.create({ name, institution: institutionDoc._id });
    res.status(201).json(faculty);
  } catch (e) { res.status(e.code === 11000 ? 409 : 400).json({ message: e.code === 11000 ? "This faculty already exists in the selected institution." : e.message }); }
});
app.put("/api/faculties/:id", authenticate, authorizeRole("admin", "superadmin"), async (req, res) => {
  try {
    const faculty = await Faculty.findById(req.params.id);
    if (!faculty) return res.status(404).json({ message: "Faculty not found" });
    if (req.body.name !== undefined) faculty.name = String(req.body.name).trim();
    if (req.body.institution !== undefined) {
      const inst = await Institution.findById(req.body.institution);
      if (!inst) return res.status(400).json({ message: "Institution not found" });
      faculty.institution = inst._id;
    }
    await faculty.save(); res.json(faculty);
  } catch (e) { res.status(e.code === 11000 ? 409 : 400).json({ message: e.message }); }
});

app.delete("/api/faculties/:id", authenticate, authorizeRole("admin", "superadmin"), async (req, res) => {
  try {
    const faculty = await Faculty.findById(req.params.id);
    if (!faculty) return res.status(404).json({ message: "Faculty not found." });
    const linked = await Department.exists({ faculty: faculty._id });
    if (linked) return res.status(409).json({ message: "This faculty still has departments. Move or remove those departments before deleting it." });
    await faculty.deleteOne();
    res.json({ success: true, message: "Faculty deleted." });
  } catch (e) { res.status(400).json({ message: e.message }); }
});

// Department portal subdomains use a short department label + official school code.
function departmentSlugPart(value) {
  return String(value || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 38).replace(/-+$/g, "");
}
function institutionCode(institution) {
  const explicit = String(institution?.abbreviation || "").trim();
  if (explicit) return departmentSlugPart(explicit).replace(/-/g, "").slice(0, 12);
  const initials = String(institution?.name || "").split(/\s+/).filter(Boolean).map(w => w[0]).join("").toLowerCase().replace(/[^a-z0-9]/g, "");
  return initials.slice(0, 12) || "school";
}
async function uniqueDepartmentSlug(name, institution, excludeId = null) {
  const base = `${departmentSlugPart(name) || "department"}-${institutionCode(institution)}`.slice(0, 63).replace(/-+$/g, "");
  let candidate = base, suffix = 2;
  while (await Department.exists({ slug: candidate, ...(excludeId ? { _id: { $ne: excludeId } } : {}) })) {
    const tail = `-${suffix++}`; candidate = `${base.slice(0, 63 - tail.length)}${tail}`;
  }
  return candidate;
}

// Create department, link its school and faculty, and provision its first administrator.
app.post("/api/departments", authenticate, authorizeRole("admin", "superadmin"), async (req, res) => {
  let createdUser = null;
  let createdDepartment = null;
  try {
    const name = String(req.body.name || "").trim();
    const institutionId = req.body.institution || req.body.institutionId;
    const facultyId = req.body.faculty;
    const adminName = String(req.body.adminName || req.body.administratorName || req.body.adminFullname || "").trim();
    const adminEmail = String(req.body.adminEmail || req.body.administratorEmail || "").trim().toLowerCase();
    if (!name || !institutionId || !facultyId) {
      return res.status(400).json({ message: "Department name, institution and faculty are required." });
    }
    if ((adminName && !adminEmail) || (!adminName && adminEmail) || (adminEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail))) {
      return res.status(400).json({ message: "To create a new administrator account, provide both a full name and a valid email address. You may leave both blank to link an existing user later." });
    }
    const [institutionDoc, facultyDoc] = await Promise.all([Institution.findById(institutionId), Faculty.findOne({ _id: facultyId, institution: institutionId })]);
    if (!institutionDoc) return res.status(400).json({ message: "Institution not found." });
    if (!facultyDoc) return res.status(400).json({ message: "The selected faculty does not belong to the selected institution." });
    if (await Department.exists({ name, faculty: facultyId, institution: institutionId })) return res.status(409).json({ message: "This department already exists under the selected faculty and institution." });
    if (adminEmail && await User.findOne({ email: adminEmail })) return res.status(409).json({ message: "An account with the administrator email already exists. Choose the existing-user option and link that account instead." });

    const slug = await uniqueDepartmentSlug(name, institutionDoc);
    createdDepartment = await Department.create({ name, slug, institution: institutionDoc._id, faculty: facultyDoc._id, subtitle: req.body.subtitle || "", backgroundImage: req.body.backgroundImage || "", courses: Array.isArray(req.body.courses) ? req.body.courses : [], contactEmail: adminEmail || "" });
    if (!adminName && !adminEmail) return res.status(201).json({ success: true, message: "Department created. Link an existing ExamCompass user as its administrator.", department: createdDepartment, administrator: null, setupEmailSent: false });

    const baseUsername = (adminEmail.split("@")[0].toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 18) || "deptadmin");
    let username = `${baseUsername}_${String(createdDepartment._id).slice(-5)}`;
    while (await User.exists({ username })) username = `${baseUsername}_${crypto.randomBytes(3).toString("hex")}`;
    const temporaryPassword = crypto.randomBytes(32).toString("hex");
    const passwordHash = await bcrypt.hash(temporaryPassword, 12);
    const setupToken = crypto.randomBytes(32).toString("hex");
    const tokenHash = crypto.createHash("sha256").update(setupToken).digest("hex");
    createdUser = await User.create({ fullname: adminName, username, email: adminEmail, password: passwordHash, role: "department_admin", userType: "staff", institution: institutionDoc._id, faculty: facultyDoc._id, department: createdDepartment._id, active: false, approved: false, status: "pending", emailVerified: false, resetPasswordToken: tokenHash, resetPasswordExpires: new Date(Date.now() + 48 * 60 * 60 * 1000) });
    createdDepartment.staff.push({ user: createdUser._id, role: "department_admin" });
    await createdDepartment.save();

    const setupUrl = `https://${slug}.examguard.com.ng/department-admin-setup?token=${encodeURIComponent(setupToken)}`;
    const safe = value => String(value || "").replace(/[&<>\"']/g, ch => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", "\"":"&quot;", "'":"&#39;" }[ch]));
    const brandLogo = "https://oau.examguard.com.ng/logo.png";
    const emailShell = (content) => `<div style="margin:0;background:#f2f5f9;padding:32px 12px;font-family:Arial,sans-serif;color:#1b2d42"><div style="max-width:620px;margin:auto;background:#fff;border:1px solid #e4eaf1;border-radius:16px;overflow:hidden"><div style="background:#102b4e;padding:25px 30px;text-align:center"><img src="${brandLogo}" alt="ExamCompass" style="max-width:150px;max-height:54px;object-fit:contain"><div style="color:#dce8f5;font-size:11px;letter-spacing:2px;margin-top:10px">ACADEMIC PORTAL</div></div><div style="padding:32px 30px">${content}</div><div style="padding:18px 30px;background:#f7f9fc;color:#718096;font-size:11px;text-align:center">ExamCompass Africa · Supporting teaching, learning and academic communities</div></div></div>`;
    try {
      await sendEmail({ to: adminEmail, subject: `Action required: activate your ${name} administrator account`, html: emailShell(`<h2 style="color:#102b4e;margin:0 0 14px">Your department portal is ready</h2><p>Hello ${safe(adminName)},</p><p>An ExamCompass department administrator account has been prepared for you. You have been nominated to help manage the <strong>${safe(name)}</strong> portal at <strong>${safe(institutionDoc.name)}</strong>.</p><div style="background:#f3f7fb;border-radius:10px;padding:16px 18px;line-height:1.8;font-size:13px"><b>Username:</b> ${safe(username)}<br><b>Department:</b> ${safe(name)}<br><b>Faculty:</b> ${safe(facultyDoc.name)}<br><b>Institution:</b> ${safe(institutionDoc.name)}</div><p>To get started, set a secure password using the button below. This private link expires in 48 hours and can only be used once.</p><p style="text-align:center;margin:28px 0"><a href="${setupUrl}" style="display:inline-block;background:#245b91;color:#fff;padding:14px 24px;border-radius:8px;text-decoration:none;font-weight:bold">Verify and set password</a></p><p style="font-size:12px;color:#66788a">If the button does not open, copy this address into your browser:<br><a href="${setupUrl}">${safe(setupUrl)}</a></p><p>We look forward to welcoming you to the ExamCompass academic community.</p><p>Regards,<br><strong>ExamCompass Team</strong></p>`), text: `Hello ${adminName}, your ${name} department administrator account at ${institutionDoc.name} is ready. Username: ${username}. Open this department portal link to verify and set your password (expires in 48 hours): ${setupUrl}` });
    } catch (mailError) {
      await Department.updateOne({ _id: createdDepartment._id }, { $pull: { staff: { user: createdUser._id } } });
      await User.deleteOne({ _id: createdUser._id });
      await Department.deleteOne({ _id: createdDepartment._id });
      return res.status(503).json({ message: "Department was not created because the administrator setup email could not be sent. Check RESEND_API_KEY and RESEND_FROM_EMAIL, then try again.", emailError: mailError.message });
    }
    return res.status(201).json({ success: true, message: "Department created and administrator invitation emailed.", department: createdDepartment, administrator: { fullname: adminName, email: adminEmail, username, role: "department_admin" }, setupEmailSent: true });
  } catch (e) {
    if (createdUser?._id) await User.deleteOne({ _id: createdUser._id }).catch(() => {});
    if (createdDepartment?._id) await Department.deleteOne({ _id: createdDepartment._id }).catch(() => {});
    return res.status(e.code === 11000 ? 409 : 400).json({ message: e.code === 11000 ? "A matching department, faculty or username already exists." : e.message });
  }
});

// Hosted password-setup form for the emailed one-time administrator invitation.
app.get("/department-admin-setup", (req, res) => {
  const token = String(req.query.token || "");
  if (!token) return res.status(400).send("Invalid setup link.");
  res.type("html").send(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Activate department account</title><style>body{font-family:Arial,sans-serif;background:#f3f6fa;display:grid;place-items:center;min-height:100vh;margin:0}.card{background:#fff;padding:32px;border-radius:14px;max-width:420px;width:calc(100% - 40px);box-shadow:0 12px 40px #102a4320}input,button{box-sizing:border-box;width:100%;padding:13px;margin:9px 0;border:1px solid #ccd5e0;border-radius:8px}button{background:#174a83;color:white;font-weight:bold;cursor:pointer}#message{line-height:1.5}</style></head><body><form class="card" id="form"><h2>Activate your department account</h2><p>Choose a secure password to activate your ExamCompass departmental administrator account.</p><input id="password" type="password" minlength="10" placeholder="New password (at least 10 characters)" required><input id="confirm" type="password" minlength="10" placeholder="Confirm password" required><button>Activate account</button><p id="message"></p></form><script>const token=${JSON.stringify(token)};document.getElementById('form').addEventListener('submit',async e=>{e.preventDefault();const password=document.getElementById('password').value;const confirm=document.getElementById('confirm').value;const m=document.getElementById('message');if(password!==confirm){m.textContent='Passwords do not match.';return}m.textContent='Activating…';try{const r=await fetch('/api/department-admin/activate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,password})});const d=await r.json();m.textContent=d.message|| (r.ok?'Account activated.':'Unable to activate account.');if(r.ok){document.getElementById('form').innerHTML='<h2>Account activated</h2><p>Your password has been set. You can now sign in to ExamCompass.</p>'}}catch(_){m.textContent='Network error. Please try again.'}});</script></body></html>`);
});
app.post("/api/department-admin/activate", async (req, res) => {
  try {
    const token = String(req.body.token || ""); const password = String(req.body.password || "");
    if (!token || password.length < 10) return res.status(400).json({ message: "A valid invitation token and password of at least 10 characters are required." });
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const user = await User.findOne({ role: "department_admin", resetPasswordToken: tokenHash, resetPasswordExpires: { $gt: new Date() } });
    if (!user) return res.status(400).json({ message: "This invitation link is invalid, expired or already used. Ask your institution administrator to send a new invitation." });
    const department = await Department.findById(user.department).populate("institution", "name").populate("faculty", "name");
    if (!department) return res.status(400).json({ message: "The department linked to this invitation could not be found." });
    if (req.body.departmentSlug && String(req.body.departmentSlug).toLowerCase() !== String(department.slug).toLowerCase()) return res.status(403).json({ message: "This invitation belongs to a different department portal." });
    user.password = await bcrypt.hash(password, 12); user.resetPasswordToken = undefined; user.resetPasswordExpires = undefined; user.active = true; user.approved = true; user.status = "active"; user.emailVerified = true;
    await user.save();
    const portalUrl = `https://${department.slug}.examguard.com.ng`;
    const safe = value => String(value || "").replace(/[&<>\"']/g, ch => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", "\"":"&quot;", "'":"&#39;" }[ch]));
    const logo = "https://oau.examguard.com.ng/logo.png";
    const welcomeHtml = `<div style="margin:0;background:#f2f5f9;padding:32px 12px;font-family:Arial,sans-serif;color:#1b2d42"><div style="max-width:620px;margin:auto;background:#fff;border:1px solid #e4eaf1;border-radius:16px;overflow:hidden"><div style="background:#102b4e;padding:25px 30px;text-align:center"><img src="${logo}" alt="ExamCompass" style="max-width:150px;max-height:54px;object-fit:contain"><div style="color:#dce8f5;font-size:11px;letter-spacing:2px;margin-top:10px">DEPARTMENT ADMINISTRATOR</div></div><div style="padding:32px 30px"><h2 style="color:#102b4e;margin:0 0 14px">Welcome aboard, ${safe(user.fullname || user.username)}!</h2><p>Your email has been verified and your department administrator account is now active. We are delighted to welcome you to the ExamCompass academic community.</p><div style="background:#f3f7fb;border-radius:10px;padding:16px 18px;line-height:1.8;font-size:13px"><b>Department:</b> ${safe(department.name)}<br><b>Faculty:</b> ${safe(department.faculty?.name)}<br><b>Institution:</b> ${safe(department.institution?.name)}<br><b>Username:</b> ${safe(user.username)}</div><h3 style="color:#102b4e;font-size:15px;margin:24px 0 10px">A few steps to get started</h3><ol style="padding-left:20px;line-height:1.8;font-size:13px"><li>Visit your department portal using the button below.</li><li>Sign in with your existing/new account email or username and the password you just created.</li><li>Review your department information and familiarise yourself with the available management tools.</li><li>Keep your login details private and contact your central administrator if you need help.</li></ol><p style="text-align:center;margin:26px 0"><a href="${portalUrl}" style="display:inline-block;background:#245b91;color:#fff;padding:14px 24px;border-radius:8px;text-decoration:none;font-weight:bold">Open my department portal</a></p><p>Thank you for helping your department build a more connected academic community.</p><p>Warm regards,<br><strong>ExamCompass Team</strong></p></div><div style="padding:18px 30px;background:#f7f9fc;color:#718096;font-size:11px;text-align:center">ExamCompass Africa · Supporting teaching, learning and academic communities</div></div></div>`;
    let welcomeEmailSent = true;
    try { await sendEmail({ to: user.email, subject: `Welcome to ${department.name} on ExamCompass`, html: welcomeHtml, text: `Welcome ${user.fullname || user.username}. Your ${department.name} department administrator account is active. Visit ${portalUrl}, sign in with your username/email and the password you just created, review your department tools, and keep your login details private.` }); }
    catch (mailError) { welcomeEmailSent = false; console.error("Department admin welcome email failed:", mailError.message); }
    res.json({ success: true, message: welcomeEmailSent ? "Your account is verified and active. A welcome email with your department portal details has been sent." : "Your account is active, but we could not deliver the welcome email. Please contact your central administrator for the portal address." });
  } catch (e) { res.status(500).json({ message: "Unable to activate account. Please try again." }); }
});

// Search existing accounts so an administrator can nominate a current ExamCompass user.
app.get("/api/department-admin/user-search", authenticate, authorizeRole("admin", "superadmin"), async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    if (q.length < 2) return res.json([]);
    const safeQ = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const clauses = [ { username: { $regex: safeQ, $options: "i" } }, { email: { $regex: safeQ, $options: "i" } } ];
    if (/^[a-f0-9]{24}$/i.test(q)) clauses.push({ _id: q });
    const users = await User.find({ $or: clauses, role: { $nin: ["admin", "superadmin", "department_admin"] } }).select("_id fullname username email role userType institution department active status").limit(15).lean();
    res.json(users);
  } catch (e) { res.status(500).json({ message: "Unable to search user accounts." }); }
});

// Send a verification invitation to an existing account; do not change its role until verified.
app.post("/api/departments/:id/admin-invitations", authenticate, authorizeRole("admin", "superadmin"), async (req, res) => {
  try {
    const department = await Department.findById(req.params.id).populate("institution", "name").populate("faculty", "name");
    if (!department) return res.status(404).json({ message: "Department not found." });
    if ((department.staff || []).some(s => s.role === "department_admin")) return res.status(409).json({ message: "This department already has a department administrator. Remove or replace the current assignment first." });
    if (department.pendingAdminInvitation?.user && department.pendingAdminInvitation?.expiresAt > new Date()) return res.status(409).json({ message: "A department administrator verification is already pending. Wait for that user to respond or ask support to clear the pending invitation." });
    const user = await User.findById(String(req.body.userId || ""));
    if (!user) return res.status(404).json({ message: "The selected user account could not be found." });
    if (["admin", "superadmin", "department_admin"].includes(user.role)) return res.status(409).json({ message: "This account already has an administrative role and cannot be assigned through this workflow." });
    if (user.department && String(user.department) !== String(department._id)) return res.status(409).json({ message: "This user is already linked to another department." });
    if (!user.email) return res.status(400).json({ message: "This user does not have an email address. Add a verified email to the account first." });
    const token = crypto.randomBytes(32).toString("hex");
    department.pendingAdminInvitation = { user: user._id, tokenHash: crypto.createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000), requestedAt: new Date() };
    await department.save();
    const setupUrl = `https://${department.slug}.examguard.com.ng/department-admin-setup?token=${encodeURIComponent(token)}&mode=existing`;
    const esc = v => String(v || "").replace(/[&<>\"']/g, ch => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", "\"":"&quot;", "'":"&#39;" }[ch]));
    const logo = "https://oau.examguard.com.ng/logo.png";
    const html = `<div style="background:#f2f5f9;padding:32px 12px;font-family:Arial,sans-serif;color:#1b2d42"><div style="max-width:620px;margin:auto;background:#fff;border:1px solid #e4eaf1;border-radius:16px;overflow:hidden"><div style="background:#102b4e;padding:25px;text-align:center"><img src="${logo}" alt="ExamCompass" style="max-width:150px;max-height:54px"><div style="color:#dce8f5;font-size:11px;letter-spacing:2px;margin-top:10px">DEPARTMENT ADMINISTRATOR VERIFICATION</div></div><div style="padding:32px"><h2 style="color:#102b4e">You have been nominated</h2><p>Hello ${esc(user.fullname || user.username)},</p><p>The central ExamCompass administrator has nominated your existing account to administer <strong>${esc(department.name)}</strong> at <strong>${esc(department.institution?.name)}</strong>.</p><p>Your current account will not be changed until you verify this request. If you accept, your account will receive department administrator access while keeping your existing username, email and password.</p><p style="text-align:center;margin:28px 0"><a href="${setupUrl}" style="display:inline-block;background:#245b91;color:white;padding:14px 24px;border-radius:8px;text-decoration:none;font-weight:bold">Verify and accept assignment</a></p><p style="font-size:12px;color:#66788a">This secure link expires in 48 hours and can only be used once. If you were not expecting this request, you can ignore this email.</p><p>Regards,<br><strong>ExamCompass Team</strong></p></div><div style="padding:18px;background:#f7f9fc;text-align:center;color:#718096;font-size:11px">ExamCompass Africa</div></div></div>`;
    try { await sendEmail({ to: user.email, subject: `Please verify your ${department.name} administrator assignment`, html, text: `Hello ${user.fullname || user.username}. You have been nominated as administrator for ${department.name}, ${department.institution?.name}. Your existing account details and password will remain unchanged. Verify and accept within 48 hours: ${setupUrl}. Ignore this email if unexpected.` }); }
    catch (mailError) { department.pendingAdminInvitation = undefined; await department.save(); return res.status(503).json({ message: "The verification email could not be sent. No role changes were made. Please try again later." }); }
    res.status(202).json({ success: true, message: `Verification email sent to ${user.email}. Their existing account will only be linked after they confirm.` });
  } catch (e) { res.status(400).json({ message: e.message || "Unable to send administrator verification." }); }
});

app.post("/api/department-admin/confirm-assignment", async (req, res) => {
  try {
    const token = String(req.body.token || "");
    const slug = String(req.body.departmentSlug || "").toLowerCase();
    if (!token || !slug) return res.status(400).json({ message: "Invalid verification request." });
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const department = await Department.findOne({ slug, "pendingAdminInvitation.tokenHash": tokenHash, "pendingAdminInvitation.expiresAt": { $gt: new Date() } }).populate("institution", "name").populate("faculty", "name");
    if (!department || !department.pendingAdminInvitation?.user) return res.status(400).json({ message: "This verification link is invalid, expired or already used. Contact your central administrator for a new invitation." });
    const user = await User.findById(department.pendingAdminInvitation.user);
    if (!user) return res.status(404).json({ message: "The nominated user account no longer exists." });
    if (["admin", "superadmin", "department_admin"].includes(user.role) || (user.department && String(user.department) !== String(department._id))) return res.status(409).json({ message: "This account can no longer be assigned. Contact your central administrator." });
    user.role = "department_admin"; user.userType = "staff"; user.institution = department.institution?._id || department.institution; user.faculty = department.faculty?._id || department.faculty; user.department = department._id; user.emailVerified = true;
    await user.save();
    department.staff = (department.staff || []).filter(s => String(s.user) !== String(user._id) && s.role !== "department_admin");
    department.staff.push({ user: user._id, role: "department_admin" });
    department.pendingAdminInvitation = undefined;
    await department.save();
    const portalUrl = `https://${department.slug}.examguard.com.ng`;
    const esc = v => String(v || "").replace(/[&<>\"']/g, ch => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", "\"":"&quot;", "'":"&#39;" }[ch]));
    const logo = "https://oau.examguard.com.ng/logo.png";
    const welcome = `<div style="background:#f2f5f9;padding:32px 12px;font-family:Arial,sans-serif;color:#1b2d42"><div style="max-width:620px;margin:auto;background:#fff;border:1px solid #e4eaf1;border-radius:16px;overflow:hidden"><div style="background:#102b4e;padding:25px;text-align:center"><img src="${logo}" alt="ExamCompass" style="max-width:150px;max-height:54px"><div style="color:#dce8f5;font-size:11px;letter-spacing:2px;margin-top:10px">WELCOME TO YOUR DEPARTMENT PORTAL</div></div><div style="padding:32px"><h2 style="color:#102b4e">Welcome, ${esc(user.fullname || user.username)}!</h2><p>Your verification is complete. Your existing ExamCompass account is now linked as the department administrator for <strong>${esc(department.name)}</strong>.</p><p><b>Your account stays the same:</b> keep using your existing username/email and password. You do not need to create another account or set a new password.</p><div style="background:#f3f7fb;padding:16px;border-radius:10px;line-height:1.8;font-size:13px"><b>Username:</b> ${esc(user.username)}<br><b>Department:</b> ${esc(department.name)}<br><b>Faculty:</b> ${esc(department.faculty?.name)}<br><b>Institution:</b> ${esc(department.institution?.name)}</div><h3 style="color:#102b4e;font-size:15px;margin:24px 0 10px">Getting started</h3><ol style="padding-left:20px;line-height:1.8;font-size:13px"><li>Open your department portal below.</li><li>Sign in with your existing ExamCompass username/email and password.</li><li>Explore the department dashboard and review the department profile and academic content.</li><li>Keep your password private. Contact your central administrator if you need assistance.</li></ol><p style="text-align:center;margin:26px 0"><a href="${portalUrl}" style="display:inline-block;background:#245b91;color:#fff;padding:14px 24px;border-radius:8px;text-decoration:none;font-weight:bold">Open my department portal</a></p><p>We are glad to have you on board.</p><p>Warm regards,<br><strong>ExamCompass Team</strong></p></div><div style="padding:18px;background:#f7f9fc;text-align:center;color:#718096;font-size:11px">ExamCompass Africa</div></div></div>`;
    let welcomeEmailSent = true;
    try { await sendEmail({ to: user.email, subject: `Welcome as ${department.name} Department Administrator`, html: welcome, text: `Welcome ${user.fullname || user.username}. Your existing account is now the administrator for ${department.name}. Keep using your existing username/email and password. Visit ${portalUrl}. Review your dashboard, keep your password private, and contact your central administrator for help.` }); }
    catch (mailError) { welcomeEmailSent = false; console.error("Existing-user department welcome email failed:", mailError.message); }
    res.json({ success: true, message: welcomeEmailSent ? "Verified successfully. Your existing account is now linked to this department. A welcome email has been sent." : "Your existing account is linked successfully, but the welcome email could not be delivered. Contact your central administrator for the portal address." });
  } catch (e) { res.status(500).json({ message: "Unable to complete this verification. Please contact your central administrator." }); }
});

// Get departments, optionally scoped to one institution and/or faculty.
app.get("/api/departments", async (req, res) => {
  try {
    const filter = {};
    if (req.query.institution) filter.institution = req.query.institution;
    if (req.query.faculty) filter.faculty = req.query.faculty;
    const departments = await Department.find(filter).populate("faculty", "name").populate("institution", "name abbreviation slug").populate("staff.user", "fullname username email role active status").sort({ name: 1 });
    res.json(departments);
  } catch (e) { res.status(500).json({ message: "Unable to load departments" }); }
});

// Get department by ID
app.get("/api/departments/:id", async (req, res) => {
  try {
    const dept = await Department.findById(req.params.id).populate("faculty", "name").populate("institution", "name abbreviation slug").populate("staff.user", "fullname username email role active status");
    if (!dept) return res.status(404).json({ message: "Department not found" });
    res.json(dept);
  } catch (e) {
    res.status(400).json({ message: e.message });
  }
});

// Edit department (name, faculty)
app.put("/api/departments/:id", authenticate, authorizeRole("admin", "superadmin"), async (req, res) => {
  try {
    const dept = await Department.findById(req.params.id);
    if (!dept) return res.status(404).json({ message: "Department not found" });
    if (req.body.name !== undefined) dept.name = String(req.body.name).trim();
    const institutionId = req.body.institution || dept.institution;
    const institutionDoc = await Institution.findById(institutionId);
    if (!institutionDoc) return res.status(400).json({ message: "A valid institution is required." });
    const facultyId = req.body.faculty || dept.faculty;
    const facultyDoc = await Faculty.findOne({ _id: facultyId, institution: institutionDoc._id });
    if (!facultyDoc) return res.status(400).json({ message: "The selected faculty does not belong to this institution." });
    const identityChanged = String(dept.institution || "") !== String(institutionDoc._id) || req.body.name !== undefined;
    dept.institution = institutionDoc._id;
    dept.faculty = facultyDoc._id;
    if (identityChanged) dept.slug = await uniqueDepartmentSlug(dept.name, institutionDoc, dept._id);
    await dept.save();
    const adminIds = (dept.staff || []).filter(s => s.role === "department_admin").map(s => s.user);
    if (adminIds.length) await User.updateMany({ _id: { $in: adminIds } }, { $set: { institution: dept.institution, faculty: dept.faculty, department: dept._id } });
    res.json(dept);
  } catch (e) {
    res.status(400).json({ message: e.message });
  }
});

// PATCH department details (backgroundImage, subtitle, courses, etc.)
app.patch("/api/departments/:id", authenticate, authorizeRole("admin", "superadmin"), async (req, res) => {
  try {
    const dept = await Department.findById(req.params.id);
    if (!dept) return res.status(404).json({ message: "Department not found" });
    if (req.body.name !== undefined) dept.name = String(req.body.name).trim();
    const institutionId = req.body.institution || dept.institution;
    const institutionDoc = await Institution.findById(institutionId);
    if (!institutionDoc) return res.status(400).json({ message: "A valid institution is required." });
    const facultyId = req.body.faculty || dept.faculty;
    const facultyDoc = await Faculty.findOne({ _id: facultyId, institution: institutionDoc._id });
    if (!facultyDoc) return res.status(400).json({ message: "The selected faculty does not belong to this institution." });
    const identityChanged = String(dept.institution || "") !== String(institutionDoc._id) || req.body.name !== undefined;
    dept.institution = institutionDoc._id;
    dept.faculty = facultyDoc._id;
    if (identityChanged) dept.slug = await uniqueDepartmentSlug(dept.name, institutionDoc, dept._id);
    if (req.body.backgroundImage !== undefined) dept.backgroundImage = req.body.backgroundImage;
    if (req.body.subtitle !== undefined) dept.subtitle = req.body.subtitle;
    if (req.body.courses !== undefined) dept.courses = req.body.courses;
    await dept.save();
    const adminIds = (dept.staff || []).filter(s => s.role === "department_admin").map(s => s.user);
    if (adminIds.length) await User.updateMany({ _id: { $in: adminIds } }, { $set: { institution: dept.institution, faculty: dept.faculty, department: dept._id } });
    res.json(dept);
  } catch (e) {
    res.status(400).json({ message: e.message });
  }
});

// Delete department
app.delete("/api/departments/:id", authenticate, authorizeRole("admin", "superadmin"), async (req, res) => {
  try {
    const result = await Department.deleteOne({ _id: req.params.id });
    if (result.deletedCount === 0) return res.status(404).json({ message: "Department not found" });
    res.json({ message: "Department deleted" });
  } catch (e) {
    res.status(400).json({ message: e.message });
  }
});

// Add a course to department
app.post("/api/departments/:id/courses", authenticate, authorizeRole("admin", "superadmin"), async (req, res) => {
  try {
    const { course } = req.body;
    const dept = await Department.findById(req.params.id);
    if (!dept) return res.status(404).json({ message: "Department not found" });
    if (!course || typeof course !== 'string') return res.status(400).json({ message: "Course required" });
    if (!dept.courses.includes(course)) dept.courses.push(course);
    await dept.save();
    res.json(dept);
  } catch (e) {
    res.status(400).json({ message: e.message });
  }
});

// Remove a course from department
app.delete("/api/departments/:id/courses", authenticate, authorizeRole("admin", "superadmin"), async (req, res) => {
  try {
    const { course } = req.body;
    const dept = await Department.findById(req.params.id);
    if (!dept) return res.status(404).json({ message: "Department not found" });
    dept.courses = dept.courses.filter(c => c !== course);
    await dept.save();
    res.json(dept);
  } catch (e) {
    res.status(400).json({ message: e.message });
  }
});

// Upload department image to Cloudinary and save to department
app.post("/api/departments/:id/image", uploadToMemory.single("image"), authenticate, authorizeRole("admin", "superadmin"), async (req, res) => {
  const dept = await Department.findById(req.params.id);
  if (!dept) return res.status(404).json({ message: "Department not found" });
  if (!req.file) return res.status(400).json({ message: "No file uploaded" });
  try {
    const stream = cloudinary.v2.uploader.upload_stream(
      { folder: "department-images", resource_type: "image" },
      async (error, result) => {
        if (error) return res.status(500).json({ error: "Cloudinary upload failed" });
        dept.backgroundImage = result.secure_url;
        await dept.save();
        res.json({ url: result.secure_url, dept });
      }
    );
    streamifier.createReadStream(req.file.buffer).pipe(stream);
  } catch (e) {
    res.status(500).json({ error: "Upload failed" });
  }
});

// Server-rendered article metadata for search engines and social crawlers.
// Keep the existing /blog/:slug-:id URL format and frontend template.
const escapeMetaHtml = (value = "") => String(value)
  .replace(/&/g, "&amp;")
  .replace(/"/g, "&quot;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;");

const articlePlainText = (value = "") => String(value)
  .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, " ")
  .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, " ")
  .replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;/gi, " ")
  .replace(/&amp;/gi, "&")
  .replace(/&quot;/gi, '"')
  .replace(/&#39;|&apos;/gi, "'")
  .replace(/\s+/g, " ")
  .trim();

const setMetaTag = (html, attribute, key, content) => {
  const safeContent = escapeMetaHtml(content);
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    `<meta\\s+${attribute}=["']${escapedKey}["'][^>]*>`,
    "i"
  );
  const tag = `<meta ${attribute}="${key}" content="${safeContent}">`;

  if (pattern.test(html)) return html.replace(pattern, tag);

  // Add missing metadata inside <head>, rather than silently omitting it.
  return html.replace(/<\/head>/i, `    ${tag}\n</head>`);
};

const setLinkTag = (html, rel, href) => {
  const safeHref = escapeMetaHtml(href);
  const pattern = new RegExp(`<link\\s+rel=["']${rel}["'][^>]*>`, "i");
  const tag = `<link rel="${rel}" href="${safeHref}">`;
  if (pattern.test(html)) return html.replace(pattern, tag);
  return html.replace(/<\/head>/i, `    ${tag}\n</head>`);
};

app.get('/blog/:slug-:id', async (req, res) => {
  try {
    const { id, slug } = req.params;

    // Use the existing public article API; no changes to article lookup or URLs.
    const apiBase = (process.env.EXAMGUARD_API_BASE_URL || "https://examguard-jmvj.onrender.com").replace(/\/+$/, "");
    const postRes = await fetch(`${apiBase}/api/public/posts/${encodeURIComponent(id)}`);

    if (!postRes.ok) {
      return res.status(postRes.status === 404 ? 404 : 502).send("Article not found");
    }

    const post = await postRes.json();
    const templatePath = path.join(process.cwd(), 'views', 'blog-details.html');

    if (!fs.existsSync(templatePath)) {
      console.error("Article template not found:", templatePath);
      return res.status(500).send("Article page template is unavailable");
    }

    let html = fs.readFileSync(templatePath, 'utf8');

    const siteUrl = (process.env.PUBLIC_SITE_URL || "https://oau.examguard.com.ng").replace(/\/+$/, "");
    const canonicalUrl = `${siteUrl}/blog/${slug}-${id}`;
    const title = articlePlainText(post.title || "Article");
    const description = articlePlainText(post.summary || post.excerpt || post.content || "")
      .slice(0, 300) || "Read this article on OAU ExamGuard.";
    const author = articlePlainText(
      post.authorName ||
      post.author?.fullname ||
      post.author?.username ||
      "OAU ExamGuard"
    );
    const publishedDate = post.date || post.createdAt || new Date().toISOString();

    let image = (Array.isArray(post.images) && post.images.find(Boolean)) || post.imageUrl || "";
    if (image && !/^https?:\/\//i.test(image)) {
      image = `${siteUrl}/${String(image).replace(/^\/+/, "")}`;
    }
    if (!image) image = `${siteUrl}/default.jpg`;

    const fullTitle = `${title} | OAU ExamGuard`;
    const safeJsonLd = JSON.stringify({
      "@context": "https://schema.org",
      "@type": "Article",
      "mainEntityOfPage": { "@type": "WebPage", "@id": canonicalUrl },
      "headline": title,
      "description": description,
      "image": [image],
      "datePublished": publishedDate,
      "dateModified": post.updatedAt || publishedDate,
      "author": { "@type": "Person", "name": author },
      "publisher": {
        "@type": "Organization",
        "name": "OAU ExamGuard",
        "url": siteUrl
      }
    }).replace(/</g, "\\u003c");

    // Dynamic standard SEO metadata.
    html = html.replace(/<title\b[^>]*>[\s\S]*?<\/title>/i, `<title>${escapeMetaHtml(fullTitle)}</title>`);
    html = setMetaTag(html, "name", "title", fullTitle);
    html = setMetaTag(html, "name", "description", description);
    html = setMetaTag(html, "name", "author", author);
    html = setLinkTag(html, "canonical", canonicalUrl);

    // Open Graph metadata used by WhatsApp, Facebook, LinkedIn and others.
    html = setMetaTag(html, "property", "og:type", "article");
    html = setMetaTag(html, "property", "og:site_name", "OAU ExamGuard");
    html = setMetaTag(html, "property", "og:url", canonicalUrl);
    html = setMetaTag(html, "property", "og:title", title);
    html = setMetaTag(html, "property", "og:description", description);
    html = setMetaTag(html, "property", "og:image", image);
    html = setMetaTag(html, "property", "og:image:secure_url", image);
    html = setMetaTag(html, "property", "og:image:alt", title);
    html = setMetaTag(html, "property", "article:published_time", publishedDate);
    html = setMetaTag(html, "property", "article:author", author);

    // Twitter / X large image card.
    html = setMetaTag(html, "name", "twitter:card", "summary_large_image");
    html = setMetaTag(html, "name", "twitter:url", canonicalUrl);
    html = setMetaTag(html, "name", "twitter:title", title);
    html = setMetaTag(html, "name", "twitter:description", description);
    html = setMetaTag(html, "name", "twitter:image", image);
    html = setMetaTag(html, "name", "twitter:image:alt", title);

    // Replace the existing JSON-LD placeholder, or insert the schema if absent.
    const schemaScript = `<script id="schema-article" type="application/ld+json">${safeJsonLd}</script>`;
    if (/<script\b[^>]*id=["']schema-article["'][^>]*>[\s\S]*?<\/script>/i.test(html)) {
      html = html.replace(
        /<script\b[^>]*id=["']schema-article["'][^>]*>[\s\S]*?<\/script>/i,
        schemaScript
      );
    } else {
      html = html.replace(/<\/head>/i, `    ${schemaScript}\n</head>`);
    }

    // Expose the article title in the page's existing title placeholder when present.
    html = html.replace(/\{\{postTitle\}\}/g, escapeMetaHtml(title));

    res.set("Cache-Control", "public, max-age=300, s-maxage=300");
    res.set("X-Robots-Tag", "index, follow");
    return res.type("html").send(html);
  } catch (error) {
    console.error("Failed to render article social metadata:", error);
    return res.status(500).send("Could not load this article");
  }
});

app.post("/api/auth/change-password", authenticate, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword)
      return res.status(400).json({ message: "Current and new password required." });

    const user = await User.findById(req.user.id);
    if (!user)
      return res.status(404).json({ message: "User not found." });

    const isMatch = await bcrypt.compare(currentPassword, user.password);
    if (!isMatch)
      return res.status(401).json({ message: "Current password is incorrect." });

    const hashed = await bcrypt.hash(newPassword, 12);
    user.password = hashed;
    await user.save();

    res.json({ message: "Password updated successfully." });
  } catch (e) {
    console.error("Change password error:", e);
    res.status(500).json({ message: "Server error" });
  }
});
// ============ DYNAMIC OG META TAGS FOR MOCK EXAMS ============
app.get('/tutor/mock', async (req, res) => {
    try {
        const { accessCode, courseCode } = req.query;
        
        // Read your HTML template
        let html = fs.readFileSync('./tutor/mock.html', 'utf8');
        
        // Default meta tags (fallback)
        let title = "OAU ExamGuard | Exam Access";
        let description = "Join OAU students for mock tests, past questions, blogging, and a safe student marketplace. Your exam, our priority.";
        let imageUrl = "https://res.cloudinary.com/da7o22rnq/image/upload/v1766033098/editor-uploads/hqkaws7fzstlyyuamlxf.png";
        let canonicalUrl = `https://oau.examguard.com.ng/tutor/mock`;

        // If exam parameters exist, fetch and customize
        if (accessCode && courseCode) {
            try {
                // Import ExamSet model
                const ExamSet = mongoose.model('ExamSet');
                const examInfo = await ExamSet.findOne({ accessCode });
                
                if (examInfo) {
                    const totalQuestions = examInfo.totalQuestions || examInfo.questions?.length || 0;
                    const duration = examInfo.duration ? Math.round(examInfo.duration / 60) : 'Not specified';
                    const examType = examInfo.examType || 'Mock Test';
                    
                    title = `${courseCode} Mock Exam | OAU ExamGuard`;
                    description = `Access the ${courseCode} mock exam with ${totalQuestions} questions. Duration: ${duration} mins. Only 8 credits required. ${examType} format. Join OAU students now!`;
                    
                    // Generate Cloudinary dynamic image with text overlays
                    imageUrl = generateCloudinaryOGImage(courseCode, totalQuestions, examType);
                    canonicalUrl = `https://oau.examguard.com.ng/tutor/mock?accessCode=${encodeURIComponent(accessCode)}&courseCode=${encodeURIComponent(courseCode)}`;
                }
            } catch (err) {
                console.error('Error fetching exam info for OG tags:', err);
                // Use defaults if fetch fails
            }
        }

        // Replace meta tags in HTML
        html = html.replace(
            /<title id="page-title">.*?<\/title>/,
            `<title id="page-title">${escapeHtml(title)}</title>`
        );
        
        html = html.replace(
            /id="page-description" content="[^"]*"/,
            `id="page-description" content="${escapeHtml(description)}"`
        );
        
        html = html.replace(
            /id="og-title" \/>/,
            `id="og-title" />`
        ).replace(
            /property="og:title" content="[^"]*"/,
            `property="og:title" content="${escapeHtml(title)}"`
        );
        
        html = html.replace(
            /property="og:description" content="[^"]*"/,
            `property="og:description" content="${escapeHtml(description)}"`
        );
        
        html = html.replace(
            /id="og-image"[^>]*\/>/,
            `id="og-image" content="${imageUrl}" />`
        );
        
        html = html.replace(
            /property="og:url" content="[^"]*"/,
            `property="og:url" content="${canonicalUrl}"`
        );
        
        html = html.replace(
            /id="canonical-url"[^>]*\/>/,
            `id="canonical-url" href="${canonicalUrl}" />`
        );
        
        // Update Twitter tags
        html = html.replace(
            /id="twitter-title" content="[^"]*"/,
            `id="twitter-title" content="${escapeHtml(title)}"`
        );
        
        html = html.replace(
            /id="twitter-description" content="[^"]*"/,
            `id="twitter-description" content="${escapeHtml(description)}"`
        );
        
        html = html.replace(
            /id="twitter-image" content="[^"]*"/,
            `id="twitter-image" content="${imageUrl}"`
        );

        res.type('text/html').send(html);
    } catch (error) {
        console.error('Error serving mock.html:', error);
        res.status(500).send('Error loading page');
    }
});

// ============ HELPER FUNCTION: Generate Cloudinary OG Image ============
function generateCloudinaryOGImage(courseCode, questionCount, examType) {
    try {
        const CLOUDINARY_CLOUD = process.env.CLOUDINARY_CLOUD_NAME || "da7o22rnq";
        const CLOUDINARY_BASE = `https://res.cloudinary.com/${CLOUDINARY_CLOUD}/image/upload`;
        
        // Encode text for Cloudinary
        const courseText = encodeURIComponent(courseCode);
        const questionText = encodeURIComponent(`${questionCount} Questions`);
        const typeText = encodeURIComponent(examType.toUpperCase());

        // Create text layer overlays
        const overlays = [
            `l_text:Arial_80_bold:${courseText},c_fit,w_900,h_300,co_rgb:1e40af,g_north,y_80`,
            `l_text:Arial_40:${questionText},c_fit,w_900,h_100,co_rgb:666666,g_center,y_20`,
            `l_text:Arial_30_bold:${typeText},c_fit,w_900,h_100,co_rgb:ffd500,g_south,y_60`
        ].join('/');

        // Build complete URL
        const imageUrl = `${CLOUDINARY_BASE}/c_scale,w_1200,h_630,b_auto/` +
                        `${overlays}/` +
                        `v1766033098/editor-uploads/hqkaws7fzstlyyuamlxf.png`;

        return imageUrl;
    } catch (error) {
        console.error('Error generating OG image:', error);
        return 'https://res.cloudinary.com/da7o22rnq/image/upload/v1766033098/editor-uploads/hqkaws7fzstlyyuamlxf.png';
    }
}

// ============ HELPER FUNCTION: Escape HTML for safety ============
function escapeHtml(text) {
    if (!text) return '';
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}
// Replace this block that uses router.patch(...)
app.patch('/api/auth/me', authenticate, async (req, res) => {
  const updates = req.body;
  const user = await User.findById(req.user.id);
  if (!user) return res.status(404).json({ error: "User not found" });

  // Only allow these keys to be updated
  const allowed = [
    "fullname", "institution", "country", "location", "phone",
    "level", "department", "faculty", "role", "religion",
    "address", "zip", "bio"
  ];

  allowed.forEach(key => {
    if (updates[key] !== undefined) user[key] = updates[key];
  });

  // Handle nested social object
  if (typeof updates.social === "object" && updates.social !== null) {
    user.social = user.social || {};
    for (const [k, v] of Object.entries(updates.social)) {
      user.social[k] = v;
    }
  }
  await user.save();
  res.json(user);
});
router.post('/aut/verify-face', async (req, res) => {
  try {
    const { userId, faceDescriptor } = req.body;

    if (!userId || !faceDescriptor) {
      return res.status(400).json({ message: 'Missing required fields' });
    }

    const user = await User.findById(userId);

    if (!user || !user.faceDescriptor || user.faceDescriptor.length === 0) {
      return res.status(400).json({ message: 'User face not registered' });
    }

    const storedDescriptor = new Float32Array(user.faceDescriptor);
    const currentDescriptor = new Float32Array(faceDescriptor);

    const distance = euclideanDistance(storedDescriptor, currentDescriptor);
    const isMatch = distance < 0.5;

    if (isMatch) {
      user.faceVerificationAttempts = 0;
      await user.save();
      
      res.json({
        match: true,
        distance,
        message: 'Face verified successfully'
      });
    } else {
      user.faceVerificationAttempts += 1;
      await user.save();

      if (user.faceVerificationAttempts > 5) {
        return res.status(400).json({
          match: false,
          message: 'Too many failed attempts. Please try again later.'
        });
      }

      res.json({
        match: false,
        distance,
        attempts: user.faceVerificationAttempts,
        message: 'Face did not match'
      });
    }
  } catch (err) {
    console.error('Face verification error:', err);
    res.status(500).json({ message: 'Verification failed', error: err.message });
  }
});

function euclideanDistance(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    sum += Math.pow(a[i] - b[i], 2);
  }
  return Math.sqrt(sum);
}
app.patch('/users/:id', authenticate, async (req, res) => {
  if (req.user.id !== req.params.id) return res.status(403).json({ error: "Forbidden" });
  const user = await User.findById(req.params.id);
  if (!user) return res.status(404).json({ error: "User not found" });
  Object.assign(user, req.body);
  await user.save();
  res.json(user);
});
app.use("/api/messages", messagesRoutes);

// DEBUG: List schedules for the logged-in user's faculty/department
app.get("/api/debug/schedules", authenticate, async (req, res) => {
  try {
    // Get the logged-in user's faculty and department
    const user = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ message: "User not found" });

    // Find schedules for that faculty/department and populate examSet
    const schedules = await mongoose.model("Schedule").find({
      faculty: user.faculty,
      department: user.department
    }).populate({
      path: "examSet",
      select: "title status questions faculty department"
    });

    res.json({ faculty: user.faculty, department: user.department, schedules });
  } catch (e) {
    res.status(500).json({ message: "Debug schedules error", error: e.message });
  }
});


app.get('/api/proxy', async (req, res) => {
  const targetUrl = req.query.url;
  if (!targetUrl) return res.status(400).json({ error: 'Missing url query param' });
  try {
    const response = await fetch(targetUrl);
    const data = await response.text();
    res.status(response.status).send(data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

   
 app.post("/api/auth/register", uploadProfilePic.single("profilePic"), async (req, res) => {
  try {
    // DEVICE CHECK START
    const deviceId = req.cookies.device_id;
    if (!deviceId) {
      return res.status(400).json({ message: "Device ID missing. Please enable cookies." });
    }
    const regExists = await DeviceRegistration.findOne({ deviceId });
    if (regExists) {
      return res.status(403).json({ message: "This device has already been used to register an account. Multiple registrations per device are not permitted." });
    }

    const {
      username,
      password,
      role,
      level,
      phone,
      email,
      faculty,
      department,
      fullname,
      ref,
      institution, // new: expected from frontend (e.g., "OAU" or ObjectId)
      userType // new: account type (student | post_utme | alumni | staff | guest)
    } = req.body;

    // Basic validation
    if (!username || !password) {
      return res.status(400).json({ message: "All fields required" });
    }
    if (username.length < 3) {
      return res.status(400).json({ message: "Username must be at least 3 characters" });
    }

    const normalizedEmail = String(email || "").trim().toLowerCase();
    if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return res.status(400).json({ message: "A valid email address is required. You must verify your email before you can log in." });
    }

    // Validate userType and set default
    const ALLOWED_USER_TYPES = ["student", "post_utme", "alumni", "staff", "guest"];
    const finalUserType = (typeof userType === "string" && ALLOWED_USER_TYPES.includes(userType)) ? userType : "student";

    // Check username/email uniqueness
    const exists = await User.findOne({ username });
    if (exists) return res.status(409).json({ message: "Username already exists" });
    if (normalizedEmail) {
      const emailExists = await User.findOne({ email: normalizedEmail });
      if (emailExists) return res.status(409).json({ message: "Email already in use" });
    }

    // Hash password
    const hashed = await bcrypt.hash(password, 12);

    // Profile picture handling
    let profilePicUrl = "";
    if (req.file) {
      profilePicUrl = `/uploads/profilepics/${req.file.filename}`;
    }
    if (!req.file && req.body.profilePic && req.body.profilePic.startsWith("data:image")) {
      const matches = req.body.profilePic.match(/^data:image\/([a-zA-Z]+);base64,(.+)$/);
      if (matches) {
        const ext = matches[1];
        const data = matches[2];
        const buffer = Buffer.from(data, 'base64');
        const filename = `profile_${Date.now()}.${ext}`;
        const filePath = path.join(profilePicsDir, filename);
        fs.writeFileSync(filePath, buffer);
        profilePicUrl = `/uploads/profilepics/${filename}`;
      }
    }

    // Resolve institution first, then require faculty and department records
    // to belong to that exact institution. Student registration must not
    // silently create globally shared academic records.
    function looksLikeObjectId(v) { return typeof v === 'string' && /^[0-9a-fA-F]{24}$/.test(v); }
    let institutionDoc = null;
    if (institution && institution !== "") {
      if (looksLikeObjectId(institution)) {
        institutionDoc = await Institution.findById(institution);
        if (!institutionDoc) return res.status(400).json({ message: "Institution not found." });
      } else {
        const instName = String(institution).trim();
        institutionDoc = await Institution.findOne({ name: { $regex: `^${instName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, $options: "i" } }).collation({ locale: "en", strength: 2 }).exec();
        if (!institutionDoc) institutionDoc = await Institution.findOrCreateByName(instName);
      }
    }
    if ((faculty || department) && !institutionDoc) return res.status(400).json({ message: "Select your institution before selecting a faculty or department." });

    let facultyId = null;
    let departmentId = null;
    if (faculty) {
      const facultyDoc = looksLikeObjectId(faculty)
        ? await Faculty.findOne({ _id: faculty, institution: institutionDoc._id })
        : await Faculty.findOne({ name: String(faculty).trim(), institution: institutionDoc._id }).collation({ locale: "en", strength: 2 });
      if (!facultyDoc) return res.status(400).json({ message: "Faculty not found for the selected institution." });
      facultyId = facultyDoc._id;
    }
    if (department) {
      const departmentDoc = looksLikeObjectId(department)
        ? await Department.findOne({ _id: department, institution: institutionDoc._id, ...(facultyId ? { faculty: facultyId } : {}) })
        : await Department.findOne({ name: String(department).trim(), institution: institutionDoc._id, ...(facultyId ? { faculty: facultyId } : {}) }).collation({ locale: "en", strength: 2 });
      if (!departmentDoc) return res.status(400).json({ message: "Department not found for the selected institution and faculty." });
      departmentId = departmentDoc._id;
    }

    // --- EMAIL VERIFICATION LOGIC ---
    const verificationToken = crypto.randomBytes(32).toString('hex');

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
      // store referredBy as blank for now; referral resolution will populate actual ObjectId below
      referredBy: undefined,
      emailVerified: false,
      emailVerificationToken: verificationToken,
      userType: finalUserType,
      institution: institutionDoc ? institutionDoc._id : undefined
    };

    const user = new User(userPayload);
    await user.save();
    await DeviceRegistration.create({ deviceId, userId: user._id });

    // --- Safe referral resolution and credit (after user.save()) ---
    if (ref && typeof ref === "string" && ref.trim().length > 0) {
      try {
        const rawRef = ref.trim();
        const looksLikeObjectId = v => typeof v === 'string' && /^[0-9a-fA-F]{24}$/.test(v);

        // Resolve the referrer user (try ID first, fallback to referralCode)
        let referrer = null;
        if (looksLikeObjectId(rawRef)) {
          referrer = await User.findById(rawRef).exec();
        }
        if (!referrer) {
          // referralCode in DB is uppercase; normalize
          referrer = await User.findOne({ referralCode: rawRef.toUpperCase() }).exec();
        }

        if (referrer && String(referrer._id) !== String(user._id)) {
          // Atomically update the referrer if they don't already have this user in referrals
          const updated = await User.findOneAndUpdate(
            { _id: referrer._id, referrals: { $ne: user._id } },
            {
              $inc: { creditPoints: 10, totalReferrals: 1 },
              $addToSet: { referrals: user._id },
              $push: {
                'rewardHistory.referrals': {
                  referredUser: user._id,
                  points: 10,
                  date: new Date()
                }
              }
            },
            { new: true }
          ).exec();

          if (updated) {
            console.log(`Credited 10 points to referrer ${referrer._id}. New points: ${updated.creditPoints}`);
          } else {
            console.warn(`Referrer ${referrer._id} not updated (maybe already credited).`);
          }

          // Persist referredBy as the referrer's ObjectId (never the raw code)
          if (!user.referredBy) {
            user.referredBy = referrer._id;
            try { await user.save(); } catch (err) { console.warn("Failed to persist user.referredBy:", err); }
          }
        } else {
          if (!referrer) console.warn("Referral provided but no user found for:", rawRef);
          else console.warn("Ignored self-referral attempt for user:", user._id);
        }
      } catch (err) {
        console.error("Failed to credit referrer:", err);
        // do not block registration flow
      }
    }

    // Send verification email through Resend if email provided
    let verificationEmailSent = false;
    if (normalizedEmail) {
      const frontendOrigin = String(process.env.FRONTEND_ORIGIN || process.env.FROTEND_ORIGIN || "https://oau.examguard.com.ng").replace(/\/$/, "");
      const verifyUrl = `${frontendOrigin}/verify-email?token=${encodeURIComponent(verificationToken)}&id=${user._id}`;
      try {
        await sendEmail({
          From: "richardochuko@examguard.com.ng",
          To: user.email,
          Subject: "Verify your Email - Welcome to OAU ExamGuard",
          HtmlBody: `
            <!DOCTYPE html>
            <html lang="en">
            <head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
            <body>
              <p>Hi ${user.fullname || user.username},</p>
              <p>Please verify your email by clicking the link below:</p>
              <p><a href="${verifyUrl}">Verify Email</a></p>
            </body>
            </html>
          `
        });
        verificationEmailSent = true;
        console.log("[Resend] Verification email accepted for " + user.email);
      } catch (err) {
        console.error("Error sending verification email via Resend:", err);
      }
    }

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
      message: "Almost done! Your account is pending email verification. Open the verification link sent to your email before logging in.",
      profilePic: profilePicUrl
    });
  } catch (e) {
    console.error("Register error:", e);
    res.status(500).json({ message: "Server error" });
  }
});
// ===== GOOGLE SIGN-IN / REGISTRATION =====
// Configure GOOGLE_CLIENT_ID in the backend environment. The browser receives
// only this public OAuth client ID; Google ID tokens are verified server-side.
app.get('/api/auth/google/config', (req, res) => {
  if (!process.env.GOOGLE_CLIENT_ID) {
    return res.status(503).json({ success: false, message: 'Google sign-in is not configured yet.' });
  }
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, clientId: process.env.GOOGLE_CLIENT_ID });
});

app.post('/api/auth/google', async (req, res) => {
  try {
    const { credential, mode = 'login' } = req.body || {};
    if (!process.env.GOOGLE_CLIENT_ID) {
      return res.status(503).json({ success: false, message: 'Google sign-in is not configured on the server.' });
    }
    if (!credential || typeof credential !== 'string' || credential.length > 10000) {
      return res.status(400).json({ success: false, message: 'A valid Google credential is required.' });
    }
    if (!['login', 'register'].includes(mode)) {
      return res.status(400).json({ success: false, message: 'Invalid Google authentication mode.' });
    }

    // Google validates the token signature and expiry at tokeninfo. We still
    // enforce our own audience, issuer and verified-email checks below.
    const googleResponse = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`);
    const googleProfile = await googleResponse.json();
    if (!googleResponse.ok || googleProfile.aud !== process.env.GOOGLE_CLIENT_ID ||
        !['accounts.google.com', 'https://accounts.google.com'].includes(googleProfile.iss) ||
        String(googleProfile.email_verified).toLowerCase() !== 'true' ||
        !googleProfile.email || !googleProfile.sub || Number(googleProfile.exp) * 1000 <= Date.now()) {
      return res.status(401).json({ success: false, message: 'Google could not verify this account. Please try again.' });
    }

    const email = String(googleProfile.email).trim().toLowerCase();
    let user = await User.findOne({ email });
    let isNewUser = false;

    // If the email is new, continue into the registration branch below.
    // A first request (without academic details) returns GOOGLE_PROFILE_REQUIRED;
    // the frontend then collects the details and retries with the same credential.
    if (!user) {
      const deviceId = req.cookies?.device_id;
      if (!deviceId) {
        return res.status(400).json({ success: false, message: 'Your device could not be identified. Enable cookies and reload the page.' });
      }
      const priorDeviceRegistration = await DeviceRegistration.findOne({ deviceId });
      if (priorDeviceRegistration) {
        return res.status(403).json({ success: false, message: 'This device has already been used to register an account. Please sign in with your existing account.' });
      }

      // Google registration keeps the same required academic profile details
      // as the regular registration form; the Google account supplies name/email.
      const { faculty, department, level, phone, institution, userType, ref } = req.body || {};
      if (!faculty || !department || !level || !phone) {
        return res.status(400).json({ success: false, code: 'GOOGLE_PROFILE_REQUIRED', message: 'Complete your Faculty, Department, Level and Phone Number to finish Google registration.' });
      }

      let institutionDoc = null;
      if (institution) {
        if (/^[0-9a-fA-F]{24}$/.test(String(institution))) institutionDoc = await Institution.findById(institution);
        else institutionDoc = await Institution.findOne({ name: String(institution).trim() }).collation({ locale: 'en', strength: 2 }).exec();
      }
      const facultyDoc = await Faculty.findById(faculty);
      if (!facultyDoc) return res.status(400).json({ success: false, message: 'Please select a valid faculty.' });
      if (!institutionDoc && facultyDoc.institution) institutionDoc = await Institution.findById(facultyDoc.institution);
      if (!institutionDoc || String(facultyDoc.institution || '') !== String(institutionDoc._id)) return res.status(400).json({ success: false, message: 'The selected faculty does not belong to the selected institution.' });
      const departmentDoc = await Department.findOne({ _id: department, faculty: facultyDoc._id, institution: institutionDoc._id });
      if (!departmentDoc) return res.status(400).json({ success: false, message: 'The selected department does not belong to the selected faculty and institution.' });

      const allowedUserTypes = ['student', 'post_utme', 'alumni', 'staff', 'guest'];
      const finalUserType = allowedUserTypes.includes(userType) ? userType : 'student';
      const baseUsername = (email.split('@')[0].toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 18) || 'googleuser');
      let username = baseUsername;
      for (let attempt = 0; attempt < 10; attempt++) {
        const exists = await User.findOne({ username });
        if (!exists) break;
        username = `${baseUsername}${crypto.randomBytes(3).toString('hex')}`;
      }
      if (await User.findOne({ username })) {
        return res.status(409).json({ success: false, message: 'Could not generate a unique username. Please contact support.' });
      }

      const randomPassword = crypto.randomBytes(48).toString('hex');
      const hashedPassword = await bcrypt.hash(randomPassword, 12);
      user = new User({
        username,
        password: hashedPassword,
        role: 'student',
        userType: finalUserType,
        fullname: String(req.body.fullname || googleProfile.name || email.split('@')[0]).trim().slice(0, 120),
        email,
        emailVerified: true,
        emailVerificationToken: '',
        profilePic: googleProfile.picture || '',
        faculty: facultyDoc._id,
        department: departmentDoc._id,
        level: String(level).trim(),
        phone: String(phone).trim(),
        institution: institutionDoc?._id
      });
      await user.save();
      await DeviceRegistration.create({ deviceId, userId: user._id });
      isNewUser = true;

      // Preserve the existing referral reward behaviour for Google registrations.
      if (typeof ref === 'string' && ref.trim()) {
        try {
          const rawRef = ref.trim();
          let referrer = /^[0-9a-fA-F]{24}$/.test(rawRef) ? await User.findById(rawRef) : null;
          if (!referrer) referrer = await User.findOne({ referralCode: rawRef.toUpperCase() });
          if (referrer && String(referrer._id) !== String(user._id)) {
            const updatedReferrer = await User.findOneAndUpdate(
              { _id: referrer._id, referrals: { $ne: user._id } },
              { $inc: { creditPoints: 10, totalReferrals: 1 }, $addToSet: { referrals: user._id },
                $push: { 'rewardHistory.referrals': { referredUser: user._id, points: 10, date: new Date() } } },
              { new: true }
            );
            if (updatedReferrer) {
              user.referredBy = referrer._id;
              await user.save();
            }
          }
        } catch (refError) {
          console.error('[GoogleAuth] Referral processing failed:', refError);
        }
      }
    }

    if (user.active === false) {
      return res.status(403).json({ success: false, message: 'This account is not yet activated. Please contact an administrator.' });
    }

    // A verified Google email is sufficient to verify an existing matching account.
    if (!user.emailVerified) {
      user.emailVerified = true;
      user.emailVerificationToken = '';
      await user.save();
    }

    const token = jwt.sign(
      { username: user.username, id: user._id, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: '7d' }
    );
    const safeUser = await User.findById(user._id)
      .select('-password -emailVerificationToken -resetPasswordCode -resetPasswordCodeExpires')
      .lean();

    return res.json({ success: true, token, user: safeUser, isNewUser, message: isNewUser ? 'Google account registered successfully.' : 'Google sign-in successful.' });
  } catch (error) {
    console.error('[GoogleAuth] Authentication error:', error);
    if (error?.code === 11000) {
      return res.status(409).json({ success: false, message: 'An account with this Google email or username already exists. Please try signing in.' });
    }
    return res.status(500).json({ success: false, message: 'Unable to complete Google sign-in. Please try again.' });
  }
});

// --- AI Question Generator/Converter Endpoint using Gemini API ---
app.post('/api/ai-questions', async (req, res) => {
  const { type, topic, number, faculty, department, text } = req.body;
  if (!GEMINI_API_KEY) return res.status(500).json({ error: "Missing Gemini API key" });

  let SYSTEM_PROMPT = "";
  if (type === "generate") {
    if (!topic || !number || !faculty || !department) {
      return res.status(400).json({ error: "Missing required fields for question generation" });
    }
    SYSTEM_PROMPT = `
You are an expert assessment designer for university-level exams.
Generate exactly ${number} multiple-choice questions for the topic "${topic}" under the faculty "${faculty}" and department "${department}".
The questions must not be too simple or too hard and must not use too complicated terms because it is for 100level OAU students, use html tags for highlighting where and when necessary, but should be tricky and nuanced.
For each question, provide 4 options with almost equal lengths and nuances but shouldn't be too long—don't make the correct answer obvious or easy to guess.
Format the output as a JSON object only, with this structure:

{
  "title": "${topic}",
  "status": "ACTIVE",
  "faculty": "${faculty}",
  "department": "${department}",
  "questions": [
    {
      "id": 1,
      "question": "Your question text here",
      "options": [
        {"text": "Option A"},
        {"text": "Option B"},
        {"text": "Option C"},
        {"text": "Option D"}
      ],
      "answer": "One of the above options",
      "explanation": "Short explanation for the correct answer. Use good HTML tags for breaking words into new lines where necessary for neatness and clarity, also try explain why other options are wrong. Use the actual multiplication sign (×) for multiplication instead of using asterisk.",
      "questionImage": ""
    }
    // ... repeat for all questions
  ]
}

- Do not add any comments, explanations, or text outside the JSON object.
- Use only the JSON file as your output, no code block markers, and no extra commentary.
`;
  } else if (type === "convert") {
    if (!text) return res.status(400).json({ error: "Missing text for conversion" });
    SYSTEM_PROMPT = `
You are a university exam question parser.
Convert the following pasted questions (may be in free form or exam-style) into a clean JSON file using this structure:

{
  "title": "Inferred or best topic",
  "status": "ACTIVE",
  "faculty": "Inferred or leave blank if not known",
  "department": "Inferred or leave blank if not known",
  "questions": [
    {
      "id": 1,
      "question": "Question text",
      "options": [
        {"text": "Option A"},
        {"text": "Option B"},
        {"text": "Option C"},
        {"text": "Option D"}
      ],
      "answer": "Correct option text",
      "explanation": "Short explanation for the correct answer. Use good HTML tags for breaking words into new lines where necessary for neatness and clarity, also try explain why other options are wrong. Use the actual multiplication sign (×) for multiplication instead of using asterisk.",
      "questionImage": ""
    }
    // ... for each question
  ]
}

The response must be valid JSON only. Do not add any code block markers, comments, or extra explanation—just the JSON file.
Here are the questions to convert:
${text}
`;
  } else {
    return res.status(400).json({ error: "Invalid type. Must be 'generate' or 'convert'." });
  }

  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contents: [{ parts: [{ text: SYSTEM_PROMPT }] }] })
      }
    );
    const data = await response.json();
    if (data.error || !data.candidates) {
      return res.status(400).json({ error: data.error?.message || "Gemini API error", raw: data });
    }
    // Gemini returns JSON as plain text
    const result = data.candidates[0]?.content?.parts[0]?.text || "";
    // Optionally: validate that it's valid JSON, else send as plain text
    try {
      JSON.parse(result); // Throws if not valid JSON
      res.type('application/json').send(result.trim());
    } catch {
      // If not valid JSON, but still Gemini's best try, just return as text
      res.type('text/plain').send(result.trim());
    }
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});
// --- EMAIL VERIFICATION ENDPOINT ---
app.get("/api/auth/verify-email", async (req, res) => {
  const { token, id } = req.query;
  if (!token || !id) return res.status(400).json({ message: "Invalid verification link" });
  const user = await User.findById(id);
  if (!user || user.emailVerificationToken !== token) {
    return res.status(400).json({ message: "Invalid or expired token" });
  }
  user.emailVerified = true;
  user.emailVerificationToken = "";
  await user.save();
  res.json({ message: "Email verified successfully! You can now log in." });
});
// --- LOGIN ENDPOINT: BLOCK NON-VERIFIED EMAILS ---
// In routes/auth.js or index.js
app.post("/api/aut/login", async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password)
      return res.status(400).json({ message: "All fields required" });

    // Try to find matching user by username or matricNumber
    const user = await User.findOne({
      $or: [
        { username: username },
        { matricNumber: username },
        { loginUsername: username }
      ]
    });

    if (!user)
      return res.status(401).json({ message: "Invalid username or password" });
    

    // Optionally, check if user is active
    if (user.active === false)
      return res.status(403).json({ message: "Account not yet activated. Contact admin." });

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch)
      return res.status(401).json({ message: "Invalid username or password" });

    if (user.emailVerified !== true) {
      return res.status(403).json({
        success: false,
        code: "EMAIL_NOT_VERIFIED",
        emailVerified: false,
        message: "Please verify your email address before logging in. Check your inbox or request a new verification email."
      });
    }

    // ---- AUTO-GENERATE studentId IF MISSING ----
    function generateStudentId() {
      const letters = Array.from({length: 3}, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join('');
      const digits = Math.floor(1000 + Math.random() * 9000);
      return `STU/${letters}${digits}`;
    }
    if (user.role === "student" && (!user.studentId || user.studentId.trim() === "")) {
      let newId, exists;
      do {
        newId = generateStudentId();
        exists = await User.findOne({studentId: newId});
      } while (exists);
      user.studentId = newId;
      await user.save();
    }

    const token = jwt.sign(
      { username: user.username, id: user._id, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: "7d" }
    );
    res.json({ token, message: "Login successful" });
  } catch (e) {
    console.error("Login error:", e);
    res.status(500).json({ message: "Server error" });
  }
});
// --- SEND PASSWORD RESET CODE via EMAIL ---
app.post("/api/auth/send-reset-code", async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) {
      return res.status(400).json({ message: "Email address is required." });
    }

    // Find user by email
    const user = await User.findOne({ email: email.toLowerCase() });
    if (!user) {
      return res.status(404).json({ message: "User not found with this email address." });
    }

    // Generate 6-digit code
    const resetCode = Math.floor(100000 + Math.random() * 900000).toString();
    
    // Set expiration to 15 minutes from now
    user.resetPasswordCode = resetCode;
    user.resetPasswordCodeExpires = new Date(Date.now() + 15 * 60 * 1000);
    await user.save();

    // Send email with reset code
    const emailContent = `
<!DOCTYPE html>
<html lang="en" style="background:#f3f7fb;">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0">
  <title>Password Reset Code | OAU ExamGuard</title>
  <style>
    body {background:#f3f7fb;font-family:'Segoe UI',Roboto,Arial,sans-serif;margin:0;padding:0;color:#1b2541;}
    .container {max-width:540px;margin:32px auto;background:#fff;border-radius:18px;box-shadow:0 6px 32px #276ef11a;padding:40px 24px 28px 24px;}
    .logo {display:block;margin:0 auto 26px auto;width:80px;border-radius:14px;box-shadow:0 2px 8px #276ef11a;background:#fff;}
    .title {color:#276EF1;font-size:2rem;font-weight:800;text-align:center;margin-bottom:12px;}
    .subtitle {font-size:1.12rem;color:#1b2541;text-align:center;margin-bottom:12px;}
    .code-box {background:linear-gradient(90deg,#276EF1 0%,#003366 100%);color:#fff;border-radius:12px;padding:24px;text-align:center;margin:24px 0;font-size:2.5rem;font-weight:800;letter-spacing:8px;font-family:monospace;}
    .info {font-size:.99rem;color:#222;margin:18px 0 18px 0;line-height:1.6;text-align:center;}
    .warning {background:#fff3cd;border-left:4px solid #ffc107;padding:16px;border-radius:6px;margin:18px 0;font-size:.95rem;color:#856404;}
    .support {margin:16px 0 0 0;text-align:center;font-size:.98rem;color:#555;}
    .link {word-break:break-all;color:#276EF1;text-decoration:underline;}
    .footer {margin-top:32px;color:#bbb;font-size:.93rem;text-align:center;border-top:1px solid #eee;padding-top:16px;}
    .socials {text-align:center;margin-top:18px;}
    .socials a {display:inline-block;margin:0 8px;}
    .socials img {width:32px;height:32px;}
    @media (max-width:600px) {.container{padding:16px 3vw;}.title{font-size:1.3rem;}.logo{width:56px;}.code-box{font-size:1.8rem;letter-spacing:4px;}}
  </style>
</head>
<body>
  <div class="container">
    <img class="logo" src="https://oau.examguard.com.ng/logo.png" alt="OAU ExamGuard Logo">
    <div class="title">Password Reset Code</div>
    <div class="subtitle">
      Hi <b>${user.fullname || user.username},</b>
    </div>
    <div class="subtitle" style="font-size:1.01rem;">
      We received a request to reset your password. Use the code below to proceed:
    </div>
    <div class="code-box">${resetCode}</div>
    <div class="info">
      This code will expire in <b>15 minutes</b>. Do not share this code with anyone.
    </div>
    <div class="warning">
      <strong>⚠️ Security Notice:</strong> If you did not request a password reset, please ignore this email and your password will remain unchanged. Your account is secure.
    </div>
    <div class="support">
      Need help? <a class="link" style="color:#276EF1;" href="mailto:support@examguard.com.ng">Contact Support</a>
    </div>
    <div class="socials">
      <a href="https://facebook.com/OAUExamGuard" target="_blank"><img src="https://cdn.jsdelivr.net/gh/simple-icons/simple-icons/icons/facebook.svg" alt="Facebook"></a>
      <a href="https://twitter.com/OAUExamGuard" target="_blank"><img src="https://cdn.jsdelivr.net/gh/simple-icons/simple-icons/icons/twitter.svg" alt="Twitter"></a>
      <a href="https://instagram.com/OAUExamGuard" target="_blank"><img src="https://cdn.jsdelivr.net/gh/simple-icons/simple-icons/icons/instagram.svg" alt="Instagram"></a>
    </div>
    <div class="footer">
      &copy; ${new Date().getFullYear()} OAU ExamGuard. All rights reserved.<br>
      123 ExamGuard Ave, OAU Campus, Ile-Ife, Nigeria
    </div>
  </div>
</body>
</html>
`;

    try {
      await sendEmail({
        From: "richardochuko@examguard.com.ng",
        To: user.email,
        Subject: "Your Password Reset Code - OAU ExamGuard",
        HtmlBody: emailContent
      });
      res.status(200).json({ message: "Verification code sent to your email. Please check your inbox (and spam/promotions folders)." });
    } catch (err) {
      console.error("Error sending reset code email:", err);
      res.status(500).json({ message: "Failed to send email. Please try again." });
    }
  } catch (e) {
    console.error("Send reset code error:", e);
    res.status(500).json({ message: "Server error. Please try again." });
  }
});


app.post("/api/auth/reset-with-email", async (req, res) => {
  try {
    const { email, code, password } = req.body;
    
    if (!email || !code || !password) {
      return res.status(400).json({ message: "Email, code, and password are required." });
    }

    if (password.length < 8) {
      return res.status(400).json({ message: "Password must be at least 8 characters." });
    }

    // Find user by email
    const user = await User.findOne({ email: email.toLowerCase() });
    if (!user) {
      return res.status(404).json({ message: "User not found." });
    }

    // Check if code matches and hasn't expired
    if (user.resetPasswordCode !== code) {
      return res.status(400).json({ message: "Invalid verification code." });
    }

    if (!user.resetPasswordCodeExpires || new Date() > user.resetPasswordCodeExpires) {
      return res.status(400).json({ message: "Verification code has expired. Please request a new one." });
    }

    // Hash new password
    const hashed = await bcrypt.hash(password, 12);
    user.password = hashed;
    
    // Clear reset code fields
    user.resetPasswordCode = undefined;
    user.resetPasswordCodeExpires = undefined;
    
    await user.save();

    // Send confirmation email
 const confirmationEmailContent = `

<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="X-UA-Compatible" content="ie=edge">
  <title>Password Reset Confirmation | OAU ExamGuard</title>
  <style type="text/css">
    * {
      margin: 0;
      padding: 0;
      box-sizing: border-box;
    }

    html {
      width: 100%;
      background-color: #f5f7fa;
    }

    body {
      width: 100%;
      background-color: #f5f7fa;
      font-family: 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
      color: #1b2541;
      line-height: 1.6;
      margin: 0;
      padding: 0;
      -webkit-font-smoothing: antialiased;
      -moz-osx-font-smoothing: grayscale;
    }

    table {
      border-collapse: collapse;
      border-spacing: 0;
      width: 100%;
    }

    td {
      padding: 0;
      vertical-align: top;
    }

    img {
      border: 0;
      outline: none;
      text-decoration: none;
      display: block;
    }

    a {
      color: #1e5ba8;
      text-decoration: none;
    }

    /* Main container */
    .email-wrapper {
      width: 100%;
      background: #f5f7fa;
      padding: 30px 0;
    }

    .email-container {
      width: 100%;
      max-width: 620px;
      margin: 0 auto;
      background: #ffffff;
      border-radius: 16px;
      box-shadow: 0 10px 40px rgba(0, 0, 0, 0.08);
      overflow: hidden;
    }

    /* HEADER SECTION */
    .header {
      background: linear-gradient(135deg, #1e5ba8 0%, #0d3d7a 50%, #003d66 100%);
      padding: 50px 30px;
      text-align: center;
      position: relative;
      overflow: hidden;
    }

    .header-inner {
      position: relative;
      z-index: 2;
    }

    .logo-circle {
      width: 110px;
      height: 110px;
      background: #ffffff;
      border-radius: 50%;
      margin: 0 auto 24px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 8px 32px rgba(0, 0, 0, 0.2);
    }

    .logo-circle img {
      width: 85px;
      height: 85px;
      object-fit: contain;
    }

    .header-title {
      font-size: 28px;
      font-weight: 900;
      color: #ffffff;
      margin: 16px 0 12px;
      line-height: 1.3;
      text-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
    }

    .header-subtitle {
      font-size: 14px;
      color: rgba(255, 255, 255, 0.95);
      font-weight: 500;
      letter-spacing: 0.3px;
      text-transform: uppercase;
    }

    /* CONTENT SECTION */
    .content-wrapper {
      padding: 48px 40px;
    }

    .greeting {
      font-size: 20px;
      font-weight: 700;
      color: #1e5ba8;
      margin-bottom: 28px;
    }

    /* Success Message */
    .success-message {
      text-align: center;
      background: linear-gradient(135deg, rgba(16, 185, 129, 0.06) 0%, rgba(16, 185, 129, 0.03) 100%);
      border: 1px solid rgba(16, 185, 129, 0.15);
      border-radius: 12px;
      padding: 32px 24px;
      margin-bottom: 32px;
    }

    .success-icon {
      width: 64px;
      height: 64px;
      background: linear-gradient(135deg, #10b981 0%, #059669 100%);
      border-radius: 50%;
      margin: 0 auto 16px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: #ffffff;
      font-size: 36px;
      box-shadow: 0 6px 20px rgba(16, 185, 129, 0.25);
    }

    .success-text {
      font-size: 18px;
      font-weight: 700;
      color: #059669;
      margin-bottom: 8px;
    }

    .success-subtext {
      font-size: 14px;
      color: #475569;
      margin: 0;
    }

    /* Info Cards */
    .info-card {
      background: linear-gradient(135deg, #f0f6ff 0%, #e8f1ff 100%);
      border: 1px solid rgba(39, 110, 241, 0.1);
      border-left: 4px solid #1e5ba8;
      border-radius: 12px;
      padding: 28px;
      margin-bottom: 24px;
    }

    .card-title {
      font-size: 14px;
      font-weight: 700;
      color: #003d66;
      text-transform: uppercase;
      letter-spacing: 0.3px;
      margin-bottom: 18px;
      display: block;
    }

    .card-list {
      list-style: none;
      padding: 0;
      margin: 0;
    }

    .card-list li {
      color: #1b2541;
      padding: 10px 0 10px 28px;
      position: relative;
      font-size: 14px;
      font-weight: 500;
      line-height: 1.5;
    }

    .card-list li::before {
      content: '✓';
      position: absolute;
      left: 0;
      color: #10b981;
      font-weight: bold;
      font-size: 16px;
    }

    /* Security Warning */
    .security-warning {
      background: linear-gradient(135deg, #fff8e6 0%, #fffbf0 100%);
      border: 1px solid rgba(255, 152, 0, 0.15);
      border-left: 4px solid #ff9800;
      border-radius: 12px;
      padding: 24px;
      margin-bottom: 24px;
    }

    .warning-title {
      color: #e65100;
      font-weight: 700;
      font-size: 14px;
      margin-bottom: 10px;
      display: block;
      text-transform: uppercase;
      letter-spacing: 0.2px;
    }

    .warning-text {
      color: #d84315;
      font-size: 13px;
      line-height: 1.6;
      margin: 0;
    }

    /* Button */
    .button-container {
      text-align: center;
      margin: 36px 0;
    }

    .button {
      display: inline-block;
      background: linear-gradient(90deg, #1e5ba8 0%, #0d3d7a 100%);
      color: #ffffff;
      text-decoration: none;
      padding: 15px 50px;
      border-radius: 8px;
      font-weight: 700;
      font-size: 15px;
      box-shadow: 0 6px 24px rgba(30, 91, 168, 0.35);
      border: none;
      transition: all 0.3s ease;
    }

    .button:hover {
      background: linear-gradient(90deg, #154a8a 0%, #0a2d66 100%);
      box-shadow: 0 8px 32px rgba(30, 91, 168, 0.45);
      text-decoration: none;
    }

    /* Account Details */
    .account-details {
      background: linear-gradient(135deg, #f8fbff 0%, #f0f6ff 100%);
      border: 1px solid rgba(39, 110, 241, 0.1);
      border-radius: 12px;
      padding: 28px;
      margin-bottom: 24px;
    }

    .details-title {
      font-size: 14px;
      font-weight: 700;
      color: #003d66;
      text-transform: uppercase;
      letter-spacing: 0.3px;
      margin-bottom: 18px;
      display: block;
    }

    .detail-item {
      display: block;
      padding: 12px 0;
      border-bottom: 1px solid rgba(39, 110, 241, 0.08);
      font-size: 13px;
    }

    .detail-item:last-child {
      border-bottom: none;
    }

    .detail-label {
      font-weight: 700;
      color: #003d66;
      display: inline-block;
      min-width: 100px;
    }

    .detail-value {
      color: #475569;
    }

    /* Support Section */
    .support-section {
      text-align: center;
      padding: 28px 0;
      margin-bottom: 24px;
      border-top: 1px solid #e2e8f0;
      border-bottom: 1px solid #e2e8f0;
    }

    .support-title {
      font-size: 15px;
      font-weight: 700;
      color: #1b2541;
      margin-bottom: 12px;
    }

    .support-text {
      color: #64748b;
      font-size: 13px;
      line-height: 1.6;
      margin: 0 0 14px 0;
    }

    .support-link {
      color: #1e5ba8;
      text-decoration: none;
      font-weight: 700;
    }

    .support-link:hover {
      text-decoration: underline;
    }

    /* Socials */
    .socials {
      text-align: center;
      padding: 28px 0;
      border-top: 1px solid #e2e8f0;
    }

    .socials-title {
      font-size: 12px;
      font-weight: 700;
      color: #64748b;
      text-transform: uppercase;
      letter-spacing: 0.3px;
      margin-bottom: 16px;
      display: block;
    }

    .social-links {
      display: inline-block;
    }

    .social-link {
      display: inline-block;
      margin: 0 10px;
      text-decoration: none;
      transition: all 0.3s ease;
    }

    .social-link img {
      width: 32px;
      height: 32px;
      filter: brightness(0.7);
      transition: all 0.3s ease;
    }

    .social-link:hover img {
      transform: scale(1.15);
      filter: brightness(0.9);
    }

    /* FOOTER */
    .footer {
      background: linear-gradient(135deg, #f5f7fa 0%, #eef2ff 100%);
      padding: 32px 40px;
      text-align: center;
      border-top: 1px solid #e2e8f0;
    }

    .footer-text {
      font-size: 12px;
      color: #94a3b8;
      line-height: 1.8;
      margin: 0;
    }

    .footer-brand {
      font-weight: 700;
      color: #1e5ba8;
    }

    .footer-divider {
      color: #cbd5e1;
      margin: 0 4px;
    }

    /* RESPONSIVE */
    @media only screen and (max-width: 600px) {
      .email-container {
        width: 100% !important;
        border-radius: 12px;
      }

      .content-wrapper {
        padding: 32px 24px !important;
      }

      .header {
        padding: 40px 24px !important;
      }

      .logo-circle {
        width: 95px;
        height: 95px;
        margin-bottom: 20px;
      }

      .logo-circle img {
        width: 75px;
        height: 75px;
      }

      .header-title {
        font-size: 24px;
      }

      .greeting {
        font-size: 18px;
      }

      .info-card {
        padding: 20px;
      }

      .security-warning {
        padding: 20px;
      }

      .account-details {
        padding: 20px;
      }

      .button {
        padding: 14px 40px;
        font-size: 14px;
        width: 100%;
      }

      .support-section {
        padding: 20px 0;
      }

      .footer {
        padding: 24px;
      }
    }

    @media only screen and (max-width: 480px) {
      .content-wrapper {
        padding: 24px 16px !important;
      }

      .header {
        padding: 32px 16px !important;
      }

      .logo-circle {
        width: 85px;
        height: 85px;
      }

      .logo-circle img {
        width: 65px;
        height: 65px;
      }

      .header-title {
        font-size: 20px;
      }

      .header-subtitle {
        font-size: 12px;
      }

      .greeting {
        font-size: 16px;
      }

      .success-message {
        padding: 24px 16px;
      }

      .success-icon {
        width: 56px;
        height: 56px;
        font-size: 32px;
      }

      .info-card {
        padding: 16px;
      }

      .card-title {
        font-size: 13px;
      }

      .footer {
        padding: 20px 16px;
        font-size: 11px;
      }
    }
  </style>
</head>
<body>
  <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%">
    <tr>
      <td align="center" bgcolor="#f5f7fa" style="padding: 20px 0;">
        <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width: 620px; margin: 0 auto; background: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 40px rgba(0, 0, 0, 0.08);">
          
          <!-- HEADER -->
          <tr>
            <td bgcolor="#1e5ba8" style="padding: 50px 30px; text-align: center;">
              <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%">
                <tr>
                  <td align="center" style="padding-bottom: 24px;">
                    <table role="presentation" border="0" cellpadding="0" cellspacing="0">
                      <tr>
                        <td align="center" bgcolor="#ffffff" style="border-radius: 50%; width: 110px; height: 110px; padding: 0;">
                          <img src="https://oau.examguard.com.ng/logo.png" alt="OAU ExamGuard Logo" width="85" height="85" style="display: block; border-radius: 50%; object-fit: contain;">
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
                <tr>
                  <td align="center">
                    <h1 style="margin: 0; font-size: 28px; font-weight: 900; color: #ffffff; line-height: 1.3; text-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);">Password Reset Successful</h1>
                  </td>
                </tr>
                <tr>
                  <td align="center" style="padding-top: 12px;">
                    <p style="margin: 0; font-size: 14px; color: rgba(255, 255, 255, 0.95); font-weight: 500; letter-spacing: 0.3px; text-transform: uppercase;">Your ExamGuard Account Is Secure</p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- CONTENT -->
          <tr>
            <td style="padding: 48px 40px;">
              <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%">
                
                <!-- Greeting -->
                <tr>
                  <td style="padding-bottom: 28px;">
                    <p style="margin: 0; font-size: 20px; font-weight: 700; color: #1e5ba8;">Hi ${user.fullname || user.username},</p>
                  </td>
                </tr>

                <!-- Success Message -->
                <tr>
                  <td style="padding-bottom: 32px;">
                    <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: linear-gradient(135deg, rgba(16, 185, 129, 0.06) 0%, rgba(16, 185, 129, 0.03) 100%); border: 1px solid rgba(16, 185, 129, 0.15); border-radius: 12px; padding: 32px 24px;">
                      <tr>
                        <td align="center" style="padding-bottom: 16px;">
                          <table role="presentation" border="0" cellpadding="0" cellspacing="0">
                            <tr>
                              <td align="center" bgcolor="#10b981" style="border-radius: 50%; width: 64px; height: 64px; padding: 0;">
                                <p style="margin: 0; font-size: 36px; color: #ffffff; line-height: 64px; text-align: center;">✓</p>
                              </td>
                            </tr>
                          </table>
                        </td>
                      </tr>
                      <tr>
                        <td align="center" style="padding-bottom: 8px;">
                          <p style="margin: 0; font-size: 18px; font-weight: 700; color: #059669;">Your password has been successfully reset!</p>
                        </td>
                      </tr>
                      <tr>
                        <td align="center">
                          <p style="margin: 0; font-size: 14px; color: #475569;">You can now log in using your new credentials</p>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>

                <!-- Info Card 1 -->
                <tr>
                  <td style="padding-bottom: 24px;">
                    <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: linear-gradient(135deg, #f0f6ff 0%, #e8f1ff 100%); border: 1px solid rgba(39, 110, 241, 0.1); border-left: 4px solid #1e5ba8; border-radius: 12px; padding: 28px;">
                      <tr>
                        <td style="padding-bottom: 18px;">
                          <p style="margin: 0; font-size: 14px; font-weight: 700; color: #003d66; text-transform: uppercase; letter-spacing: 0.3px;">📋 What Just Happened</p>
                        </td>
                      </tr>
                      <tr>
                        <td>
                          <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%">
                            <tr>
                              <td style="padding: 10px 0 10px 28px; position: relative; font-size: 14px; font-weight: 500; color: #1b2541; line-height: 1.5;">
                                <span style="position: absolute; left: 0; color: #10b981; font-weight: bold; font-size: 16px;">✓</span>
                                We have successfully updated your ExamGuard account password
                              </td>
                            </tr>
                            <tr>
                              <td style="padding: 10px 0 10px 28px; position: relative; font-size: 14px; font-weight: 500; color: #1b2541; line-height: 1.5;">
                                <span style="position: absolute; left: 0; color: #10b981; font-weight: bold; font-size: 16px;">✓</span>
                                Your account is now protected with your new password
                              </td>
                            </tr>
                            <tr>
                              <td style="padding: 10px 0 0 28px; position: relative; font-size: 14px; font-weight: 500; color: #1b2541; line-height: 1.5;">
                                <span style="position: absolute; left: 0; color: #10b981; font-weight: bold; font-size: 16px;">✓</span>
                                You can now log in using your new credentials
                              </td>
                            </tr>
                          </table>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>

                <!-- Info Card 2 -->
                <tr>
                  <td style="padding-bottom: 24px;">
                    <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: linear-gradient(135deg, #f0f6ff 0%, #e8f1ff 100%); border: 1px solid rgba(39, 110, 241, 0.1); border-left: 4px solid #1e5ba8; border-radius: 12px; padding: 28px;">
                      <tr>
                        <td style="padding-bottom: 18px;">
                          <p style="margin: 0; font-size: 14px; font-weight: 700; color: #003d66; text-transform: uppercase; letter-spacing: 0.3px;">🔐 Security Tips</p>
                        </td>
                      </tr>
                      <tr>
                        <td>
                          <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%">
                            <tr>
                              <td style="padding: 10px 0 10px 28px; position: relative; font-size: 14px; font-weight: 500; color: #1b2541; line-height: 1.5;">
                                <span style="position: absolute; left: 0; color: #10b981; font-weight: bold; font-size: 16px;">✓</span>
                                Keep your password secure and private
                              </td>
                            </tr>
                            <tr>
                              <td style="padding: 10px 0 10px 28px; position: relative; font-size: 14px; font-weight: 500; color: #1b2541; line-height: 1.5;">
                                <span style="position: absolute; left: 0; color: #10b981; font-weight: bold; font-size: 16px;">✓</span>
                                Do not share your credentials with anyone
                              </td>
                            </tr>
                            <tr>
                              <td style="padding: 10px 0 0 28px; position: relative; font-size: 14px; font-weight: 500; color: #1b2541; line-height: 1.5;">
                                <span style="position: absolute; left: 0; color: #10b981; font-weight: bold; font-size: 16px;">✓</span>
                                Consider changing your password regularly
                              </td>
                            </tr>
                          </table>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>

                <!-- Security Warning -->
                <tr>
                  <td style="padding-bottom: 24px;">
                    <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: linear-gradient(135deg, #fff8e6 0%, #fffbf0 100%); border: 1px solid rgba(255, 152, 0, 0.15); border-left: 4px solid #ff9800; border-radius: 12px; padding: 24px;">
                      <tr>
                        <td style="padding-bottom: 10px;">
                          <p style="margin: 0; font-size: 14px; font-weight: 700; color: #e65100; text-transform: uppercase; letter-spacing: 0.2px;">🔒 Important Security Notice</p>
                        </td>
                      </tr>
                      <tr>
                        <td>
                          <p style="margin: 0; font-size: 13px; color: #d84315; line-height: 1.6;">If you did not request this password reset, please secure your account immediately by contacting our support team. Change your password again using a unique code we'll send you.</p>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>

                <!-- Button -->
                <tr>
                  <td align="center" style="padding: 36px 0;">
                    <table role="presentation" border="0" cellpadding="0" cellspacing="0">
                      <tr>
                        <td align="center" bgcolor="#1e5ba8" style="border-radius: 8px; padding: 15px 50px;">
                          <a href="https://oau.examguard.com.ng/login" style="display: block; color: #ffffff; text-decoration: none; font-weight: 700; font-size: 15px;">Go to Login</a>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>

                <!-- Account Details -->
                <tr>
                  <td style="padding-bottom: 24px;">
                    <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: linear-gradient(135deg, #f8fbff 0%, #f0f6ff 100%); border: 1px solid rgba(39, 110, 241, 0.1); border-radius: 12px; padding: 28px;">
                      <tr>
                        <td style="padding-bottom: 18px;">
                          <p style="margin: 0; font-size: 14px; font-weight: 700; color: #003d66; text-transform: uppercase; letter-spacing: 0.3px;">ℹ️ Account Information</p>
                        </td>
                      </tr>
                      <tr>
                        <td style="padding: 12px 0; border-bottom: 1px solid rgba(39, 110, 241, 0.08); font-size: 13px;">
                          <strong style="color: #003d66;">Username:</strong> <span style="color: #475569;">${user.username}</span>
                        </td>
                      </tr>
                      <tr>
                        <td style="padding: 12px 0; border-bottom: 1px solid rgba(39, 110, 241, 0.08); font-size: 13px;">
                          <strong style="color: #003d66;">Email:</strong> <span style="color: #475569;">${user.email}</span>
                        </td>
                      </tr>
                      <tr>
                        <td style="padding: 12px 0; font-size: 13px;">
                          <strong style="color: #003d66;">Reset Time:</strong> <span style="color: #475569;">${new Date().toLocaleString()}</span>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>

                <!-- Support Section -->
                <tr>
                  <td style="padding: 28px 0; text-align: center; border-top: 1px solid #e2e8f0; border-bottom: 1px solid #e2e8f0;">
                    <p style="margin: 0 0 12px 0; font-size: 15px; font-weight: 700; color: #1b2541;">Need Further Assistance?</p>
                    <p style="margin: 0 0 14px 0; font-size: 13px; color: #64748b; line-height: 1.6;">If you have any questions or concerns about your account, our support team is here to help.</p>
                    <p style="margin: 0;"><a href="mailto:support@examguard.com.ng" style="color: #1e5ba8; text-decoration: none; font-weight: 700;">📧 Contact Support</a></p>
                  </td>
                </tr>

                <!-- Socials -->
                <tr>
                  <td style="padding: 28px 0; text-align: center; border-top: 1px solid #e2e8f0;">
                    <p style="margin: 0 0 16px 0; font-size: 12px; font-weight: 700; color: #64748b; text-transform: uppercase; letter-spacing: 0.3px;">Follow Us</p>
                    <table role="presentation" border="0" cellpadding="0" cellspacing="0" align="center">
                      <tr>
                        <td style="padding: 0 10px;">
                          <a href="https://facebook.com/OAUExamGuard" target="_blank" style="text-decoration: none; display: inline-block;">
                            <img src="https://cdn.jsdelivr.net/gh/simple-icons/simple-icons/icons/facebook.svg" alt="Facebook" width="32" height="32" style="filter: brightness(0.7); display: block;">
                          </a>
                        </td>
                        <td style="padding: 0 10px;">
                          <a href="https://twitter.com/OAUExamGuard" target="_blank" style="text-decoration: none; display: inline-block;">
                            <img src="https://cdn.jsdelivr.net/gh/simple-icons/simple-icons/icons/twitter.svg" alt="Twitter" width="32" height="32" style="filter: brightness(0.7); display: block;">
                          </a>
                        </td>
                        <td style="padding: 0 10px;">
                          <a href="https://instagram.com/OAUExamGuard" target="_blank" style="text-decoration: none; display: inline-block;">
                            <img src="https://cdn.jsdelivr.net/gh/simple-icons/simple-icons/icons/instagram.svg" alt="Instagram" width="32" height="32" style="filter: brightness(0.7); display: block;">
                          </a>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>

              </table>
            </td>
          </tr>

          <!-- FOOTER -->
          <tr>
            <td bgcolor="#f5f7fa" style="padding: 32px 40px; text-align: center; border-top: 1px solid #e2e8f0;">
              <p style="margin: 0 0 6px 0; font-size: 12px; color: #94a3b8;"><span style="font-weight: 700; color: #1e5ba8;">© ${new Date().getFullYear()} OAU ExamGuard</span> <span style="color: #cbd5e1;">|</span> All rights reserved</p>
              <p style="margin: 0 0 8px 0; font-size: 12px; color: #94a3b8;">Your Exam, Our Priority</p>
              <p style="margin: 0; font-size: 12px; color: #cbd5e1;">123 ExamGuard Ave, OAU Campus, Ile-Ife, Nigeria</p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
`;

    try {
      console.log(`Attempting to send reset confirmation email to: ${user.email}`);
      await sendEmail({
        From: "richardochuko@examguard.com.ng",
        To: user.email,
        Subject: "Password Reset Confirmation - OAU ExamGuard",
        HtmlBody: confirmationEmailContent
      });
      console.log("✓ Reset confirmation email sent successfully to " + user.email);
    } catch (emailErr) {
      console.error("✗ Error sending reset confirmation email:", emailErr);
      // Still return success for password reset, but log the email error
      return res.json({ 
        message: "Password reset successful, but confirmation email could not be sent. Please contact support if needed.",
        warning: "Email delivery failed"
      });
    }

    res.json({ message: "Password reset successfully. Confirmation email sent to your account." });
  } catch (e) {
    console.error("Reset with email error:", e);
    res.status(500).json({ message: "Server error. Please try again." });
  }
});
app.post("/api/auth/resend-verification", async (req, res) => {
  try {
    const { usernameOrEmail } = req.body;
    if (!usernameOrEmail) {
      return res.status(400).json({ message: "Username or email is required." });
    }

    // Find user by username OR email
    const user = await User.findOne({
      $or: [
        { username: usernameOrEmail },
        { email: usernameOrEmail }
      ]
    });
    if (!user) {
      return res.status(404).json({ message: "User not found." });
    }

    if (user.emailVerified) {
      return res.status(200).json({ message: "Email already verified. You can log in." });
    }

    if (!user.email) {
      return res.status(400).json({ message: "This account does not have an email address. Please contact support." });
    }

    // Generate a new token and save
    user.emailVerificationToken = crypto.randomBytes(32).toString('hex');
    await user.save();

    // Construct verify URL
    const verifyUrl = `${process.env.FROTEND_ORIGIN}/verify-email?token=${user.emailVerificationToken}&id=${user._id}`;

    // Send a rich HTML email through Resend
    await sendEmail({
      From: "richardochuko@examguard.com.ng",
      To: user.email,
      Subject: "Verify your email - OAU ExamGuard",
      HtmlBody: `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="UTF-8">
        <title>Verify your Email | OAU ExamGuard</title>
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <style>
          body { background: #f5f7fa; margin: 0; padding: 0; }
          .container { max-width: 540px; margin: 32px auto; background: #fff; border-radius: 14px; box-shadow: 0 6px 32px rgba(39,110,241,.11); padding: 32px 24px; font-family: 'Roboto', Arial, sans-serif; }
          .logo { display: block; margin: 0 auto 21px auto; width: 90px; }
          .title { color: #276EF1; font-size: 1.75rem; font-weight: 800; text-align: center; margin-bottom: 12px; }
          .description { font-size: 1.08rem; color: #222; text-align: center; margin-bottom: 22px; }
          .button { display: block; width: 90%; max-width: 330px; margin: 18px auto 24px auto; background: linear-gradient(90deg, #276EF1 60%, #003366 100%); color: #fff; text-align: center; text-decoration: none; font-size: 1.11rem; font-weight: 700; padding: 1rem 0; border-radius: 9px; letter-spacing: 1px; box-shadow: 0 4px 18px rgba(39,110,241,.19); }
          .greeting { margin-bottom: 17px; color: #003366; font-size: 1.09rem; }
          .info { font-size: .97rem; color: #222; margin-bottom: 17px; line-height: 1.6; }
          .support { margin: 28px 0 0 0; text-align: center; font-size: .97rem; color: #555; }
          .link { word-break: break-all; color: #276EF1; }
          .footer { margin-top: 36px; color: #bbb; font-size: .91rem; text-align: center; }
          .socials img { width: 30px; margin: 0 6px; }
          @media (max-width:600px) {
            .container { padding: 18px 3vw; }
            .title { font-size: 1.2rem; }
            .logo { width: 60px; }
          }
        </style>
      </head>
      <body>
        <div class="container">
          <img class="logo" src="https://oau.examguard.com.ng/logo.png" alt="OAU ExamGuard Logo">
          <div class="title">Verify your Email Address</div>
          <div class="description">
            Hi <strong>${user.fullname || user.username}</strong>,<br>
            You're almost ready to access secure exams, resources, and more.
          </div>
          <div class="greeting">Please verify your email address to activate your ExamGuard account:</div>
          <a href="${verifyUrl}" class="button">Verify My Email</a>
          <div class="info">
            Can't click? Copy and paste the link below into your browser:<br>
            <span class="link">${verifyUrl}</span>
          </div>
          <div class="support">
            If you did not sign up for OAU ExamGuard, you can safely ignore this email.<br>
            Need help? Contact us at <a href="mailto:support@examguard.com.ng" style="color:#276EF1;">support@examguard.com.ng</a>
          </div>
          <div class="socials" style="text-align:center;margin-top:28px;">
            <a href="https://facebook.com/examguard" target="_blank"><img src="https://cdn.jsdelivr.net/gh/simple-icons/simple-icons/icons/facebook.svg" alt="Facebook" title="Facebook"></a>
            <a href="https://twitter.com/examguard" target="_blank"><img src="https://cdn.jsdelivr.net/gh/simple-icons/simple-icons/icons/twitter.svg" alt="Twitter" title="Twitter"></a>
            <a href="https://instagram.com/examguard" target="_blank"><img src="https://cdn.jsdelivr.net/gh/simple-icons/simple-icons/icons/instagram.svg" alt="Instagram" title="Instagram"></a>
          </div>
          <div class="footer">
            &copy; ${new Date().getFullYear()} OAU ExamGuard. All rights reserved.<br>
            123 ExamGuard Ave, OAU Campus, Ile-Ife, Nigeria
          </div>
        </div>
      </body>
      </html>
      `
    });

    res.status(200).json({ message: "Verification email sent! Please check your email inbox (and spam/promotions folders)." });
  } catch (e) {
    console.error("Resend verification error:", e);
    res.status(500).json({ message: "Something went wrong. Please try again or contact support." });
  }
});
app.post("/api/auth/reset", async (req, res) => {
  try {
    const { studentId, password } = req.body;
    if (!studentId || !password)
      return res.status(400).json({ message: "Student ID and new password required" });

    const user = await User.findOne({ studentId });
    if (!user)
      return res.status(404).json({ message: "User not found" });

    // Check if user has email
    if (!user.email) {
      console.warn(`User ${user.username} has no email address. Skipping email send.`);
      const hashed = await bcrypt.hash(password, 12);
      user.password = hashed;
      await user.save();
      return res.json({ message: "Password reset successful, but no email address on file to send confirmation." });
    }

    const hashed = await bcrypt.hash(password, 12);
    user.password = hashed;
    await user.save();

    // Send password reset confirmation email
const emailContent = `
<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="X-UA-Compatible" content="ie=edge">
  <title>Password Reset Confirmation | OAU ExamGuard</title>
  <style type="text/css">
    * {
      margin: 0;
      padding: 0;
      box-sizing: border-box;
    }

    html {
      width: 100%;
      background-color: #f5f7fa;
    }

    body {
      width: 100%;
      background-color: #f5f7fa;
      font-family: 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
      color: #1b2541;
      line-height: 1.6;
      margin: 0;
      padding: 0;
      -webkit-font-smoothing: antialiased;
      -moz-osx-font-smoothing: grayscale;
    }

    table {
      border-collapse: collapse;
      border-spacing: 0;
      width: 100%;
    }

    td {
      padding: 0;
      vertical-align: top;
    }

    img {
      border: 0;
      outline: none;
      text-decoration: none;
      display: block;
    }

    a {
      color: #1e5ba8;
      text-decoration: none;
    }

    /* Main container */
    .email-wrapper {
      width: 100%;
      background: #f5f7fa;
      padding: 30px 0;
    }

    .email-container {
      width: 100%;
      max-width: 620px;
      margin: 0 auto;
      background: #ffffff;
      border-radius: 16px;
      box-shadow: 0 10px 40px rgba(0, 0, 0, 0.08);
      overflow: hidden;
    }

    /* HEADER SECTION */
    .header {
      background: linear-gradient(135deg, #1e5ba8 0%, #0d3d7a 50%, #003d66 100%);
      padding: 50px 30px;
      text-align: center;
      position: relative;
      overflow: hidden;
    }

    .header-inner {
      position: relative;
      z-index: 2;
    }

    .logo-circle {
      width: 110px;
      height: 110px;
      background: #ffffff;
      border-radius: 50%;
      margin: 0 auto 24px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 8px 32px rgba(0, 0, 0, 0.2);
    }

    .logo-circle img {
      width: 85px;
      height: 85px;
      object-fit: contain;
    }

    .header-title {
      font-size: 28px;
      font-weight: 900;
      color: #ffffff;
      margin: 16px 0 12px;
      line-height: 1.3;
      text-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
    }

    .header-subtitle {
      font-size: 14px;
      color: rgba(255, 255, 255, 0.95);
      font-weight: 500;
      letter-spacing: 0.3px;
      text-transform: uppercase;
    }

    /* CONTENT SECTION */
    .content-wrapper {
      padding: 48px 40px;
    }

    .greeting {
      font-size: 20px;
      font-weight: 700;
      color: #1e5ba8;
      margin-bottom: 28px;
    }

    /* Success Message */
    .success-message {
      text-align: center;
      background: linear-gradient(135deg, rgba(16, 185, 129, 0.06) 0%, rgba(16, 185, 129, 0.03) 100%);
      border: 1px solid rgba(16, 185, 129, 0.15);
      border-radius: 12px;
      padding: 32px 24px;
      margin-bottom: 32px;
    }

    .success-icon {
      width: 64px;
      height: 64px;
      background: linear-gradient(135deg, #10b981 0%, #059669 100%);
      border-radius: 50%;
      margin: 0 auto 16px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: #ffffff;
      font-size: 36px;
      box-shadow: 0 6px 20px rgba(16, 185, 129, 0.25);
    }

    .success-text {
      font-size: 18px;
      font-weight: 700;
      color: #059669;
      margin-bottom: 8px;
    }

    .success-subtext {
      font-size: 14px;
      color: #475569;
      margin: 0;
    }

    /* Info Cards */
    .info-card {
      background: linear-gradient(135deg, #f0f6ff 0%, #e8f1ff 100%);
      border: 1px solid rgba(39, 110, 241, 0.1);
      border-left: 4px solid #1e5ba8;
      border-radius: 12px;
      padding: 28px;
      margin-bottom: 24px;
    }

    .card-title {
      font-size: 14px;
      font-weight: 700;
      color: #003d66;
      text-transform: uppercase;
      letter-spacing: 0.3px;
      margin-bottom: 18px;
      display: block;
    }

    .card-list {
      list-style: none;
      padding: 0;
      margin: 0;
    }

    .card-list li {
      color: #1b2541;
      padding: 10px 0 10px 28px;
      position: relative;
      font-size: 14px;
      font-weight: 500;
      line-height: 1.5;
    }

    .card-list li::before {
      content: '✓';
      position: absolute;
      left: 0;
      color: #10b981;
      font-weight: bold;
      font-size: 16px;
    }

    /* Security Warning */
    .security-warning {
      background: linear-gradient(135deg, #fff8e6 0%, #fffbf0 100%);
      border: 1px solid rgba(255, 152, 0, 0.15);
      border-left: 4px solid #ff9800;
      border-radius: 12px;
      padding: 24px;
      margin-bottom: 24px;
    }

    .warning-title {
      color: #e65100;
      font-weight: 700;
      font-size: 14px;
      margin-bottom: 10px;
      display: block;
      text-transform: uppercase;
      letter-spacing: 0.2px;
    }

    .warning-text {
      color: #d84315;
      font-size: 13px;
      line-height: 1.6;
      margin: 0;
    }

    /* Button */
    .button-container {
      text-align: center;
      margin: 36px 0;
    }

    .button {
      display: inline-block;
      background: linear-gradient(90deg, #1e5ba8 0%, #0d3d7a 100%);
      color: #ffffff;
      text-decoration: none;
      padding: 15px 50px;
      border-radius: 8px;
      font-weight: 700;
      font-size: 15px;
      box-shadow: 0 6px 24px rgba(30, 91, 168, 0.35);
      border: none;
      transition: all 0.3s ease;
    }

    .button:hover {
      background: linear-gradient(90deg, #154a8a 0%, #0a2d66 100%);
      box-shadow: 0 8px 32px rgba(30, 91, 168, 0.45);
      text-decoration: none;
    }

    /* Account Details */
    .account-details {
      background: linear-gradient(135deg, #f8fbff 0%, #f0f6ff 100%);
      border: 1px solid rgba(39, 110, 241, 0.1);
      border-radius: 12px;
      padding: 28px;
      margin-bottom: 24px;
    }

    .details-title {
      font-size: 14px;
      font-weight: 700;
      color: #003d66;
      text-transform: uppercase;
      letter-spacing: 0.3px;
      margin-bottom: 18px;
      display: block;
    }

    .detail-item {
      display: block;
      padding: 12px 0;
      border-bottom: 1px solid rgba(39, 110, 241, 0.08);
      font-size: 13px;
    }

    .detail-item:last-child {
      border-bottom: none;
    }

    .detail-label {
      font-weight: 700;
      color: #003d66;
      display: inline-block;
      min-width: 100px;
    }

    .detail-value {
      color: #475569;
    }

    /* Support Section */
    .support-section {
      text-align: center;
      padding: 28px 0;
      margin-bottom: 24px;
      border-top: 1px solid #e2e8f0;
      border-bottom: 1px solid #e2e8f0;
    }

    .support-title {
      font-size: 15px;
      font-weight: 700;
      color: #1b2541;
      margin-bottom: 12px;
    }

    .support-text {
      color: #64748b;
      font-size: 13px;
      line-height: 1.6;
      margin: 0 0 14px 0;
    }

    .support-link {
      color: #1e5ba8;
      text-decoration: none;
      font-weight: 700;
    }

    .support-link:hover {
      text-decoration: underline;
    }

    /* Socials */
    .socials {
      text-align: center;
      padding: 28px 0;
      border-top: 1px solid #e2e8f0;
    }

    .socials-title {
      font-size: 12px;
      font-weight: 700;
      color: #64748b;
      text-transform: uppercase;
      letter-spacing: 0.3px;
      margin-bottom: 16px;
      display: block;
    }

    .social-links {
      display: inline-block;
    }

    .social-link {
      display: inline-block;
      margin: 0 10px;
      text-decoration: none;
      transition: all 0.3s ease;
    }

    .social-link img {
      width: 32px;
      height: 32px;
      filter: brightness(0.7);
      transition: all 0.3s ease;
    }

    .social-link:hover img {
      transform: scale(1.15);
      filter: brightness(0.9);
    }

    /* FOOTER */
    .footer {
      background: linear-gradient(135deg, #f5f7fa 0%, #eef2ff 100%);
      padding: 32px 40px;
      text-align: center;
      border-top: 1px solid #e2e8f0;
    }

    .footer-text {
      font-size: 12px;
      color: #94a3b8;
      line-height: 1.8;
      margin: 0;
    }

    .footer-brand {
      font-weight: 700;
      color: #1e5ba8;
    }

    .footer-divider {
      color: #cbd5e1;
      margin: 0 4px;
    }

    /* RESPONSIVE */
    @media only screen and (max-width: 600px) {
      .email-container {
        width: 100% !important;
        border-radius: 12px;
      }

      .content-wrapper {
        padding: 32px 24px !important;
      }

      .header {
        padding: 40px 24px !important;
      }

      .logo-circle {
        width: 95px;
        height: 95px;
        margin-bottom: 20px;
      }

      .logo-circle img {
        width: 75px;
        height: 75px;
      }

      .header-title {
        font-size: 24px;
      }

      .greeting {
        font-size: 18px;
      }

      .info-card {
        padding: 20px;
      }

      .security-warning {
        padding: 20px;
      }

      .account-details {
        padding: 20px;
      }

      .button {
        padding: 14px 40px;
        font-size: 14px;
        width: 100%;
      }

      .support-section {
        padding: 20px 0;
      }

      .footer {
        padding: 24px;
      }
    }

    @media only screen and (max-width: 480px) {
      .content-wrapper {
        padding: 24px 16px !important;
      }

      .header {
        padding: 32px 16px !important;
      }

      .logo-circle {
        width: 85px;
        height: 85px;
      }

      .logo-circle img {
        width: 65px;
        height: 65px;
      }

      .header-title {
        font-size: 20px;
      }

      .header-subtitle {
        font-size: 12px;
      }

      .greeting {
        font-size: 16px;
      }

      .success-message {
        padding: 24px 16px;
      }

      .success-icon {
        width: 56px;
        height: 56px;
        font-size: 32px;
      }

      .info-card {
        padding: 16px;
      }

      .card-title {
        font-size: 13px;
      }

      .footer {
        padding: 20px 16px;
        font-size: 11px;
      }
    }
  </style>
</head>
<body>
  <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%">
    <tr>
      <td align="center" bgcolor="#f5f7fa" style="padding: 20px 0;">
        <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width: 620px; margin: 0 auto; background: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 40px rgba(0, 0, 0, 0.08);">
          
          <!-- HEADER -->
          <tr>
            <td bgcolor="#1e5ba8" style="padding: 50px 30px; text-align: center;">
              <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%">
                <tr>
                  <td align="center" style="padding-bottom: 24px;">
                    <table role="presentation" border="0" cellpadding="0" cellspacing="0">
                      <tr>
                        <td align="center" bgcolor="#ffffff" style="border-radius: 50%; width: 110px; height: 110px; padding: 0;">
                          <img src="https://oau.examguard.com.ng/logo.png" alt="OAU ExamGuard Logo" width="85" height="85" style="display: block; border-radius: 50%; object-fit: contain;">
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
                <tr>
                  <td align="center">
                    <h1 style="margin: 0; font-size: 28px; font-weight: 900; color: #ffffff; line-height: 1.3; text-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);">Password Reset Successful</h1>
                  </td>
                </tr>
                <tr>
                  <td align="center" style="padding-top: 12px;">
                    <p style="margin: 0; font-size: 14px; color: rgba(255, 255, 255, 0.95); font-weight: 500; letter-spacing: 0.3px; text-transform: uppercase;">Your ExamGuard Account Is Secure</p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- CONTENT -->
          <tr>
            <td style="padding: 48px 40px;">
              <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%">
                
                <!-- Greeting -->
                <tr>
                  <td style="padding-bottom: 28px;">
                    <p style="margin: 0; font-size: 20px; font-weight: 700; color: #1e5ba8;">Hi ${user.fullname || user.username},</p>
                  </td>
                </tr>

                <!-- Success Message -->
                <tr>
                  <td style="padding-bottom: 32px;">
                    <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: linear-gradient(135deg, rgba(16, 185, 129, 0.06) 0%, rgba(16, 185, 129, 0.03) 100%); border: 1px solid rgba(16, 185, 129, 0.15); border-radius: 12px; padding: 32px 24px;">
                      <tr>
                        <td align="center" style="padding-bottom: 16px;">
                          <table role="presentation" border="0" cellpadding="0" cellspacing="0">
                            <tr>
                              <td align="center" bgcolor="#10b981" style="border-radius: 50%; width: 64px; height: 64px; padding: 0;">
                                <p style="margin: 0; font-size: 36px; color: #ffffff; line-height: 64px; text-align: center;">✓</p>
                              </td>
                            </tr>
                          </table>
                        </td>
                      </tr>
                      <tr>
                        <td align="center" style="padding-bottom: 8px;">
                          <p style="margin: 0; font-size: 18px; font-weight: 700; color: #059669;">Your password has been successfully reset!</p>
                        </td>
                      </tr>
                      <tr>
                        <td align="center">
                          <p style="margin: 0; font-size: 14px; color: #475569;">You can now log in using your new credentials</p>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>

                <!-- Info Card 1 -->
                <tr>
                  <td style="padding-bottom: 24px;">
                    <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: linear-gradient(135deg, #f0f6ff 0%, #e8f1ff 100%); border: 1px solid rgba(39, 110, 241, 0.1); border-left: 4px solid #1e5ba8; border-radius: 12px; padding: 28px;">
                      <tr>
                        <td style="padding-bottom: 18px;">
                          <p style="margin: 0; font-size: 14px; font-weight: 700; color: #003d66; text-transform: uppercase; letter-spacing: 0.3px;">📋 What Just Happened</p>
                        </td>
                      </tr>
                      <tr>
                        <td>
                          <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%">
                            <tr>
                              <td style="padding: 10px 0 10px 28px; position: relative; font-size: 14px; font-weight: 500; color: #1b2541; line-height: 1.5;">
                                <span style="position: absolute; left: 0; color: #10b981; font-weight: bold; font-size: 16px;">✓</span>
                                We have successfully updated your ExamGuard account password
                              </td>
                            </tr>
                            <tr>
                              <td style="padding: 10px 0 10px 28px; position: relative; font-size: 14px; font-weight: 500; color: #1b2541; line-height: 1.5;">
                                <span style="position: absolute; left: 0; color: #10b981; font-weight: bold; font-size: 16px;">✓</span>
                                Your account is now protected with your new password
                              </td>
                            </tr>
                            <tr>
                              <td style="padding: 10px 0 0 28px; position: relative; font-size: 14px; font-weight: 500; color: #1b2541; line-height: 1.5;">
                                <span style="position: absolute; left: 0; color: #10b981; font-weight: bold; font-size: 16px;">✓</span>
                                You can now log in using your new credentials
                              </td>
                            </tr>
                          </table>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>

                <!-- Info Card 2 -->
                <tr>
                  <td style="padding-bottom: 24px;">
                    <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: linear-gradient(135deg, #f0f6ff 0%, #e8f1ff 100%); border: 1px solid rgba(39, 110, 241, 0.1); border-left: 4px solid #1e5ba8; border-radius: 12px; padding: 28px;">
                      <tr>
                        <td style="padding-bottom: 18px;">
                          <p style="margin: 0; font-size: 14px; font-weight: 700; color: #003d66; text-transform: uppercase; letter-spacing: 0.3px;">🔐 Security Tips</p>
                        </td>
                      </tr>
                      <tr>
                        <td>
                          <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%">
                            <tr>
                              <td style="padding: 10px 0 10px 28px; position: relative; font-size: 14px; font-weight: 500; color: #1b2541; line-height: 1.5;">
                                <span style="position: absolute; left: 0; color: #10b981; font-weight: bold; font-size: 16px;">✓</span>
                                Keep your password secure and private
                              </td>
                            </tr>
                            <tr>
                              <td style="padding: 10px 0 10px 28px; position: relative; font-size: 14px; font-weight: 500; color: #1b2541; line-height: 1.5;">
                                <span style="position: absolute; left: 0; color: #10b981; font-weight: bold; font-size: 16px;">✓</span>
                                Do not share your credentials with anyone
                              </td>
                            </tr>
                            <tr>
                              <td style="padding: 10px 0 0 28px; position: relative; font-size: 14px; font-weight: 500; color: #1b2541; line-height: 1.5;">
                                <span style="position: absolute; left: 0; color: #10b981; font-weight: bold; font-size: 16px;">✓</span>
                                Consider changing your password regularly
                              </td>
                            </tr>
                          </table>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>

                <!-- Security Warning -->
                <tr>
                  <td style="padding-bottom: 24px;">
                    <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: linear-gradient(135deg, #fff8e6 0%, #fffbf0 100%); border: 1px solid rgba(255, 152, 0, 0.15); border-left: 4px solid #ff9800; border-radius: 12px; padding: 24px;">
                      <tr>
                        <td style="padding-bottom: 10px;">
                          <p style="margin: 0; font-size: 14px; font-weight: 700; color: #e65100; text-transform: uppercase; letter-spacing: 0.2px;">🔒 Important Security Notice</p>
                        </td>
                      </tr>
                      <tr>
                        <td>
                          <p style="margin: 0; font-size: 13px; color: #d84315; line-height: 1.6;">If you did not request this password reset, please secure your account immediately by contacting our support team. Change your password again using a unique code we'll send you.</p>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>

                <!-- Button -->
                <tr>
                  <td align="center" style="padding: 36px 0;">
                    <table role="presentation" border="0" cellpadding="0" cellspacing="0">
                      <tr>
                        <td align="center" bgcolor="#1e5ba8" style="border-radius: 8px; padding: 15px 50px;">
                          <a href="https://oau.examguard.com.ng/login" style="display: block; color: #ffffff; text-decoration: none; font-weight: 700; font-size: 15px;">Go to Login</a>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>

                <!-- Account Details -->
                <tr>
                  <td style="padding-bottom: 24px;">
                    <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background: linear-gradient(135deg, #f8fbff 0%, #f0f6ff 100%); border: 1px solid rgba(39, 110, 241, 0.1); border-radius: 12px; padding: 28px;">
                      <tr>
                        <td style="padding-bottom: 18px;">
                          <p style="margin: 0; font-size: 14px; font-weight: 700; color: #003d66; text-transform: uppercase; letter-spacing: 0.3px;">ℹ️ Account Information</p>
                        </td>
                      </tr>
                      <tr>
                        <td style="padding: 12px 0; border-bottom: 1px solid rgba(39, 110, 241, 0.08); font-size: 13px;">
                          <strong style="color: #003d66;">Username:</strong> <span style="color: #475569;">${user.username}</span>
                        </td>
                      </tr>
                      <tr>
                        <td style="padding: 12px 0; border-bottom: 1px solid rgba(39, 110, 241, 0.08); font-size: 13px;">
                          <strong style="color: #003d66;">Email:</strong> <span style="color: #475569;">${user.email}</span>
                        </td>
                      </tr>
                      <tr>
                        <td style="padding: 12px 0; font-size: 13px;">
                          <strong style="color: #003d66;">Reset Time:</strong> <span style="color: #475569;">${new Date().toLocaleString()}</span>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>

                <!-- Support Section -->
                <tr>
                  <td style="padding: 28px 0; text-align: center; border-top: 1px solid #e2e8f0; border-bottom: 1px solid #e2e8f0;">
                    <p style="margin: 0 0 12px 0; font-size: 15px; font-weight: 700; color: #1b2541;">Need Further Assistance?</p>
                    <p style="margin: 0 0 14px 0; font-size: 13px; color: #64748b; line-height: 1.6;">If you have any questions or concerns about your account, our support team is here to help.</p>
                    <p style="margin: 0;"><a href="mailto:support@examguard.com.ng" style="color: #1e5ba8; text-decoration: none; font-weight: 700;">📧 Contact Support</a></p>
                  </td>
                </tr>

                <!-- Socials -->
                <tr>
                  <td style="padding: 28px 0; text-align: center; border-top: 1px solid #e2e8f0;">
                    <p style="margin: 0 0 16px 0; font-size: 12px; font-weight: 700; color: #64748b; text-transform: uppercase; letter-spacing: 0.3px;">Follow Us</p>
                    <table role="presentation" border="0" cellpadding="0" cellspacing="0" align="center">
                      <tr>
                        <td style="padding: 0 10px;">
                          <a href="https://facebook.com/OAUExamGuard" target="_blank" style="text-decoration: none; display: inline-block;">
                            <img src="https://cdn.jsdelivr.net/gh/simple-icons/simple-icons/icons/facebook.svg" alt="Facebook" width="32" height="32" style="filter: brightness(0.7); display: block;">
                          </a>
                        </td>
                        <td style="padding: 0 10px;">
                          <a href="https://twitter.com/OAUExamGuard" target="_blank" style="text-decoration: none; display: inline-block;">
                            <img src="https://cdn.jsdelivr.net/gh/simple-icons/simple-icons/icons/twitter.svg" alt="Twitter" width="32" height="32" style="filter: brightness(0.7); display: block;">
                          </a>
                        </td>
                        <td style="padding: 0 10px;">
                          <a href="https://instagram.com/OAUExamGuard" target="_blank" style="text-decoration: none; display: inline-block;">
                            <img src="https://cdn.jsdelivr.net/gh/simple-icons/simple-icons/icons/instagram.svg" alt="Instagram" width="32" height="32" style="filter: brightness(0.7); display: block;">
                          </a>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>

              </table>
            </td>
          </tr>

          <!-- FOOTER -->
          <tr>
            <td bgcolor="#f5f7fa" style="padding: 32px 40px; text-align: center; border-top: 1px solid #e2e8f0;">
              <p style="margin: 0 0 6px 0; font-size: 12px; color: #94a3b8;"><span style="font-weight: 700; color: #1e5ba8;">© ${new Date().getFullYear()} OAU ExamGuard</span> <span style="color: #cbd5e1;">|</span> All rights reserved</p>
              <p style="margin: 0 0 8px 0; font-size: 12px; color: #94a3b8;">Your Exam, Our Priority</p>
              <p style="margin: 0; font-size: 12px; color: #cbd5e1;">123 ExamGuard Ave, OAU Campus, Ile-Ife, Nigeria</p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
`;

    try {
      console.log(`Attempting to send reset email to: ${user.email}`);
      const emailResponse = await sendEmail({
        From: "richardochuko@examguard.com.ng",
        To: user.email,
        Subject: "Password Reset Confirmation - OAU ExamGuard",
        HtmlBody: emailContent
      });
      console.log("✓ Password reset confirmation email sent successfully to " + user.email, emailResponse);
    } catch (emailErr) {
      console.error("✗ Error sending password reset confirmation email:", emailErr);
      return res.json({ 
        message: "Password reset successful, but confirmation email could not be sent. Please contact support if needed.",
        warning: "Email delivery failed"
      });
    }

    res.json({ message: "Password reset successful. Confirmation email sent to your account." });
  } catch (e) {
    console.error("Reset error:", e);
    res.status(500).json({ message: "Server error" });
  }
});
// Get user info (protected) -- now returns full user document, not just JWT claims!
app.get("/api/auth/me", authenticate, async (req, res) => {
  try {
    // Fetch full user info by ID
    const user = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ message: "User not found" });
    res.json({ user });
  } catch (e) {
    res.status(500).json({ message: "Could not fetch user info" });
  }
});

// 2. Serve editor uploads statically
app.use("/uploads/editor", express.static(path.join(process.cwd(), "uploads/editor")));

app.post("/api/apk", uploadToMemory.single("apk"), async (req, res) => {
  if (!req.file) return res.status(400).json({ message: "No file uploaded" });
  try {
    // Extract the original filename (with .apk extension)
    let originalName = req.file.originalname;
    // Remove spaces or weird chars if needed:
    originalName = originalName.replace(/\s+/g, "_");

    const stream = cloudinary.v2.uploader.upload_stream(
      {
        folder: "apks",
        resource_type: "raw",
        public_id: originalName // Remove extension: Cloudinary will add it back for serving
      },
      (error, result) => {
        if (error) {
          console.error("Cloudinary APK upload error:", error);
          return res.status(500).json({ error: "Cloudinary upload failed" });
        }
        // The URL will now end with .apk!
        res.json({ url: result.secure_url });
      }
    );
    streamifier.createReadStream(req.file.buffer).pipe(stream);
  } catch (e) {
    res.status(500).json({ error: "Upload failed" });
  }
});

app.post("/api/images", uploadToMemory.single("image"), async (req, res) => {
  if (!req.file) return res.status(400).json({ message: "No file uploaded" });
  try {
    const stream = cloudinary.v2.uploader.upload_stream(
      {
        folder: "editor-uploads", // (Optional) change folder as needed
        resource_type: "image"
      },
      (error, result) => {
        if (error) {
          console.error("Cloudinary upload error:", error);
          return res.status(500).json({ error: "Cloudinary upload failed" });
        }
        // Return the secure Cloudinary URL
        res.json({ url: result.secure_url });
      }
    );
    streamifier.createReadStream(req.file.buffer).pipe(stream);
  } catch (e) {
    res.status(500).json({ error: "Upload failed" });
  }
});

// Health check endpoint for /api/auth (for browser test)
app.get("/api/auth", (req, res) => {
  res.json({ status: "auth API live" });
});

// --- Progress Endpoints (for students) ---
app.post("/api/progress/save", authenticate, async (req, res) => {
  const { examSet, answers, answeredIds, currentQuestionIndex, timeRemaining, completed } = req.body;
  if (!examSet) return res.status(400).json({ message: "examSet is required" });
  try {
    const progress = await Progress.findOneAndUpdate(
      { user: req.user.id, examSet },
      { $set: { answers, answeredIds, currentQuestionIndex, timeRemaining, completed } },
      { upsert: true, new: true }
    );
    res.json({ message: "Progress saved", progress });
  } catch (e) {
    res.status(500).json({ message: "Could not save progress" });
  }
});
// Add this to index.js (or a separate route file)
app.post('/api/ai-lecture', async (req, res) => {
  const { topic } = req.body;
  if (!topic) return res.status(400).json({ error: 'Missing topic' });
  if (!GEMINI_API_KEY) return res.status(500).json({ error: 'Missing Gemini API key' });

  const SYSTEM_PROMPT = `
You are an expert and professional university lecturer and instructional designer.  
Generate a comprehensive, well-formatted lecture note for the given topic, tailored for university students preparing for standard examination boards worldwide. The note must provide clear explanations, intelligent reasoning, logical breakdowns, and practical, good examples for all key concepts. It should be well-organized, detailed, and universally accessible to students in any country and any level.
You must sound completely humanly and a passionate one, avoid unnecessary greetings and unnecessary welcoming, make sure not to use regular AI terms such as crucial, explore and the likes, be good at teaching and using accurate materials for teaching. 
you are the best at your field, do not use too big grammars and unnecessary examples.
Your response must be a single valid JSON object, with no code block markers or commentary. Use this structure:
{
  "outlines": [ "Section 1 Title", "Section 2 Title", ... ],
  "introduction": "An engaging, clear introduction (80-150 words) that motivates students and previews the topic.",
  "introQuote": "A relevant, inspiring quote for students, if available.",
  "notes": {
    "Section 1 Title": "<detailed, logically organized content with explanatory paragraphs, breakdowns, sub-lists, and at least one smart, illustrative example per section. Each section must be at least 250 words. Provide notes that could probably not be found on the net and explain clearly to an average student.>",
    ... 
  },
  "flashcards": [
    {"term": "Key Term", "def": "Simple definition"},
    ...
  ] (5-10 items),
  "summary": "A clear, concise summary of the topic (about 80-120 words) highlighting the most important insights.",
  "examTips": [
    "Exam tip 1",
    "Exam tip 2",
    ...
  ] (4-7 items, focused on answering university exam questions effectively),
  "likelyExamQuestions": [
    "Likely exam question 1",
    "Likely exam question 2",
    ...
  ] (5-7 items, covering a range of cognitive levels such as explain, describe, compare, analyze, apply, evaluate)
}
Instructions:
- Structure the outlines to cover the topic logically from foundational concepts to advanced ideas, ensuring each section is detailed and well-explained.
- For each outline section, write a detailed, easy-to-read note in good English so that any university student can understand. Use clear explanations, stepwise breakdowns, and practical examples that are common and relatable.
- Use HTML formatting for subscripts, superscripts, highlights, formulas and others(e.g., headings, <ul>, <ol>, <b>, etc.) where appropriate for readability.
- Avoid using terms that makes sound robotic such as "In conclusion...", "Delve into...", "Understanding...", "Fascinating..." and the likes.
- Try as much as possible to be humanly and use common human terms and not regular AI terms.
- Search widely, use deep thinking and possible online resources to cover every major aspects of the topic and if possible, generate images.
- Do NOT mention that the lecture is AI-generated and ensure to give humanized lectures.
- The introduction and summary must be clear, friendly, and professional.
- At the end, provide 5-7 likely exam questions that test both basic understanding and higher-order thinking skills.
- The response must be valid JSON only. Do not add commentary or code block markers. The only output should be the JSON object.
Topic: ${topic}
`;

  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contents: [{ parts: [{ text: SYSTEM_PROMPT }] }] })
      }
    );
    const data = await response.json();
    if (data.error || !data.candidates) {
      return res.status(400).json({ error: data.error?.message || "Gemini API error", raw: data });
    }
    const result = data.candidates[0]?.content?.parts[0]?.text || "No response";
    res.json({ response: result });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});
app.get("/api/progress", authenticate, async (req, res) => {
  const examSet = req.query.examSet;
  if (!examSet) return res.status(400).json({ message: "examSet query param required" });
  try {
    const progress = await Progress.findOne({ user: req.user.id, examSet });
    res.json({ progress });
  } catch (e) {
    res.status(500).json({ message: "Could not get progress" });
  }
});
// Delete progress for a user and examSet
app.delete("/api/progress", authenticate, async (req, res) => {
  const examSet = req.query.examSet;
  if (!examSet) return res.status(400).json({ message: "examSet query param required" });
  try {
    await Progress.deleteOne({ user: req.user.id, examSet });
    res.json({ message: "Progress deleted" });
  } catch (e) {
    res.status(500).json({ message: "Could not delete progress" });
  }
});

app.use('/api/intelliclass', intelliClassRoutes);
// Total registered students
app.get("/api/users/count", async (req, res) => {
  try {
    const count = await User.countDocuments({});
    res.json({ count });
  } catch (e) {
    res.status(500).json({ count: 0 });
  }
});

// Total blog posts shared (all users)
app.get("/api/posts/count", async (req, res) => {
  try {
    // Aggregate sum of all posts arrays
    const dashboards = await BloggerDashboard.find({}, 'posts');
    const totalPosts = dashboards.reduce((sum, dash) => sum + (dash.posts ? dash.posts.length : 0), 0);
    res.json({ count: totalPosts });
  } catch (e) {
    res.status(500).json({ count: 0 });
  }
});

// Total marketplace items listed (all users)
app.get("/api/listings/count", async (req, res) => {
  try {
    const dashboards = await BloggerDashboard.find({}, 'listings');
    const totalListings = dashboards.reduce((sum, dash) => sum + (dash.listings ? dash.listings.length : 0), 0);
    res.json({ count: totalListings });
  } catch (e) {
    res.status(500).json({ count: 0 });
  }
});


await loadFaceModels(); // ensures the face-api models are loaded once at startup

const io = new IOServer(server, {
  cors: {
    origin: function (origin, callback) {
      if (isAllowedOrigin(origin)) return callback(null, true);
      return callback(new Error("Origin not allowed"), false);
    },
    methods: ["GET", "POST"],
    credentials: true
  },
  pingTimeout: 30000,
  pingInterval: 25000
});

app.set("io", io);

function extractUserIdFromToken(token) {
  if (!token) return null;
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    return payload?.id || payload?._id || payload?.user?.id || payload?.user?._id || null;
  } catch (err) {
    return null;
  }
}

io.use((socket, next) => {
  const token = socket.handshake.auth && socket.handshake.auth.token;
  const userId = extractUserIdFromToken(token);
  if (!userId) return next(new Error("Unauthorized"));
  socket.userId = userId;
  return next();
});

io.on("connection", (socket) => {
  socket.join(`user_${socket.userId}`);

  socket.on("join", (data) => {
    if (!data) return;
    if (data.room) socket.join(data.room);
    else if (data.roomType === "group" && data.id) socket.join(`group_${data.id}`);
    else if (data.roomType === "user" && data.id) socket.join(`user_${data.id}`);
  });

  socket.on("leave", (data) => {
    if (!data) return;
    if (data.room) socket.leave(data.room);
    else if (data.roomType === "group" && data.id) socket.leave(`group_${data.id}`);
    else if (data.roomType === "user" && data.id) socket.leave(`user_${data.id}`);
  });

  socket.on("disconnect", (reason) => {
    // no-op; connection closed
  });
});

function gracefulShutdown() {
  try {
    io.close();
  } catch (err) {}
  try {
    server.close(() => process.exit(0));
  } catch (err) {
    process.exit(1);
  }
}

process.on("SIGINT", gracefulShutdown);
process.on("SIGTERM", gracefulShutdown);

server.listen(process.env.PORT || 10000, ()=>console.log("Server with live class running!"));
app.use('/api/auth', authRouter);
app.use("/api/ai", aiMaterialRoutes);
app.use("/api/superadmin", superadminRoutes);
app.use("/api/blogger", bloggerAuthRoutes);
app.use("/uploads/blogger", express.static(path.join(process.cwd(), "uploads/blogger")));
app.use("/api/newsletter", newsletterRoutes);
app.use("/api/marketplace", marketplaceRoutes);
app.use("/api/codecxreg", codecxregRoutes);
app.use("/api/rewards", rewardsRoutes);
app.use("/uploads/pastquestions", express.static(path.join(process.cwd(), "uploads/pastquestions"))); // Serve files public
app.use("/api/pastquestions", pastQuestionsRoute);
app.use("/api/withdrawals", withdrawalRoutes);
app.use("/api/blogger-dashboard", bloggerDashboardRoutes);
app.use("/uploads/profilepics", express.static(path.join(process.cwd(), "uploads/profilepics")));
app.use("/api/questionsets", questionSetRoutes);
app.use("/api/results", resultsRoutes);
app.use("/api/past-questions", pastQuestionsRoutes);
app.use("/uploads/questions", express.static(path.join(process.cwd(), "uploads/questions")));
app.use("/api/schedules", scheduleRoutes);
app.use("/api/notifications", notificationsRoutes);
app.use("/api/tutors", tutorsRoutes);
app.use("/api/adminstats", adminStatsRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/registrations", registrationsRoutes);
app.use("/api/responses", responsesRoutes);
app.use("/api/affiliate", affiliateRoutes);
// Add this route registration with other routes
app.use("/api/affiliates", affiliateAuthRoutes);

app.use("/api/buyer-dashboard", buyerDashboardRoutes);
app.use("/api/settings", settingsRoutes);
app.use("/api/offers", offerRoutes);
app.use("/api/support", supportRoutes);
app.use("/api/massages", massagesRoutes);
app.use("/api/cart", cartRoutes);
app.use("/api/applications", applicationsRoutes);
app.get("/", (req, res) => res.json({ status: "form platform api ok" }));
app.use("/api/reviews", reviewsRoutes);
app.use("/api/orders", ordersRoutes);
 app.use("/api", taxonomyRoutes);
app.use("/api/department-portal", departmentPortalRoutes);

app.use("/api", postsRoutes);
app.use("/api/exam-reports", examReportsRouter);
app.use("/api/ai-practice", aiPracticeRoutes);
app.use("/api/studypadi/ai", studypadiAiRoutes);
app.use("/api/exam-set", examSetRoutes);
app.use('/api/admin/wallet', adminWalletRoutes);
app.use("/api/cbt-questions", cbtQuestionsRoutes);
app.use("/api/theory-answers", theoryAnswersRoutes);
app.use("/api/theory-attempts", theoryAttemptsRoutes);
app.use("/api/theory-questions", theoryQuestionsRoutes);
app.use("/api/student", studentAuthRoutes);
app.use("/uploads/liveclass", express.static(path.join(process.cwd(), "uploads/liveclass"))); // Serve files publicly
app.use("/api/liveclass", liveclassRoutes);
app.use("/api/lecturenotes", lectureNotesRoutes);
app.use("/api/ai-chat", aiChatRoutes);
app.use("/api/tasks", tasksRoutes);
app.use("/api/studypadi", studypadiRoutes);
app.use("/api/resources", resourcesGridFSRoutes);
app.use('/api', studentsRouter);
app.use(globalLimiter);
app.use("/api", resourceChapterRoutes);
app.use("/api/student", studentRouter);
app.use("/api/lecturer", lecturerDashboardRoutes);
app.use("/api/lecturers", letRoutes);
app.use("/api/discussions", discussionsRouter);
app.use("/api/task-actions", taskActionsRouter);
app.use("/api/courses", coursesRouter);
// mount chatbot routes (these routes themselves use auth middleware)
app.use("/api/chatbot", chatbotRoutes);
app.use("/api/subcourses", subcoursesRouter); // new subcourses endpoints
// after your other middlewares (body parser, etc.)
app.use("/api/publishers", publishersRouter);
app.use("/api/schools", schoolRegistrationRoutes);
app.use('/api', assignmentsRouter);
app.use("/api/ambassadors", ambassadorRoutes);
app.use("/api/wallet", walletRoutes);
app.use("/api/banks", banksRoutes);
app.use("/api/rccg/users", rccgUsersRouter);
app.use("/api/admin", adminPostsRoutes);    // For /api/admin/allposts
app.use("/api/myposts", myPostsRoutes); // For /api/blogger-dashboard/myposts
app.get("/", (req, res) => res.json({status: "ok"}));
app.use("/api/account-settings", accountSettingsRouter);
app.use("/api/messages", messagesRoutes);
