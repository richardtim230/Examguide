import express from "express";
import requireAccountActivation from "../middleware/requireAccountActivation.js";
import mongoose from "mongoose";
import Department from "../models/Department.js";
import Faculty from "../models/Faculty.js";
import DepartmentContent from "../models/DepartmentContent.js";
import ExamSet from "../models/ExamSet.js";
import Course from "../models/Course.js";
import Resource from "../models/Resource.js";
import LectureNote from "../models/LectureNote.js";
import PastQuestion from "../models/PastQuestion.js";
import User from "../models/User.js";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import { sendEmail } from "../services/emailService.js";
import authMiddleware from "../middleware/auth.js";
import { authenticate, optionalAuth } from "../middleware/authenticate.js";
import { resourceUpload } from "../middleware/upload.js";
import { DepartmentWallet, DepartmentWalletTransaction, DepartmentWalletWithdrawal } from "../models/DepartmentWallet.js";
import { WalletTransaction } from "./wallet.js";

const router = express.Router();

// Older departments were created before the portal's published flag existed.
// Treat a missing flag as published, while continuing to hide departments
// that an administrator has explicitly set to published: false.
const publicDepartmentFilter = {
  $or: [{ published: true }, { published: { $exists: false } }]
};
const idOf = user => String(user?._id || user?.id || "");
const globalAdmin = user => ["admin", "superadmin", "global_admin", "super_admin"].includes(String(user?.role || "").toLowerCase().replace(/[ -]+/g, "_"));
const clean = value => String(value ?? "").trim();
const slugify = value => clean(value).toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 63).replace(/-+$/g, "");

async function getDepartment(ref) {
  if (mongoose.Types.ObjectId.isValid(String(ref))) return Department.findById(ref);
  return Department.findOne({ slug: slugify(ref) });
}
async function membership(req, department, allowed = []) {
  if (!req.user || !department) return false;
  if (globalAdmin(req.user)) return true;
  const entry = department.staff.find(item => idOf(item.user) === idOf(req.user));
  return Boolean(entry && (!allowed.length || allowed.includes(entry.role)));
}
function requireAuth(req, res, next) { return authMiddleware(req, res, next); }

const DEPARTMENT_ACTIVATION_FEE_NAIRA = 10000;
const DEPARTMENT_ACTIVATION_FEE_KOBO = DEPARTMENT_ACTIVATION_FEE_NAIRA * 100;
const departmentIsActivated = department => Boolean(department?.activationFeePaid || department?.activationFeePaidAt);

function activationRequiredResponse(res, department) {
  return res.status(402).json({
    success: false,
    code: "DEPARTMENT_ACTIVATION_REQUIRED",
    activationRequired: true,
    fee: DEPARTMENT_ACTIVATION_FEE_NAIRA,
    currency: "NGN",
    department: { _id: String(department?._id || ""), name: department?.name || "", slug: department?.slug || "" },
    message: "Activate this department with the one-time ₦10,000 fee to access its wallet and add staff."
  });
}

async function requireDepartmentActivation(req, res, next) {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (globalAdmin(req.user)) return next();
    if (!(await membership(req, department, ["department_admin"]))) return next();
    if (!departmentIsActivated(department)) return activationRequiredResponse(res, department);
    req.department = department;
    return next();
  } catch (error) {
    return res.status(500).json({ success: false, message: "Unable to verify department activation" });
  }
}

// Resolve a department website from its requested subdomain. The frontend is
// hosted on the wildcard domain and calls the central API with its browser host.
// Only a single DNS label directly below the configured base domain is accepted.
const BASE_DOMAIN = String(process.env.DEPARTMENT_BASE_DOMAIN || "examguard.com.ng")
  .toLowerCase().replace(/^\.+|\.+$/g, "");
const RESERVED_SUBDOMAINS = new Set(["www", "api", "admin", "mail", "ftp", "cdn", "static", "app"]);
function departmentSlugFromHostname(value) {
  const hostname = clean(value).toLowerCase().split(":")[0].replace(/\.$/, "");
  const suffix = `.${BASE_DOMAIN}`;
  if (!hostname.endsWith(suffix)) return null;
  const label = hostname.slice(0, -suffix.length);
  if (!label || label.includes(".") || RESERVED_SUBDOMAINS.has(label)) return null;
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) return null;
  return label;
}
function attachDepartmentDomain(department) {
  if (!department) return department;
  const value = typeof department.toObject === "function" ? department.toObject() : department;
  value.domain = `${value.slug}.${BASE_DOMAIN}`;
  value.url = `https://${value.domain}`;
  return value;
}

// The API is hosted separately from the department website, so the browser
// supplies window.location.hostname. This endpoint validates the base domain
// before looking up a published department.
router.get("/resolve-host", async (req, res) => {
  try {
    const slug = departmentSlugFromHostname(req.query.hostname);
    if (!slug) return res.status(400).json({ success: false, message: `Use a department subdomain under ${BASE_DOMAIN}` });
    const department = await Department.findOne({ slug, ...publicDepartmentFilter })
      .populate("faculty", "name")
      .populate("institution", "name abbreviation slug")
      .select("name slug faculty institution subtitle description welcomeMessage logo backgroundImage accentColor contactEmail contactPhone website socialLinks courses executives announcements published")
      .lean();
    if (!department) return res.status(404).json({ success: false, message: "No published department is configured for this subdomain" });
    department.domain = `${department.slug}.${BASE_DOMAIN}`;
    department.url = `https://${department.domain}`;
    department.announcements = (department.announcements || []).filter(item => item.published)
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || new Date(b.createdAt) - new Date(a.createdAt));
    res.json({ success: true, department });
  } catch (error) {
    res.status(500).json({ success: false, message: "Unable to resolve department website" });
  }
});

router.get("/resolve-host/content", async (req, res) => {
  try {
    const slug = departmentSlugFromHostname(req.query.hostname);
    if (!slug) return res.status(400).json({ success: false, message: `Use a department subdomain under ${BASE_DOMAIN}` });
    const department = await Department.findOne({ slug, ...publicDepartmentFilter }).select("_id").lean();
    if (!department) return res.status(404).json({ success: false, message: "Department website not found" });
    const filter = { departmentId: department._id, published: true };
    if (req.query.type) filter.type = req.query.type;
    const [items, exams, courses, resources, notes, pastQuestions] = await Promise.all([
      DepartmentContent.find(filter).sort({ createdAt: -1 }).limit(100).lean(),
      ExamSet.find({ departmentId: department._id }).select("title subject accessCode duration examType examCategory academicLevel createdAt").sort({ createdAt: -1 }).lean(),
      Course.find({ departmentId: department._id, published: true }).select("title slug courseCode description level semester academicYear creditUnits topics imageUrl cover createdAt").sort({ level: 1, semester: 1, title: 1 }).lean(),
      Resource.find({ departmentId: department._id }).select("title description type course link fileId fileUrl fileName fileMime fileSize downloads createdAt").sort({ createdAt: -1 }).limit(100).lean(),
      LectureNote.find({ departmentId: department._id }).select("title course content author createdAt updatedAt").sort({ createdAt: -1 }).limit(100).lean(),
      PastQuestion.find({ departmentId: department._id }).select("course title year type description fileUrl mimetype createdAt").sort({ createdAt: -1 }).limit(100).lean()
    ]);
    res.json({ success: true, content: items, examinations: exams, courses, resources, lectureNotes: notes, pastQuestions });
  } catch (error) {
    res.status(500).json({ success: false, message: "Unable to load department content" });
  }
});

// Public directory: published departments only.
router.get("/", async (req, res) => {
  try {
    const filter = { ...publicDepartmentFilter };
    if (req.query.faculty && mongoose.Types.ObjectId.isValid(String(req.query.faculty))) filter.faculty = req.query.faculty;
    const departments = await Department.find(filter).populate("faculty", "name").populate("institution", "name abbreviation slug")
      .select("name slug institution subtitle description logo backgroundImage accentColor faculty courses")
      .sort({ name: 1 }).lean();
    res.json({ success: true, departments: departments.map(item => ({ ...item, domain: `${item.slug}.${BASE_DOMAIN}`, url: `https://${item.slug}.${BASE_DOMAIN}` })) });
  } catch (error) { res.status(500).json({ success: false, message: "Unable to load department directory" }); }
});

// Public department website data.
router.get("/:slug", async (req, res) => {
  try {
    const department = await Department.findOne({ slug: slugify(req.params.slug), ...publicDepartmentFilter })
      .populate("faculty", "name")
      .populate("institution", "name abbreviation slug")
      .select("name slug faculty institution subtitle description welcomeMessage logo backgroundImage accentColor contactEmail contactPhone website socialLinks courses executives announcements published")
      .lean();
    if (!department) return res.status(404).json({ success: false, message: "Department website not found" });
    department.domain = `${department.slug}.${BASE_DOMAIN}`;
    department.url = `https://${department.domain}`;
    department.announcements = (department.announcements || []).filter(item => item.published)
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || new Date(b.createdAt) - new Date(a.createdAt));
    res.json({ success: true, department });
  } catch (error) { res.status(500).json({ success: false, message: "Unable to load department website" }); }
});

// Public academic content feed, filtered strictly to one department.
router.get("/:slug/content", async (req, res) => {
  try {
    const department = await Department.findOne({ slug: slugify(req.params.slug), ...publicDepartmentFilter }).select("_id").lean();
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    const filter = { departmentId: department._id, published: true };
    if (req.query.type) filter.type = req.query.type;
    const [items, exams, courses, resources, notes, pastQuestions] = await Promise.all([
      DepartmentContent.find(filter).sort({ createdAt: -1 }).limit(100).lean(),
      ExamSet.find({ departmentId: department._id }).select("title subject accessCode duration examType examCategory academicLevel createdAt").sort({ createdAt: -1 }).lean(),
      Course.find({ departmentId: department._id, published: true }).select("title slug courseCode description level semester academicYear creditUnits topics imageUrl cover createdAt").sort({ level: 1, semester: 1, title: 1 }).lean(),
      Resource.find({ departmentId: department._id }).select("title description type course link fileId fileUrl fileName fileMime fileSize downloads createdAt").sort({ createdAt: -1 }).limit(100).lean(),
      LectureNote.find({ departmentId: department._id }).select("title course content author createdAt updatedAt").sort({ createdAt: -1 }).limit(100).lean(),
      PastQuestion.find({ departmentId: department._id }).select("course title year type description fileUrl mimetype createdAt").sort({ createdAt: -1 }).limit(100).lean()
    ]);
    res.json({ success: true, content: items, examinations: exams, courses, resources, lectureNotes: notes, pastQuestions });
  } catch (error) { res.status(500).json({ success: false, message: "Unable to load department content" }); }
});

// Authenticated dashboard overview; department staff can only see their own site.
router.get("/:slug/dashboard", requireAuth, async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });

    // The dashboard response is consumed by the department admin frontend.
    // Populate the linked institution here as well as on the public endpoints;
    // otherwise Mongoose returns only the institution ObjectId and the UI falls
    // back to the generic label "Institution".
    await Promise.all([
      department.populate("institution", "name abbreviation slug"),
      department.populate("faculty", "name"),
      department.populate("staff.user", "fullname username studentId email role active status")
    ]);

    if (!(await membership(req, department))) return res.status(403).json({ success: false, message: "You are not assigned to this department" });
    const [contentCount, examCount, courseCount] = await Promise.all([
      DepartmentContent.countDocuments({ departmentId: department._id }),
      ExamSet.countDocuments({ departmentId: department._id }),
      Course.countDocuments({ departmentId: department._id })
    ]);
    const staffRole = department.staff.find(s => idOf(s.user) === idOf(req.user))?.role || (globalAdmin(req.user) ? "global_admin" : "");
    res.json({ success: true, department, activation: { required: !departmentIsActivated(department), paid: departmentIsActivated(department), fee: DEPARTMENT_ACTIVATION_FEE_NAIRA, status: department.activationFeePaymentStatus || (departmentIsActivated(department) ? "paid" : "unpaid") }, permissions: { role: staffRole }, stats: { content: contentCount, examinations: examCount, courses: courseCount, announcements: department.announcements.length } });
  } catch (error) { res.status(500).json({ success: false, message: "Unable to load department dashboard" }); }
});

// Update department website settings. Admin/editor can edit profile; lecturer cannot.
router.patch("/:slug/settings", requireAuth, async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin", "editor"]))) return res.status(403).json({ success: false, message: "Insufficient department permissions" });
    const fields = ["subtitle", "description", "welcomeMessage", "logo", "backgroundImage", "accentColor", "contactEmail", "contactPhone", "website", "courses", "published"];
    for (const field of fields) if (Object.hasOwn(req.body, field)) department[field] = req.body[field];
    if (Object.hasOwn(req.body, "socialLinks")) {
      const platforms = ["instagram", "facebook", "x", "linkedin", "tiktok", "youtube", "telegram", "whatsapp"];
      if (!req.body.socialLinks || typeof req.body.socialLinks !== "object" || Array.isArray(req.body.socialLinks)) return res.status(400).json({ success: false, message: "Social links must be an object" });
      const links = {};
      for (const platform of platforms) {
        const value = clean(req.body.socialLinks[platform] || "").slice(0, 500);
        if (value && !/^https?:\/\//i.test(value) && !/^@?[a-z0-9._+-]{2,}$/i.test(value)) return res.status(400).json({ success: false, message: `Enter a valid ${platform} profile URL or handle` });
        links[platform] = value;
      }
      department.socialLinks = links;
    }
    if (Object.hasOwn(req.body, "executives")) {
      if (!Array.isArray(req.body.executives) || req.body.executives.length > 30) return res.status(400).json({ success: false, message: "Executives must be a list of no more than 30 profiles" });
      const allowed = ["name", "position", "email", "phone", "photo", "linkedin", "instagram", "facebook", "twitter", "tiktok", "website", "detail", "about"];
      department.executives = req.body.executives.map(item => {
        const profile = {}; for (const key of allowed) profile[key] = clean(item?.[key] || "").slice(0, key === "about" ? 3000 : 1000);
        if (profile.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(profile.email)) throw new Error("An executive email address is invalid");
        return profile;
      }).filter(x => x.name || x.position || x.email || x.about || x.photo);
    }
    if (req.body.name) {
      department.name = clean(req.body.name);
      const candidate = slugify(req.body.slug || req.body.name);
      const collision = await Department.findOne({ slug: candidate, _id: { $ne: department._id } }).select("_id").lean();
      if (collision) return res.status(409).json({ success: false, message: "That department URL is already in use" });
      department.slug = candidate;
    } else if (req.body.slug) {
      const candidate = slugify(req.body.slug);
      const collision = await Department.findOne({ slug: candidate, _id: { $ne: department._id } }).select("_id").lean();
      if (collision) return res.status(409).json({ success: false, message: "That department URL is already in use" });
      department.slug = candidate;
    }
    await department.save();
    res.json({ success: true, department });
  } catch (error) { res.status(400).json({ success: false, message: error.message }); }
});


// Search staff accounts by public username or student/user ID only. Email and MongoDB IDs are intentionally excluded.
router.get("/:slug/staff/search", requireAuth, async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin"]))) return res.status(403).json({ success: false, message: "Only department administrators can manage staff" });
    const q = clean(req.query.q);
    if (q.length < 2) return res.json({ success: true, users: [] });
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const users = await User.find({ $or: [{ username: new RegExp(`^${escaped}`, "i") }, { studentId: new RegExp(`^${escaped}`, "i") }] })
      .select("fullname username studentId email role department")
      .limit(12).lean();
    res.json({ success: true, users: users.map(u => ({
      userId: u.studentId || u.username, username: u.username, fullname: u.fullname,
      emailAvailable: Boolean(u.email), alreadyAssigned: (department.staff || []).some(s => String(s.user) === String(u._id))
    })) });
  } catch (error) { res.status(500).json({ success: false, message: "Unable to search user accounts" }); }
});

// Invite an existing account or create a new staff account. Access is granted only after email acceptance.
router.post("/:slug/staff/invite", requireAuth, async (req, res) => {
  let createdUser = null;
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin"]))) return res.status(403).json({ success: false, message: "Only department administrators and global administrators can invite staff" });
    const invitedByGlobalAdmin = globalAdmin(req.user);
    // Global administrators can manage staff without requiring the department's paid activation.
    if (!departmentIsActivated(department) && !invitedByGlobalAdmin) return activationRequiredResponse(res, department);
    const role = clean(req.body.role);
    if (!["department_admin", "lecturer", "editor"].includes(role)) return res.status(400).json({ success: false, message: "Choose a valid department role" });
    let user;
    if (req.body.mode === "new") {
      const fullname = clean(req.body.fullname), username = clean(req.body.username), email = clean(req.body.email).toLowerCase();
      if (!fullname || !/^[a-zA-Z0-9_.-]{3,30}$/.test(username) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        return res.status(400).json({ success: false, message: "Enter a full name, valid username and valid email address" });
      if (await User.findOne({ $or: [{ username }, { email }] }).select("_id").lean())
        return res.status(409).json({ success: false, message: "That username or email is already registered. Search for the existing account instead." });
      const setupToken = crypto.randomBytes(32).toString("hex");
      const password = await bcrypt.hash(crypto.randomBytes(32).toString("hex"), 12);
      createdUser = await User.create({
        fullname, username, email, password, role: "department_admin", userType: "staff",
        institution: department.institution, faculty: department.faculty, department: department._id,
        active: false, approved: false, status: "pending", emailVerified: false,
        resetPasswordToken: crypto.createHash("sha256").update(setupToken).digest("hex"),
        resetPasswordExpires: new Date(Date.now() + 48 * 60 * 60 * 1000),
        meta: { pendingDepartmentRole: role, pendingDepartmentActivationBypass: invitedByGlobalAdmin }
      });
      user = createdUser;
      const portal = `https://${department.slug}.examguard.com.ng/department-staff-setup?token=${encodeURIComponent(setupToken)}&slug=${encodeURIComponent(department.slug)}`;
      await sendEmail({ to: email, subject: `Accept your ${department.name} staff invitation`,
        text: `Hello ${fullname}, you have been invited as ${role.replace("_"," ")} for ${department.name}. Set your password and accept within 48 hours: ${portal}`,
        html: `<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:28px;color:#183047"><h2>ExamCompass staff invitation</h2><p>Hello ${fullname},</p><p>You have been invited to join <b>${department.name}</b> as <b>${role.replace("_"," ")}</b>.</p><p>Use the secure link below to verify your email, choose a password and accept the invitation. The link expires in 48 hours.</p><p><a href="${portal}" style="display:inline-block;padding:13px 20px;background:#5145e5;color:#fff;text-decoration:none;border-radius:8px">Verify and accept invitation</a></p></div>` });
    } else {
      const key = clean(req.body.userId);
      if (!key) return res.status(400).json({ success: false, message: "Search for a user by username or user ID first" });
      user = await User.findOne({ $or: [{ username: key }, { studentId: key }] });
      if (!user) return res.status(404).json({ success: false, message: "No account matches that username or user ID" });
      if (!user.email) return res.status(400).json({ success: false, message: "This account has no email address for verification" });
      if ((department.staff || []).some(s => String(s.user) === String(user._id))) return res.status(409).json({ success: false, message: "This user already has department access" });
      const token = crypto.randomBytes(32).toString("hex");
      department.pendingStaffInvitations = (department.pendingStaffInvitations || []).filter(x => String(x.user) !== String(user._id));
      department.pendingStaffInvitations.push({ user: user._id, role, tokenHash: crypto.createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now()+48*60*60*1000), globalAdminBypass: invitedByGlobalAdmin });
      await department.save();
      const portal = `https://${department.slug}.examguard.com.ng/department-staff-setup?token=${encodeURIComponent(token)}&slug=${encodeURIComponent(department.slug)}&existing=1`;
      await sendEmail({ to: user.email, subject: `Accept your ${department.name} staff invitation`,
        text: `Hello ${user.fullname || user.username}, you have been invited as ${role.replace("_"," ")} for ${department.name}. Review and accept within 48 hours: ${portal}`,
        html: `<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:28px;color:#183047"><h2>ExamCompass staff invitation</h2><p>Hello ${user.fullname || user.username},</p><p>You have been invited to join <b>${department.name}</b> as <b>${role.replace("_"," ")}</b>.</p><p>Your existing account and password will remain unchanged. Verify and accept this invitation below.</p><p><a href="${portal}" style="display:inline-block;padding:13px 20px;background:#5145e5;color:#fff;text-decoration:none;border-radius:8px">Review and accept invitation</a></p></div>` });
    }
    res.status(202).json({ success: true, message: "Invitation email sent. Department access will be activated after acceptance." });
  } catch (error) {
    if (createdUser) await User.deleteOne({ _id: createdUser._id }).catch(() => {});
    res.status(400).json({ success: false, message: "Unable to send staff invitation", detail: error.message });
  }
});

// Accept an emailed staff invitation. Existing users keep their password; newly created users set one here.
router.post("/:slug/staff/accept", async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    const token = clean(req.body.token);
    if (!token) return res.status(400).json({ success: false, message: "Invitation token is required" });
    const hash = crypto.createHash("sha256").update(token).digest("hex");
    const pending = (department.pendingStaffInvitations || []).find(x => x.tokenHash === hash && x.expiresAt > new Date());
    if (pending) {
      if (!departmentIsActivated(department) && !pending.globalAdminBypass) return activationRequiredResponse(res, department);
      const user = await User.findById(pending.user);
      if (!user) return res.status(404).json({ success: false, message: "Invited account no longer exists" });
      department.staff = (department.staff || []).filter(x => String(x.user) !== String(user._id));
      department.staff.push({ user: user._id, role: pending.role });
      user.userType = "staff"; user.institution = department.institution; user.faculty = department.faculty; user.department = department._id; user.emailVerified = true;
      await user.save();
      department.pendingStaffInvitations = department.pendingStaffInvitations.filter(x => x.tokenHash !== hash);
      await department.save();
      return res.json({ success: true, message: "Invitation accepted. You can now sign in to the department portal." });
    }
    const user = await User.findOne({ resetPasswordToken: hash, resetPasswordExpires: { $gt: new Date() } });
    if (!user || String(user.department) !== String(department._id)) return res.status(400).json({ success: false, message: "This invitation is invalid, expired or already used" });
    if (!departmentIsActivated(department) && !user.meta?.pendingDepartmentActivationBypass) return activationRequiredResponse(res, department);
    const password = String(req.body.password || "");
    if (password.length < 10) return res.status(400).json({ success: false, message: "Choose a password with at least 10 characters" });
    user.password = await bcrypt.hash(password, 12); user.resetPasswordToken = undefined; user.resetPasswordExpires = undefined;
    user.active = true; user.approved = true; user.status = "active"; user.emailVerified = true; user.userType = "staff";
    if (user.meta?.pendingDepartmentActivationBypass) { user.meta.pendingDepartmentActivationBypass = false; user.markModified("meta"); }
    await user.save();
    department.staff.push({ user: user._id, role: user.meta?.pendingDepartmentRole || "editor" });
    await department.save();
    res.json({ success: true, message: "Account verified and staff invitation accepted. You can now sign in." });
  } catch (error) { res.status(400).json({ success: false, message: error.message }); }
});

// Department administrators can update roles and remove staff within their own department.
router.patch("/:slug/staff/:userId", requireAuth, async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin"]))) return res.status(403).json({ success: false, message: "Only department administrators can update staff roles" });
    const role = clean(req.body.role);
    if (!["department_admin", "lecturer", "editor"].includes(role)) return res.status(400).json({ success: false, message: "Choose a valid department role" });
    const member = department.staff.find(item => String(item.user) === String(req.params.userId));
    if (!member) return res.status(404).json({ success: false, message: "Staff member not found in this department" });
    if (String(member.user) === idOf(req.user) && role !== "department_admin") return res.status(400).json({ success: false, message: "You cannot remove your own department administrator role" });
    member.role = role;
    await department.save();
    await department.populate("staff.user", "fullname username studentId email role active status");
    res.json({ success: true, staff: department.staff });
  } catch (error) { res.status(400).json({ success: false, message: error.message }); }
});
router.delete("/:slug/staff/:userId", requireAuth, async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin"]))) return res.status(403).json({ success: false, message: "Only department administrators can remove staff" });
    if (String(req.params.userId) === idOf(req.user)) return res.status(400).json({ success: false, message: "You cannot remove your own department access" });
    const target = department.staff.find(item => String(item.user) === String(req.params.userId));
    if (!target) return res.status(404).json({ success: false, message: "Staff member not found in this department" });
    if (target.role === "department_admin" && department.staff.filter(item => item.role === "department_admin").length <= 1) return res.status(400).json({ success: false, message: "Assign another department administrator before removing the last administrator" });
    department.staff = department.staff.filter(item => String(item.user) !== String(req.params.userId));
    await department.save();
    await department.populate("staff.user", "fullname username studentId email role active status");
    res.json({ success: true, staff: department.staff });
  } catch (error) { res.status(400).json({ success: false, message: error.message }); }
});

// Department finance: a separate point wallet, funded through the platform Paystack account.
const financeRate = Math.max(0.01, Number(process.env.WALLET_POINT_RATE || 1));
const financeMin = Math.max(100, Number(process.env.WALLET_MIN_FUNDING_NAIRA || 100));
const financeMax = Math.max(financeMin, Number(process.env.WALLET_MAX_FUNDING_NAIRA || 5000000));
const financeRef = prefix => `${prefix}-${Date.now()}-${crypto.randomBytes(6).toString("hex").toUpperCase()}`;
async function paystackDepartmentRequest(path, options = {}) {
  const secret = process.env.PAYSTACK_SECRET_KEY;
  if (!secret) throw new Error("Payment processing is not configured on the server.");
  const response = await fetch(`https://api.paystack.co${path}`, { ...options, headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json", ...(options.headers || {}) } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.status) { const error = new Error(body.message || "Paystack request failed"); error.status = response.status || 502; throw error; }
  return body.data;
}
async function getDepartmentWallet(departmentId) {
  return DepartmentWallet.findOneAndUpdate({ department: departmentId }, { $setOnInsert: { department: departmentId } }, { new: true, upsert: true, setDefaultsOnInsert: true });
}

// Build account-holder names from the department and its institution code.
// Examples: "Zoology OAU" and "Social Sciences OAU".
function departmentAccountNameCandidates(department, institution) {
  const rawName = clean(department?.name || "Department")
    .replace(/^(the\\s+)?(department|dept\\.?)(\\s+of)?\\s+/i, "")
    .replace(/^(faculty|school|college)\\s+of\\s+/i, "");
  const words = rawName.split(/[^a-z0-9]+/i).filter(Boolean)
    .filter(word => !["of", "and", "the"].includes(word.toLowerCase()));
  const schoolName = clean(institution?.name || "");
  const schoolCode = (clean(institution?.abbreviation) ||
    schoolName.split(/[^a-z0-9]+/i).filter(Boolean).map(word => word[0]).join("") ||
    "SCHOOL").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
  const parts = words.length ? words : ["Department"];
  const candidates = [];
  const add = (first, last) => {
    first = clean(first).slice(0, 45);
    last = clean(last).slice(0, 45);
    if (!first || !last || first.toLowerCase() === last.toLowerCase()) return;
    const key = `${first.toLowerCase()}|${last.toLowerCase()}`;
    if (!candidates.some(item => item.key === key)) candidates.push({ firstName:first, lastName:last, key });
  };
  if (parts.length === 1) add(parts[0], schoolCode);
  else {
    add(parts[0], `${parts.slice(1).join(" ")} ${schoolCode}`);
    add(parts[parts.length - 1], `${parts.slice(0, -1).join(" ")} ${schoolCode}`);
    add(parts[0], `${parts[1]} ${schoolCode}`);
    add(parts[1], `${parts[0]} ${schoolCode}`);
    add(parts.slice(0, 2).join(""), schoolCode);
    add(parts.slice(0, 2).join(" "), `${schoolCode} ${parts.slice(2).join(" ")}`.trim());
  }
  if (!candidates.length) add("Department", schoolCode);
  return candidates.map(({ firstName, lastName }) => ({ firstName, lastName }));
}

function isPaystackNameConflict(error) {
  const message = clean(error?.message).toLowerCase();
  return /name.{0,30}(already exists|exists|taken|duplicate|in use)|already.{0,20}(exists|assigned)|duplicate|conflict/.test(message);
}

// One-time ₦10,000 department activation payment.
router.get("/:slug/activation", requireAuth, async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin"]))) return res.status(403).json({ success: false, message: "Only department administrators can view activation status" });
    const paid = departmentIsActivated(department);
    return res.json({ success: true, activation: {
      required: !paid, paid, fee: DEPARTMENT_ACTIVATION_FEE_NAIRA, currency: "NGN",
      status: department.activationFeePaymentStatus || (paid ? "paid" : "unpaid"),
      paidAt: department.activationFeePaidAt || null,
      reference: paid ? department.activationFeePaymentReference : ""
    }});
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || "Unable to load department activation status" });
  }
});

router.post("/:slug/activation/initialize", requireAuth, async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin"]))) return res.status(403).json({ success: false, message: "Only department administrators can activate this department" });
    if (departmentIsActivated(department)) return res.json({ success: true, alreadyPaid: true, activation: { paid: true, fee: DEPARTMENT_ACTIVATION_FEE_NAIRA } });

    const user = await User.findById(idOf(req.user)).select("email fullname username");
    if (!user?.email) return res.status(400).json({ success: false, message: "Your department administrator account must have an email address to make this payment" });

    const reference = financeRef("DEPT-ACTIVATION");
    department.activationFeeAmountNaira = DEPARTMENT_ACTIVATION_FEE_NAIRA;
    department.activationFeePaymentReference = reference;
    department.activationFeePaymentStatus = "pending";
    department.activationFeeAuthorizationUrl = "";
    await department.save();

    try {
      const frontendOrigin = (process.env.FRONTEND_ORIGIN || "https://examguard.com.ng").replace(/\/$/, "");
      const payment = await paystackDepartmentRequest("/transaction/initialize", {
        method: "POST",
        body: JSON.stringify({
          email: user.email, amount: DEPARTMENT_ACTIVATION_FEE_KOBO, currency: "NGN", reference,
          callback_url: `${frontendOrigin}/admin?department=${encodeURIComponent(department.slug)}&activation=verify&reference=${encodeURIComponent(reference)}`,
          metadata: {
            purpose: "department_activation_fee", departmentId: String(department._id),
            departmentSlug: department.slug, feeNaira: DEPARTMENT_ACTIVATION_FEE_NAIRA,
            initiatedBy: String(user._id)
          }
        })
      });
      department.activationFeeAuthorizationUrl = payment.authorization_url || "";
      await department.save();
      return res.json({ success: true, reference, amount: DEPARTMENT_ACTIVATION_FEE_NAIRA, currency: "NGN",
        authorization_url: payment.authorization_url, authorizationUrl: payment.authorization_url, access_code: payment.access_code });
    } catch (error) {
      department.activationFeePaymentStatus = "failed";
      department.activationFeeAuthorizationUrl = "";
      await department.save().catch(() => {});
      throw error;
    }
  } catch (error) {
    return res.status(error.status || 500).json({ success: false, message: error.message || "Unable to initialize department activation payment" });
  }
});

router.post("/:slug/activation/verify", requireAuth, async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin"]))) return res.status(403).json({ success: false, message: "Only department administrators can verify activation payment" });
    if (departmentIsActivated(department)) return res.json({ success: true, alreadyPaid: true, message: "This department has already been activated.", activation: { paid: true, fee: DEPARTMENT_ACTIVATION_FEE_NAIRA, paidAt: department.activationFeePaidAt } });

    const reference = clean(req.body.reference);
    if (!reference) return res.status(400).json({ success: false, message: "Payment reference is required" });
    const verified = await paystackDepartmentRequest(`/transaction/verify/${encodeURIComponent(reference)}`);
    const metadata = verified.metadata || {};
    const validPayment = verified.status === "success" &&
      String(verified.reference || "") === reference &&
      Math.round(Number(verified.amount)) === DEPARTMENT_ACTIVATION_FEE_KOBO &&
      String(verified.currency || "").toUpperCase() === "NGN" &&
      metadata.purpose === "department_activation_fee" &&
      String(metadata.departmentId || "") === String(department._id);
    if (!validPayment) return res.status(400).json({ success: false, message: "Payment could not be verified as this department's ₦10,000 activation fee" });

    department.activationFeePaid = true;
    department.activationFeeAmountNaira = DEPARTMENT_ACTIVATION_FEE_NAIRA;
    department.activationFeePaymentReference = reference;
    department.activationFeePaymentStatus = "paid";
    department.activationFeePaidAt = new Date();
    department.activationFeePaidBy = idOf(req.user);
    department.activationFeeAuthorizationUrl = "";
    await department.save();
    return res.json({ success: true, message: "Department activated successfully. Wallet access and staff invitations are now enabled.",
      activation: { paid: true, fee: DEPARTMENT_ACTIVATION_FEE_NAIRA, paidAt: department.activationFeePaidAt, reference } });
  } catch (error) {
    return res.status(error.status || 500).json({ success: false, message: error.message || "Unable to verify department activation payment" });
  }
});

router.get("/:slug/finance", requireAuth, requireDepartmentActivation, async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin"]))) return res.status(403).json({ success: false, message: "Only department administrators can view financial records" });
    const wallet = await getDepartmentWallet(department._id);
    const page = Math.max(1, Number.parseInt(req.query.page || "1", 10));
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit || "30", 10)));
    const [transactions, transactionCount, funded, students, courses, exams, examActivity, earnings] = await Promise.all([
      DepartmentWalletTransaction.find({ department: department._id }).populate("recipient", "fullname username studentId").populate("initiatedBy", "fullname username").sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      DepartmentWalletTransaction.countDocuments({ department: department._id }),
      DepartmentWalletTransaction.aggregate([{ $match: { department: department._id, type: "funding", status: "successful" } }, { $group: { _id: null, total: { $sum: "$amountNaira" } } }]),
      User.countDocuments({ department: department._id, userType: "student" }),
      Course.countDocuments({ departmentId: department._id }),
      ExamSet.countDocuments({ departmentId: department._id }),
      ExamSet.aggregate([{ $match: { departmentId: department._id } }, { $group: { _id: null, attempts: { $sum: { $ifNull: ["$attemptSummary.attempts", 0] } } } }]),
      DepartmentWalletTransaction.aggregate([{ $match: { department: department._id, type: "staff_earning", status: "successful" } }, { $group: { _id: null, total: { $sum: "$amountNaira" }, count: { $sum: 1 } } }])
    ]);
    const withdrawals = await DepartmentWalletWithdrawal.find({ department: department._id }).sort({ createdAt: -1 }).limit(50).lean();
    res.json({ success: true, wallet, payoutAccount: wallet.payoutAccount || null, dedicatedAccount: publicDepartmentDedicatedAccount(wallet.dedicatedAccount), stats: { balancePoints: Number(wallet.balancePoints || 0), withdrawableBalanceNaira: Number(wallet.withdrawableBalanceNaira || 0), totalFundedNaira: Number(funded[0]?.total || 0), totalEarningsNaira: Number(earnings[0]?.total || 0), totalWithdrawnNaira: Number(wallet.totalWithdrawnNaira || 0), students, courses, examinations: exams, examAttempts: Number(examActivity[0]?.attempts || 0), attributedCreatorEarningsNaira: Number(earnings[0]?.total || 0), attributedCreatorEarningTransactions: Number(earnings[0]?.count || 0) }, transactions, withdrawals, pagination: { page, limit, total: transactionCount } });
  } catch (error) { res.status(500).json({ success: false, message: error.message || "Unable to load department finance" }); }
});
function publicDepartmentDedicatedAccount(account) {
  if (!account) return null;
  return { accountName: account.accountName || "", accountNumber: account.accountNumber || "", bankName: account.bankName || "", bankSlug: account.bankSlug || "", currency: account.currency || "NGN", active: Boolean(account.active), assigned: Boolean(account.assigned), createdAt: account.createdAt || null };
}
router.post("/:slug/finance/fund/initialize", requireAuth, requireDepartmentActivation, async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin"]))) return res.status(403).json({ success: false, message: "Only department administrators can fund this wallet" });
    const amount = Math.round(Number(req.body.amount) * 100) / 100;
    if (!Number.isFinite(amount) || amount < financeMin || amount > financeMax) return res.status(400).json({ success: false, message: `Funding amount must be between ₦${financeMin.toLocaleString()} and ₦${financeMax.toLocaleString()}` });
    const user = await User.findById(idOf(req.user)).select("email fullname username");
    if (!user?.email) return res.status(400).json({ success: false, message: "Your staff account must have an email address to fund the department wallet" });
    const wallet = await getDepartmentWallet(department._id);
    const reference = financeRef("DEPT-FUND");
    const tx = await DepartmentWalletTransaction.create({ department: department._id, wallet: wallet._id, type: "funding", direction: "credit", amountNaira: amount, points: Math.floor(amount * financeRate), reference, initiatedBy: user._id, status: "pending", description: `Department wallet funding — ${department.name}` });
    try {
      const payment = await paystackDepartmentRequest("/transaction/initialize", { method: "POST", body: JSON.stringify({ email: user.email, amount: Math.round(amount * 100), currency: "NGN", reference, callback_url: `${(process.env.FRONTEND_ORIGIN || "https://examguard.com.ng").replace(/\/$/, "")}/admin?department=${encodeURIComponent(department.slug)}&finance=verify&reference=${encodeURIComponent(reference)}`, metadata: { purpose: "department_wallet_funding", departmentId: String(department._id), departmentWalletId: String(wallet._id), departmentWalletTransactionId: String(tx._id), initiatedBy: String(user._id) } }) });
      tx.metadata = { accessCode: payment.access_code }; await tx.save();
      res.json({ success: true, reference, authorization_url: payment.authorization_url, authorizationUrl: payment.authorization_url, access_code: payment.access_code, amount, points: tx.points });
    } catch (error) { tx.status = "failed"; tx.metadata = { initializationError: error.message }; await tx.save(); throw error; }
  } catch (error) { res.status(error.status || 500).json({ success: false, message: error.message || "Unable to initialize department funding" }); }
});
router.post("/:slug/finance/fund/verify", requireAuth, requireDepartmentActivation, async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin"]))) return res.status(403).json({ success: false, message: "Only department administrators can verify funding" });
    const reference = clean(req.body.reference);
    const tx = await DepartmentWalletTransaction.findOne({ department: department._id, reference, type: "funding" });
    if (!tx) return res.status(404).json({ success: false, message: "Department funding transaction not found" });
    if (tx.status === "successful") return res.json({ success: true, alreadyProcessed: true, wallet: await getDepartmentWallet(department._id), transaction: tx });
    const verified = await paystackDepartmentRequest(`/transaction/verify/${encodeURIComponent(reference)}`);
    if (verified.status !== "success" || Math.round(Number(verified.amount)) !== Math.round(Number(tx.amountNaira) * 100) || String(verified.currency).toUpperCase() !== "NGN" || String(verified.metadata?.departmentId) !== String(department._id)) return res.status(400).json({ success: false, message: "Payment could not be verified against this department funding request" });
    const session = await mongoose.startSession();
    try { await session.withTransaction(async () => { const fresh = await DepartmentWalletTransaction.findOne({ _id: tx._id, status: "pending" }).session(session); if (!fresh) return; const wallet = await DepartmentWallet.findById(fresh.wallet).session(session); if (!wallet) throw new Error("Department wallet not found"); wallet.balancePoints += fresh.points; wallet.totalFundedNaira += fresh.amountNaira; wallet.totalPointsIssued += fresh.points; await wallet.save({ session }); fresh.status = "successful"; fresh.completedAt = new Date(); fresh.metadata = { ...(fresh.metadata || {}), paystackTransactionId: verified.id, channel: verified.channel }; await fresh.save({ session }); }); } finally { await session.endSession(); }
    res.json({ success: true, message: "Department wallet funded successfully", wallet: await getDepartmentWallet(department._id), transaction: await DepartmentWalletTransaction.findById(tx._id) });
  } catch (error) { res.status(error.status || 500).json({ success: false, message: error.message || "Unable to verify department funding" }); }
});
// Create or retrieve a department-owned Paystack dedicated virtual account.
router.get("/:slug/finance/banks", requireAuth, requireDepartmentActivation, async (req,res)=>{
  try { const department=await getDepartment(req.params.slug); if(!department)return res.status(404).json({success:false,message:"Department not found"}); if(!(await membership(req,department,["department_admin"])))return res.status(403).json({success:false,message:"Only department administrators can manage payout details"}); const banks=await paystackDepartmentRequest("/bank?currency=NGN&perPage=300"); return res.json({success:true,banks:(banks||[]).map(b=>({name:b.name,code:b.code,slug:b.slug}))}); }
  catch(error){return res.status(error.status||500).json({success:false,message:error.message||"Unable to load banks"});}
});
router.get("/:slug/finance/dedicated-account", requireAuth, requireDepartmentActivation, async (req, res) => {
  try { const department = await getDepartment(req.params.slug); if (!department) return res.status(404).json({ success:false, message:"Department not found" });
    if (!(await membership(req, department, ["department_admin"]))) return res.status(403).json({ success:false, message:"Only department administrators can access the department bank account" });
    const wallet = await getDepartmentWallet(department._id); return res.json({ success:true, account: publicDepartmentDedicatedAccount(wallet.dedicatedAccount), accountReady:Boolean(wallet.dedicatedAccount?.accountNumber && wallet.dedicatedAccount?.active) });
  } catch (error) { return res.status(500).json({ success:false, message:error.message || "Unable to load department account" }); }
});
router.post("/:slug/finance/dedicated-account", requireAuth, requireDepartmentActivation, async (req, res) => {
  let lockAcquired = false;
  try { const department = await getDepartment(req.params.slug); if (!department) return res.status(404).json({ success:false, message:"Department not found" });
    if (!(await membership(req, department, ["department_admin"]))) return res.status(403).json({ success:false, message:"Only department administrators can create the department bank account" });
    if (req.body?.consent !== true) return res.status(400).json({ success:false, message:"Please confirm authorization to create a dedicated account for this department." });
    const wallet = await getDepartmentWallet(department._id);
    if (wallet.dedicatedAccount?.accountNumber && wallet.dedicatedAccount.active) return res.json({ success:true, alreadyAssigned:true, account:publicDepartmentDedicatedAccount(wallet.dedicatedAccount) });
    // Always use the department's own contact details. Never silently borrow
    // the signed-in administrator's personal email or phone for Paystack.
    const suppliedEmail = clean(req.body?.contactEmail).toLowerCase();
    const suppliedPhone = clean(req.body?.contactPhone);
    const email = clean(suppliedEmail || department.contactEmail).toLowerCase();
    const phoneRaw = clean(suppliedPhone || department.contactPhone);
    const phoneDigits = phoneRaw.replace(/\D/g, ""); const phone = phoneDigits.length === 11 && phoneDigits.startsWith("0") ? `+234${phoneDigits.slice(1)}` : phoneDigits.length === 13 && phoneDigits.startsWith("234") ? `+${phoneDigits}` : phoneRaw.startsWith("+") && phoneDigits.length >= 10 ? `+${phoneDigits}` : "";
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !phone) {
      return res.status(428).json({ success:false, code:"DEPARTMENT_CONTACT_REQUIRED", contactDetailsRequired:true,
        department:{ name:department.name, contactEmail:department.contactEmail || "", contactPhone:department.contactPhone || "" },
        message:"Add the department's official contact email and phone number to continue." });
    }
    // Persist details supplied through the finance prompt for future use.
    if (suppliedEmail || suppliedPhone) {
      department.contactEmail = email;
      department.contactPhone = suppliedPhone || phoneRaw;
      await department.save();
    }
    const now = new Date(); const locked = await DepartmentWallet.findOneAndUpdate({ _id:wallet._id, $or:[{dedicatedAccountCreationLockUntil:{$exists:false}},{dedicatedAccountCreationLockUntil:null},{dedicatedAccountCreationLockUntil:{$lt:now}}] },{$set:{dedicatedAccountCreationLockUntil:new Date(Date.now()+180000)}},{new:true});
    if (!locked) return res.status(409).json({ success:false, message:"A dedicated account request is already processing. Refresh shortly." }); lockAcquired = true;
    const split = String(department.name || "Department").trim().split(/\s+/); const firstName = split.pop() || "Department"; const lastName = split.join(" ") || firstName;
    await department.populate("institution", "name abbreviation");
    const nameCandidates = departmentAccountNameCandidates(department, department.institution);
    const metadata = {
      examcompassDepartmentId:String(department._id),
      examcompassDepartmentWalletId:String(wallet._id),
      examcompassDepartmentName:clean(department.name),
      examcompassSchoolName:clean(department.institution?.name),
      examcompassSchoolCode:clean(department.institution?.abbreviation),
      purpose:"department_wallet_funding"
    };
    let customer = null;
    if (locked.paystackCustomerCode) {
      try {
        const storedCustomer = await paystackDepartmentRequest(`/customer/${encodeURIComponent(locked.paystackCustomerCode)}`);
        // Older deployments may have stored an administrator's personal
        // customer code. Only reuse it when its email matches this department.
        if (clean(storedCustomer?.email).toLowerCase() === email) customer = storedCustomer;
      } catch (e) { if (e.status !== 404) throw e; }
    }
    if (!customer) {
      try { customer = await paystackDepartmentRequest(`/customer/${encodeURIComponent(email)}`); }
      catch (e) { if (e.status !== 404) throw e; }
    }
    if (customer?.customer_code) {
      const mapped = customer.metadata?.examcompassDepartmentId;
      if ((mapped && String(mapped) !== String(department._id)) || customer.metadata?.examcompassUserId || customer.metadata?.purpose === "student_wallet_funding") {
        const e = new Error("This department contact email is already attached to another Paystack wallet. Enter a different official department email to continue.");
        e.status = 409; e.code = "DEPARTMENT_CONTACT_EMAIL_IN_USE";
        throw e;
      }
    }

    let dva = customer?.dedicated_account;
    if (!(dva?.account_number && dva?.active && dva?.assigned)) {
      let nameConflict = null;
      for (const candidate of nameCandidates) {
        const customerPayload = { email, first_name:candidate.firstName, last_name:candidate.lastName, phone, metadata };
        if (customer?.customer_code) {
          customer = { ...customer, ...await paystackDepartmentRequest(`/customer/${encodeURIComponent(customer.customer_code)}`, { method:"PUT", body:JSON.stringify(customerPayload) }) };
        } else {
          customer = await paystackDepartmentRequest("/customer", { method:"POST", body:JSON.stringify(customerPayload) });
        }
        if (!customer?.customer_code) throw new Error("Paystack did not return a valid department customer code.");

        const dvaPayload = { customer:customer.customer_code, first_name:candidate.firstName, last_name:candidate.lastName, phone };
        if (String(process.env.PAYSTACK_SECRET_KEY||"").startsWith("sk_test_")) dvaPayload.preferred_bank = "test-bank";
        try {
          dva = await paystackDepartmentRequest("/dedicated_account", { method:"POST", body:JSON.stringify(dvaPayload) });
          if (dva?.account_number) break;
        } catch (error) {
          if (!isPaystackNameConflict(error)) throw error;
          nameConflict = error;
        }
      }
      if (!dva?.account_number) {
        if (nameConflict) {
          const error = new Error(`Paystack rejected the available account names for ${department.name}. Please review the department name or contact Paystack support.`);
          error.status = 409;
          throw error;
        }
        throw new Error("Paystack did not return a dedicated account for this department.");
      }
    }
    if (!dva?.account_number || !dva?.account_name || !(dva.active===true || Number(dva.active)===1)) throw new Error("Paystack did not return an active dedicated account for this department.");
    const account={id:Number(dva.id)||undefined,accountName:String(dva.account_name),accountNumber:String(dva.account_number),bankName:String(dva.bank?.name||""),bankSlug:String(dva.bank?.slug||dva.bank?.name||"").toLowerCase().replace(/\s+/g,"-"),currency:String(dva.currency||"NGN").toUpperCase(),active:true,assigned:Boolean(dva.assigned),createdAt:dva.created_at?new Date(dva.created_at):new Date(),consentAt:new Date(),consentedBy:idOf(req.user)};
    await DepartmentWallet.updateOne({_id:wallet._id},{$set:{paystackCustomerCode:String(customer.customer_code),dedicatedAccount:account},$unset:{dedicatedAccountCreationLockUntil:""}}); lockAcquired=false;
    return res.status(201).json({success:true,account:publicDepartmentDedicatedAccount(account),message:"The department dedicated bank account is ready."});
  } catch(error) { if(lockAcquired) await DepartmentWallet.updateOne({department:(await getDepartment(req.params.slug))?._id},{$unset:{dedicatedAccountCreationLockUntil:""}}).catch(()=>{}); return res.status(error.status||502).json({success:false,code:error.code||undefined,message:error.message||"Unable to create department dedicated account"}); }
});
async function resolveDepartmentPayoutAccount(req, department) {
  const accountNumber=clean(req.body.accountNumber).replace(/\D/g,""); const bankCode=clean(req.body.bankCode);
  if(!/^\d{10}$/.test(accountNumber)||!bankCode) throw Object.assign(new Error("A valid 10-digit account number and bank are required"),{status:400});
  const resolved=await paystackDepartmentRequest(`/bank/resolve?account_number=${encodeURIComponent(accountNumber)}&bank_code=${encodeURIComponent(bankCode)}`);
  if(!resolved.account_name) throw Object.assign(new Error("Paystack could not verify this bank account"),{status:400});
  return {bankCode,bankName:clean(req.body.bankName)||bankCode,accountNumber,accountName:String(resolved.account_name).trim()};
}
// Verification is deliberately separate from saving: the admin must confirm the returned name.
router.post("/:slug/finance/payout-account/verify", requireAuth, requireDepartmentActivation, async (req,res)=>{
  try { const department=await getDepartment(req.params.slug); if(!department)return res.status(404).json({success:false,message:"Department not found"}); if(!(await membership(req,department,["department_admin"])))return res.status(403).json({success:false,message:"Only department administrators can update payout details"});
    const verified=await resolveDepartmentPayoutAccount(req,department); return res.json({success:true,accountName:verified.accountName,bankName:verified.bankName,accountNumberLast4:verified.accountNumber.slice(-4)});
  } catch(error){return res.status(error.status||500).json({success:false,message:error.message||"Unable to verify payout account"});}
});
router.post("/:slug/finance/payout-account/save", requireAuth, requireDepartmentActivation, async (req,res)=>{
  try { const department=await getDepartment(req.params.slug); if(!department)return res.status(404).json({success:false,message:"Department not found"}); if(!(await membership(req,department,["department_admin"])))return res.status(403).json({success:false,message:"Only department administrators can update payout details"});
    if(req.body?.confirm!==true || !clean(req.body.confirmedAccountName)) return res.status(400).json({success:false,message:"Please confirm the verified account name before saving."});
    const verified=await resolveDepartmentPayoutAccount(req,department); if(verified.accountName.toLowerCase()!==clean(req.body.confirmedAccountName).toLowerCase())return res.status(409).json({success:false,message:"The verified account name has changed. Please verify it again."});
    const wallet=await getDepartmentWallet(department._id); wallet.payoutAccount={...verified,verified:true,verifiedAt:new Date(),updatedAt:new Date()}; await wallet.save(); return res.json({success:true,payoutAccount:wallet.payoutAccount,message:"Department payout account saved."});
  } catch(error){return res.status(error.status||500).json({success:false,message:error.message||"Unable to save payout account"});}
});
// Legacy endpoint now verifies only; it no longer saves without explicit confirmation.
router.post("/:slug/finance/payout-account", requireAuth, requireDepartmentActivation, async (req,res)=>{
  try { const department=await getDepartment(req.params.slug); if(!department)return res.status(404).json({success:false,message:"Department not found"}); if(!(await membership(req,department,["department_admin"])))return res.status(403).json({success:false,message:"Only department administrators can update payout details"}); const verified=await resolveDepartmentPayoutAccount(req,department); return res.json({success:true,accountName:verified.accountName,requiresConfirmation:true,message:"Account verified. Confirm the account name before saving."}); }
  catch(error){return res.status(error.status||500).json({success:false,message:error.message||"Unable to verify payout account"});}
});
router.post("/:slug/finance/withdraw", requireAuth, requireDepartmentActivation, async(req,res)=>{
  const session=await mongoose.startSession(); try { const department=await getDepartment(req.params.slug); if(!department)return res.status(404).json({success:false,message:"Department not found"}); if(!(await membership(req,department,["department_admin"])))return res.status(403).json({success:false,message:"Only department administrators can request withdrawals"});
    const amount=Math.round(Number(req.body.amount)*100)/100; const min=Math.max(500,Number(process.env.WALLET_MIN_WITHDRAWAL_NAIRA||500)); if(!Number.isFinite(amount)||amount<min)return res.status(400).json({success:false,message:`Minimum withdrawal is ₦${min.toLocaleString()}`});
    const earnedRows=await DepartmentWalletTransaction.aggregate([{ $match:{department:department._id,type:"staff_earning",status:"successful"} },{ $group:{_id:null,total:{$sum:"$amountNaira"}} }]); const totalEarned=Number(earnedRows[0]?.total||0); if(amount>totalEarned)return res.status(400).json({success:false,message:`Withdrawal cannot exceed total earned income of ₦${totalEarned.toLocaleString("en-NG")}.`});
    let withdrawal; await session.withTransaction(async()=>{const wallet=await DepartmentWallet.findOne({department:department._id}).session(session); if(!wallet?.payoutAccount?.verified)return Object.assign(new Error("Verify the department payout bank account before requesting a withdrawal."),{status:400}); if(Number(wallet.withdrawableBalanceNaira||0)<amount)return Object.assign(new Error("Insufficient department withdrawable balance."),{status:402}); wallet.withdrawableBalanceNaira=Math.round((wallet.withdrawableBalanceNaira-amount)*100)/100; await wallet.save({session}); const reference=financeRef("DEPT-WD"); [withdrawal]=await DepartmentWalletWithdrawal.create([{department:department._id,wallet:wallet._id,amount,status:"pending",reference,payoutAccount:wallet.payoutAccount,requestedBy:idOf(req.user)}],{session}); await DepartmentWalletTransaction.create([{department:department._id,wallet:wallet._id,type:"withdrawal",direction:"debit",amountNaira:amount,points:0,reference,status:"pending",initiatedBy:idOf(req.user),description:"Department withdrawal request",metadata:{withdrawalId:String(withdrawal._id)}}],{session}); });
    return res.status(201).json({success:true,message:"Department withdrawal request submitted.",withdrawal});
  }catch(error){return res.status(error.status||500).json({success:false,message:error.message||"Unable to submit withdrawal request"});}finally{await session.endSession();}
});
router.patch("/:slug/finance/withdrawals/:withdrawalId/process", requireAuth, requireDepartmentActivation, async(req,res)=>{
  const session=await mongoose.startSession(); try { const department=await getDepartment(req.params.slug); if(!department)return res.status(404).json({success:false,message:"Department not found"}); if(!globalAdmin(req.user))return res.status(403).json({success:false,message:"Platform administrator access required"});
    const status=clean(req.body.status).toLowerCase(); if(!["processing","paid","rejected","failed"].includes(status))return res.status(400).json({success:false,message:"Invalid withdrawal status"});
    let updated; await session.withTransaction(async()=>{const withdrawal=await DepartmentWalletWithdrawal.findOne({_id:req.params.withdrawalId,department:department._id}).session(session); if(!withdrawal)throw Object.assign(new Error("Department withdrawal request not found"),{status:404}); if(["paid","rejected","failed"].includes(withdrawal.status))throw Object.assign(new Error("This withdrawal request has already been finalised"),{status:409}); withdrawal.status=status; withdrawal.adminNote=clean(req.body.adminNote); if(["paid","rejected","failed"].includes(status))withdrawal.processedAt=new Date(); await withdrawal.save({session}); const tx=await DepartmentWalletTransaction.findOne({department:department._id,reference:withdrawal.reference,type:"withdrawal"}).session(session); if(tx){tx.status=status; tx.metadata={...(tx.metadata||{}),adminNote:withdrawal.adminNote}; if(status==="paid")tx.completedAt=new Date(); await tx.save({session});} if(status==="paid"){const paidWallet=await DepartmentWallet.findById(withdrawal.wallet).session(session); paidWallet.totalWithdrawnNaira=Math.round((Number(paidWallet.totalWithdrawnNaira||0)+Number(withdrawal.amount))*100)/100; await paidWallet.save({session});} if(["rejected","failed"].includes(status)){const wallet=await DepartmentWallet.findById(withdrawal.wallet).session(session); wallet.withdrawableBalanceNaira=Math.round((Number(wallet.withdrawableBalanceNaira||0)+Number(withdrawal.amount))*100)/100; await wallet.save({session}); await DepartmentWalletTransaction.create([{department:department._id,wallet:wallet._id,type:"withdrawal_reversal",direction:"credit",amountNaira:withdrawal.amount,points:0,reference:financeRef("DEPT-WD-REV"),status:"successful",description:`Reversal of ${status} department withdrawal`,metadata:{withdrawalId:String(withdrawal._id),originalReference:withdrawal.reference}}],{session});} updated=withdrawal; });
    return res.json({success:true,message:`Department withdrawal marked ${status}.`,withdrawal:updated});
  }catch(error){return res.status(error.status||500).json({success:false,message:error.message||"Unable to process department withdrawal"});}finally{await session.endSession();}
});
router.post("/:slug/finance/transfer", requireAuth, requireDepartmentActivation, async (req, res) => {
  const session = await mongoose.startSession();
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin"]))) return res.status(403).json({ success: false, message: "Only department administrators can transfer credit points" });
    const points = Math.floor(Number(req.body.points));
    const key = clean(req.body.userId);
    if (!Number.isSafeInteger(points) || points <= 0 || points > 10000000 || !key) return res.status(400).json({ success: false, message: "Enter a valid recipient username/User ID and positive whole-number credit points" });
    const recipient = await User.findOne({ $or: [{ username: key }, { studentId: key }] }).select("_id fullname username studentId department userType active status");
    if (!recipient) return res.status(404).json({ success: false, message: "Recipient account not found" });
    if (recipient.active === false || recipient.status === "banned") return res.status(400).json({ success: false, message: "This recipient account is not active" });
    const departmentMatch = String(recipient.department?._id || recipient.department || "") === String(department._id);
    const staffMatch = (department.staff || []).some(item => String(item.user) === String(recipient._id));
    if (!departmentMatch && !staffMatch) return res.status(403).json({ success: false, message: "This user is not verified as belonging to this department" });
    await session.withTransaction(async () => {
      const wallet = await DepartmentWallet.findOne({ department: department._id }).session(session);
      if (!wallet || wallet.balancePoints < points) { const err = new Error("Insufficient department credit-point balance"); err.status = 402; throw err; }
      wallet.balancePoints -= points; wallet.totalPointsTransferred += points; await wallet.save({ session });
      const currentRecipient = await User.findById(recipient._id).session(session).select("department");
      const stillInDepartment = String(currentRecipient?.department?._id || currentRecipient?.department || "") === String(department._id) || (department.staff || []).some(item => String(item.user) === String(recipient._id));
      if (!stillInDepartment) throw new Error("Recipient department membership changed. Refresh and try again.");
      await User.updateOne({ _id: recipient._id }, { $inc: { creditPoints: points } }, { session });
      await DepartmentWalletTransaction.create([{ department: department._id, wallet: wallet._id, type: "credit_transfer", direction: "debit", points, reference: financeRef("DEPT-TRANSFER"), initiatedBy: idOf(req.user), recipient: recipient._id, status: "successful", completedAt: new Date(), description: `Credit points transferred to ${recipient.fullname || recipient.username}`, metadata: { recipientUsername: recipient.username, recipientUserId: recipient.studentId || recipient.username } }], { session });
    });
    res.json({ success: true, message: `${points.toLocaleString()} credit points transferred to ${recipient.fullname || recipient.username}`, wallet: await DepartmentWallet.findOne({ department: department._id }), recipient: { fullname: recipient.fullname, username: recipient.username, studentId: recipient.studentId } });
  } catch (error) { res.status(error.status || 500).json({ success: false, message: error.message || "Unable to transfer credit points" }); }
  finally { await session.endSession(); }
});

// Department-owned course catalogue. Every course is scoped by department, level, semester and session.
router.get("/:slug/courses", requireAuth, async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department))) return res.status(403).json({ success: false, message: "You are not assigned to this department" });
    const courses = await Course.find({ departmentId: department._id }).sort({ level: 1, semester: 1, courseCode: 1, title: 1 }).lean();
    res.json({ success: true, courses });
  } catch (error) { res.status(500).json({ success: false, message: "Unable to load courses" }); }
});
router.post("/:slug/courses", requireAuth, resourceUpload.any(), async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin", "editor"]))) return res.status(403).json({ success: false, message: "Only department admins and editors can manage courses" });
    const courseCode = clean(req.body.courseCode).toUpperCase();
    const title = clean(req.body.title);
    if (!courseCode || !title) return res.status(400).json({ success: false, message: "Course code and title are required" });
    let topics = req.body.topics || [];
    if (typeof topics === "string") topics = JSON.parse(topics);
    if (!Array.isArray(topics) || topics.length > 200) return res.status(400).json({ success: false, message: "Add no more than 200 course topics" });
    const uploadedFiles = req.files || [];
    topics = topics.map((topic, index) => {
      const attachment = uploadedFiles.find(file => file.fieldname === topic.fileField);
      const resources = Array.isArray(topic.resources) ? topic.resources.slice(0, 50).map(r => ({ title: clean(r?.title).slice(0, 220), type: clean(r?.type).slice(0, 40), url: clean(r?.url), description: clean(r?.description).slice(0, 2000) })) : [];
      if (attachment?.publicUrl) resources.push({ title: attachment.originalname, type: attachment.mimetype || "document", url: attachment.publicUrl, description: "Course topic attachment" });
      return { title: clean(topic?.title).slice(0, 220), order: Number(topic?.order ?? index + 1), description: clean(topic?.description).slice(0, 5000), content: String(topic?.content || "").slice(0, 50000), objectives: Array.isArray(topic?.objectives) ? topic.objectives.map(x => clean(x).slice(0, 500)).filter(Boolean).slice(0, 30) : [], resources };
    }).filter(topic => topic.title);
    const filter = { departmentId: department._id, courseCode, level: clean(req.body.level), semester: clean(req.body.semester), academicYear: clean(req.body.academicYear) };
    const update = { ...filter, title, description: clean(req.body.description), creditUnits: Math.max(0, Math.min(12, Number(req.body.creditUnits) || 0)), topics, published: String(req.body.published).toLowerCase() === "true" || req.body.published === true, visibility: "department", department: department.name, faculty: String(department.faculty || ""), createdBy: req.user._id || req.user.id };
    const course = await Course.findOneAndUpdate(filter, { $set: update }, { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true });
    res.status(201).json({ success: true, course });
  } catch (error) { res.status(400).json({ success: false, message: error.message || "Unable to save course" }); }
});

// Update and delete a department-owned course, including its nested topic outline.
router.patch("/:slug/courses/:courseId", requireAuth, resourceUpload.any(), async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin", "editor"]))) return res.status(403).json({ success: false, message: "Only department admins and editors can manage courses" });
    if (!mongoose.Types.ObjectId.isValid(String(req.params.courseId))) return res.status(400).json({ success: false, message: "Invalid course ID" });
    const course = await Course.findOne({ _id: req.params.courseId, departmentId: department._id });
    if (!course) return res.status(404).json({ success: false, message: "Course not found in this department" });
    const fields = ["courseCode", "title", "description", "level", "semester", "academicYear", "creditUnits", "published"];
    for (const field of fields) if (Object.hasOwn(req.body, field)) course[field] = field === "courseCode" ? clean(req.body[field]).toUpperCase() : field === "creditUnits" ? Math.max(0, Math.min(12, Number(req.body[field]) || 0)) : field === "published" ? String(req.body[field]).toLowerCase() === "true" || req.body[field] === true : req.body[field];
    if (!course.courseCode || !course.title) return res.status(400).json({ success: false, message: "Course code and title are required" });
    if (Object.hasOwn(req.body, "topics")) {
      let topics = req.body.topics;
      if (typeof topics === "string") topics = JSON.parse(topics);
      if (!Array.isArray(topics) || topics.length > 200) return res.status(400).json({ success: false, message: "Add no more than 200 course topics" });
      const uploadedFiles = req.files || [];
      const previousTopics = course.topics || [];
      course.topics = topics.map((topic, index) => {
        const old = previousTopics.find(item => clean(item.title).toLowerCase() === clean(topic?.title).toLowerCase());
        const attachment = uploadedFiles.find(file => file.fieldname === topic.fileField);
        const resources = Array.isArray(topic.resources) ? topic.resources.slice(0, 50).map(r => ({ title: clean(r?.title).slice(0, 220), type: clean(r?.type).slice(0, 40), url: clean(r?.url), description: clean(r?.description).slice(0, 2000) })) : (old?.resources || []);
        if (attachment?.publicUrl) resources.push({ title: attachment.originalname, type: attachment.mimetype || "document", url: attachment.publicUrl, description: "Course topic attachment" });
        return { title: clean(topic?.title).slice(0, 220), order: Number(topic?.order ?? index + 1), description: clean(topic?.description).slice(0, 5000), content: String(topic?.content || "").slice(0, 50000), objectives: Array.isArray(topic?.objectives) ? topic.objectives.map(x => clean(x).slice(0, 500)).filter(Boolean).slice(0, 30) : [], resources };
      }).filter(topic => topic.title);
    }
    const duplicate = await Course.findOne({ _id: { $ne: course._id }, departmentId: department._id, courseCode: course.courseCode, level: course.level, semester: course.semester, academicYear: course.academicYear }).select("_id").lean();
    if (duplicate) return res.status(409).json({ success: false, message: "A course with this code, level, semester and session already exists" });
    await course.save();
    res.json({ success: true, course });
  } catch (error) { res.status(400).json({ success: false, message: error.message || "Unable to update course" }); }
});
router.delete("/:slug/courses/:courseId", requireAuth, async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin", "editor"]))) return res.status(403).json({ success: false, message: "Only department admins and editors can delete courses" });
    const result = await Course.deleteOne({ _id: req.params.courseId, departmentId: department._id });
    if (!result.deletedCount) return res.status(404).json({ success: false, message: "Course not found in this department" });
    res.json({ success: true, message: "Course and its topic outline deleted" });
  } catch (error) { res.status(400).json({ success: false, message: error.message }); }
});

// Create/update/delete academic content metadata. Lecturers may manage resources; editors/admins may manage all types.
router.post("/:slug/content", requireAuth, resourceUpload.single("file"), async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin", "lecturer", "editor"]))) return res.status(403).json({ success: false, message: "Insufficient department permissions" });
    const { type, title } = req.body;
    const allowedTypes = ["note", "resource", "video", "audio", "image", "past_question", "link"];
    if (!allowedTypes.includes(type) || !clean(title)) return res.status(400).json({ success: false, message: "Valid content type and title are required" });
    const file = req.file;
    const uploadedUrl = file?.publicUrl || "";
    const item = await DepartmentContent.create({
      departmentId: department._id, type, title: clean(title), description: clean(req.body.description),
      courseCode: clean(req.body.courseCode), topic: clean(req.body.topic), level: clean(req.body.level), semester: clean(req.body.semester),
      academicYear: clean(req.body.academicYear), url: clean(req.body.url), fileUrl: uploadedUrl || clean(req.body.fileUrl),
      fileName: file?.originalname || "", fileMime: file?.mimetype || "", fileSize: file?.size || 0,
      mediaType: file ? (file.mimetype.startsWith("video/") ? "video" : file.mimetype.startsWith("audio/") ? "audio" : file.mimetype.startsWith("image/") ? "image" : "document") : (allowedTypes.includes(type) && ["audio", "image", "video"].includes(type) ? type : "link"),
      published: String(req.body.published).toLowerCase() === "true", createdBy: req.user._id || req.user.id
    });
    res.status(201).json({ success: true, content: item });
  } catch (error) { res.status(400).json({ success: false, message: error.message }); }
});
router.patch("/:slug/content/:contentId", requireAuth, resourceUpload.single("file"), async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin", "lecturer", "editor"]))) return res.status(403).json({ success: false, message: "Insufficient department permissions" });
    const item = await DepartmentContent.findOne({ _id: req.params.contentId, departmentId: department._id });
    if (!item) return res.status(404).json({ success: false, message: "Content not found in this department" });
    const fields = ["type", "title", "description", "courseCode", "topic", "level", "semester", "academicYear", "url", "fileUrl", "published"];
    for (const field of fields) if (Object.hasOwn(req.body, field)) item[field] = field === "published" ? String(req.body[field]).toLowerCase() === "true" || req.body[field] === true : req.body[field];
    if (req.file) {
      item.fileUrl = req.file.publicUrl || item.fileUrl;
      item.fileName = req.file.originalname || item.fileName;
      item.fileMime = req.file.mimetype || item.fileMime;
      item.fileSize = req.file.size || item.fileSize;
      item.mediaType = req.file.mimetype?.startsWith("video/") ? "video" : req.file.mimetype?.startsWith("audio/") ? "audio" : req.file.mimetype?.startsWith("image/") ? "image" : "document";
    }
    item.updatedBy = req.user._id || req.user.id;
    await item.save();
    res.json({ success: true, content: item });
  } catch (error) { res.status(400).json({ success: false, message: error.message }); }
});
router.delete("/:slug/content/:contentId", requireAuth, async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin", "editor"]))) return res.status(403).json({ success: false, message: "Only department admins and editors can delete content" });
    const result = await DepartmentContent.deleteOne({ _id: req.params.contentId, departmentId: department._id });
    if (!result.deletedCount) return res.status(404).json({ success: false, message: "Content not found in this department" });
    res.json({ success: true, message: "Department content deleted" });
  } catch (error) { res.status(400).json({ success: false, message: error.message }); }
});

// Link an existing platform resource/note/past-question record to this department.
// The original upload/storage endpoints remain unchanged; this endpoint adds department ownership.
router.post("/:slug/link-existing", requireAuth, async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin", "lecturer", "editor"]))) return res.status(403).json({ success: false, message: "Insufficient department permissions" });
    const modelMap = { Resource, LectureNote, PastQuestion };
    const Model = modelMap[req.body.model];
    if (!Model || !mongoose.Types.ObjectId.isValid(String(req.body.recordId))) return res.status(400).json({ success: false, message: "Supported model and valid recordId are required" });
    const record = await Model.findById(req.body.recordId);
    if (!record) return res.status(404).json({ success: false, message: "Academic record not found" });
    const owner = record.uploadedBy || record.author;
    if (!globalAdmin(req.user) && owner && String(owner) !== idOf(req.user)) return res.status(403).json({ success: false, message: "You can only link records you own" });
    if (record.departmentId && String(record.departmentId) !== String(department._id)) return res.status(409).json({ success: false, message: "This record already belongs to another department" });
    record.departmentId = department._id;
    await record.save();
    res.json({ success: true, model: req.body.model, record });
  } catch (error) { res.status(400).json({ success: false, message: error.message }); }
});


// Search the central examination bank by exact access code or course/subject code.
router.get("/:slug/examinations/search", requireAuth, async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin", "lecturer", "editor"]))) return res.status(403).json({ success: false, message: "Insufficient department permissions" });
    const q = clean(req.query.q);
    if (q.length < 2) return res.json({ success: true, examinations: [] });
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const exams = await ExamSet.find({ $or: [{ accessCode: q }, { subject: new RegExp(escaped, "i") }, { title: new RegExp(escaped, "i") }] })
      .populate("createdBy", "fullname username studentId role").limit(20).lean();
    res.json({ success: true, examinations: exams.map(exam => ({
      _id: exam._id, title: exam.title, subject: exam.subject, accessCode: exam.accessCode,
      examType: exam.examType, departmentId: exam.departmentId,
      creator: exam.createdBy ? { fullname: exam.createdBy.fullname, username: exam.createdBy.username, userId: exam.createdBy.studentId || exam.createdBy.username } : null,
      creatorIsDepartmentAdmin: (department.staff || []).some(st => st.role === "department_admin" && idOf(st.user) === String(exam.createdBy?._id)),
      attached: String(exam.departmentId || "") === String(department._id)
    })) });
  } catch (error) { res.status(500).json({ success: false, message: "Unable to search examinations" }); }
});

// Attach an existing central ExamSet to a department without creating a second exam engine.
router.post("/:slug/examinations/:examId/attach", requireAuth, async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin", "lecturer", "editor"]))) return res.status(403).json({ success: false, message: "Insufficient department permissions" });
    const exam = await ExamSet.findById(req.params.examId);
    if (!exam) return res.status(404).json({ success: false, message: "Examination not found" });
    const creatorIsDepartmentAdmin = (department.staff || []).some(st => st.role === "department_admin" && idOf(st.user) === String(exam.createdBy));
    const currentRole = (department.staff || []).find(st => String(st.user) === idOf(req.user))?.role;
    // A department administrator may attach any matching exam to curate/upload questions.
    // Other staff may attach only an exam created by a user who is a department administrator.
    if (!globalAdmin(req.user) && currentRole !== "department_admin" && !creatorIsDepartmentAdmin)
      return res.status(403).json({ success: false, message: "The exam creator must have department administrator access, or a department administrator must attach it to enable departmental question management." });
    if (exam.departmentId && String(exam.departmentId) !== String(department._id)) return res.status(409).json({ success: false, message: "This examination already belongs to another department" });
    exam.departmentId = department._id;
    await exam.save();
    res.json({ success: true, examination: exam });
  } catch (error) { res.status(400).json({ success: false, message: error.message }); }
});

// Remove an examination from this department without deleting the central exam or its questions.
router.delete("/:slug/examinations/:examId", requireAuth, async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin", "editor"]))) return res.status(403).json({ success: false, message: "Only department admins and editors can remove examinations" });
    const exam = await ExamSet.findOne({ _id: req.params.examId, departmentId: department._id });
    if (!exam) return res.status(404).json({ success: false, message: "Examination not found in this department" });
    exam.departmentId = null;
    await exam.save();
    res.json({ success: true, message: "Examination removed from this department" });
  } catch (error) { res.status(400).json({ success: false, message: error.message }); }
});

// Announcements.
router.post("/:slug/announcements", requireAuth, async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin", "editor"]))) return res.status(403).json({ success: false, message: "Only department admins and editors can publish announcements" });
    if (!clean(req.body.title) || !clean(req.body.body)) return res.status(400).json({ success: false, message: "Announcement title and body are required" });
    department.announcements.push({ title: clean(req.body.title), body: clean(req.body.body), pinned: req.body.pinned === true, published: req.body.published !== false, createdBy: req.user._id || req.user.id });
    await department.save();
    res.status(201).json({ success: true, announcements: department.announcements });
  } catch (error) { res.status(400).json({ success: false, message: error.message }); }
});
router.patch("/:slug/announcements/:announcementId", requireAuth, async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin", "editor"]))) return res.status(403).json({ success: false, message: "Insufficient department permissions" });
    const item = department.announcements.id(req.params.announcementId);
    if (!item) return res.status(404).json({ success: false, message: "Announcement not found" });
    for (const field of ["title", "body", "pinned", "published"]) if (Object.hasOwn(req.body, field)) item[field] = req.body[field];
    item.updatedAt = new Date();
    await department.save();
    res.json({ success: true, announcement: item });
  } catch (error) { res.status(400).json({ success: false, message: error.message }); }
});
router.delete("/:slug/announcements/:announcementId", requireAuth, async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin", "editor"]))) return res.status(403).json({ success: false, message: "Insufficient department permissions" });
    department.announcements = department.announcements.filter(item => String(item._id) !== req.params.announcementId);
    await department.save();
    res.json({ success: true, announcements: department.announcements });
  } catch (error) { res.status(400).json({ success: false, message: error.message }); }
});


// ---------------------------------------------------------------------------
// e-Classroom: lecturer-created courses for a department, student enrolment,
// and enrolled-student classroom access. Lecturer membership is always checked
// against the Department.staff records; browser-supplied department/role data
// is never trusted.
// ---------------------------------------------------------------------------
async function findDepartmentLecturerCourse(slug, courseId) {
  const department = await getDepartment(slug);
  if (!department || department.published === false) return { department: null, lecturer: null, course: null };
  await department.populate([{ path: "institution", select: "name abbreviation" }, { path: "faculty", select: "name" }]);
  const lecturerIds = (department.staff || [])
    .filter(member => member.role === "lecturer" && member.user)
    .map(member => member.user);
  if (!lecturerIds.length || !mongoose.Types.ObjectId.isValid(String(courseId))) {
    return { department, lecturer: null, course: null };
  }
  const lecturer = await User.findOne({ _id: { $in: lecturerIds }, "courses._id": courseId })
    .select("fullname username email profilePicture avatar photo courses")
    .lean();
  const course = lecturer?.courses?.find(item => String(item._id) === String(courseId)) || null;
  return { department, lecturer, course };
}
function eClassroomCoursePayload(department, lecturer, course) {
  const lecturerName = lecturer?.fullname || lecturer?.fullName || lecturer?.username || "Department lecturer";
  return {
    _id: String(course._id), title: course.title || "Untitled course", code: course.code || "",
    description: course.description || "", level: course.level || "", section: course.section || course.level || "",
    department: { _id: String(department._id), name: department.name, slug: department.slug },
    institution: department.institution?.name || department.institutionName || "",
    faculty: department.faculty?.name || "",
    lecturer: { _id: String(lecturer._id), name: lecturerName, photo: lecturer.profilePicture || lecturer.avatar || lecturer.photo || "" },
    studentsCount: Array.isArray(course.students) ? course.students.length : 0,
    resourcesCount: Array.isArray(course.resources) ? course.resources.length : 0,
    createdAt: course.createdAt || null
  };
}

router.get("/e-classroom/:slug/courses", async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department || department.published === false) return res.status(404).json({ success: false, message: "Department not found" });
    await department.populate([{ path: "institution", select: "name abbreviation" }, { path: "faculty", select: "name" }]);
    const lecturerIds = (department.staff || []).filter(member => member.role === "lecturer" && member.user).map(member => member.user);
    if (!lecturerIds.length) return res.json({ success: true, department: { name: department.name, slug: department.slug }, courses: [] });
    const lecturers = await User.find({ _id: { $in: lecturerIds } })
      .select("fullname username email profilePicture avatar photo courses")
      .lean();
    const courses = [];
    for (const lecturer of lecturers) {
      for (const course of lecturer.courses || []) {
        if (!course?._id) continue;
        courses.push(eClassroomCoursePayload(department, lecturer, course));
      }
    }
    courses.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    res.set("Cache-Control", "no-store");
    return res.json({ success: true, department: { name: department.name, slug: department.slug }, courses });
  } catch (error) {
    console.error("e-Classroom course listing error:", error);
    return res.status(500).json({ success: false, message: "Unable to load e-Classroom courses" });
  }
});

router.get("/e-classroom/:slug/courses/:courseId", optionalAuth, async (req, res) => {
  try {
    const { department, lecturer, course } = await findDepartmentLecturerCourse(req.params.slug, req.params.courseId);
    if (!department || !course) return res.status(404).json({ success: false, message: "This course is no longer available in this department" });
    const payload = eClassroomCoursePayload(department, lecturer, course);
    const studentId = req.user?.id || req.user?._id;
    payload.isEnrolled = Boolean(studentId && (course.students || []).some(id => String(id?._id || id) === String(studentId)));
    payload.resources = payload.isEnrolled ? (course.resources || []).map(resource => ({
      _id: String(resource._id || ""), name: resource.name || resource.label || "Course material",
      mimeType: resource.mimeType || "", url: resource.url || "", uploadedAt: resource.uploadedAt || null
    })) : [];
    res.set("Cache-Control", "no-store");
    return res.json({ success: true, course: payload });
  } catch (error) {
    console.error("e-Classroom course details error:", error);
    return res.status(500).json({ success: false, message: "Unable to load course details" });
  }
});

router.post("/e-classroom/:slug/courses/:courseId/enroll", authenticate, requireAccountActivation, async (req, res) => {
  try {
    const studentId = req.user?.id || req.user?._id;
    if (!studentId) return res.status(401).json({ success: false, message: "Please sign in to enrol" });
    const student = await User.findById(studentId).select("_id role fullname username email studentId level department faculty active status");
    if (!student || student.active === false || student.status === "banned") return res.status(403).json({ success: false, message: "This student account is unavailable" });
    if (String(student.role || "").toLowerCase() !== "student") return res.status(403).json({ success: false, message: "Only student accounts can enrol in e-Classroom courses" });
    const { department, lecturer, course } = await findDepartmentLecturerCourse(req.params.slug, req.params.courseId);
    if (!department || !course) return res.status(404).json({ success: false, message: "This course is no longer available" });
    course.students = Array.isArray(course.students) ? course.students : [];
    if (course.students.some(id => String(id?._id || id) === String(student._id))) {
      return res.json({ success: true, alreadyEnrolled: true, message: "You are already enrolled in this course", courseId: String(course._id) });
    }
    const update = await User.updateOne(
      { _id: lecturer._id, "courses._id": course._id },
      { $addToSet: { "courses.$.students": student._id } }
    );
    if (!update.matchedCount) return res.status(404).json({ success: false, message: "Course not found" });
    return res.status(201).json({
      success: true, message: "You have successfully enrolled in this course",
      courseId: String(course._id), student: { id: String(student._id), name: student.fullname || student.username, email: student.email || "", studentId: student.studentId || "" }
    });
  } catch (error) {
    console.error("e-Classroom enrolment error:", error);
    return res.status(500).json({ success: false, message: "Unable to complete enrolment. Please try again." });
  }
});

router.get("/e-classroom/:slug/courses/:courseId/classroom", authenticate, requireAccountActivation, async (req, res) => {
  try {
    const studentId = req.user?.id || req.user?._id;
    const student = await User.findById(studentId).select("_id role active status");
    if (!student || String(student.role || "").toLowerCase() !== "student" || student.active === false || student.status === "banned") {
      return res.status(403).json({ success: false, message: "A valid student account is required" });
    }
    const { department, lecturer, course } = await findDepartmentLecturerCourse(req.params.slug, req.params.courseId);
    if (!department || !course) return res.status(404).json({ success: false, message: "Course not found" });
    const enrolled = (course.students || []).some(id => String(id?._id || id) === String(studentId));
    if (!enrolled) return res.status(403).json({ success: false, message: "Enrol in this course before opening its classroom" });
    const payload = eClassroomCoursePayload(department, lecturer, course);
    payload.resources = (course.resources || []).map(resource => ({
      _id: String(resource._id || ""), name: resource.name || resource.label || "Course material",
      mimeType: resource.mimeType || "", url: resource.url || "", uploadedAt: resource.uploadedAt || null
    }));
    return res.json({ success: true, course: payload });
  } catch (error) {
    console.error("e-Classroom classroom access error:", error);
    return res.status(500).json({ success: false, message: "Unable to open this classroom" });
  }
});

export default router;
