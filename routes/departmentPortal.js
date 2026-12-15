import express from "express";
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
import { resourceUpload } from "../middleware/upload.js";

const router = express.Router();

// Older departments were created before the portal's published flag existed.
// Treat a missing flag as published, while continuing to hide departments
// that an administrator has explicitly set to published: false.
const publicDepartmentFilter = {
  $or: [{ published: true }, { published: { $exists: false } }]
};
const idOf = user => String(user?._id || user?.id || "");
const globalAdmin = user => ["admin", "superadmin"].includes(String(user?.role || "").toLowerCase());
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
      .select("name slug faculty institution subtitle description welcomeMessage logo backgroundImage accentColor contactEmail contactPhone website courses executives announcements published")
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
      .select("name slug faculty institution subtitle description welcomeMessage logo backgroundImage accentColor contactEmail contactPhone website courses executives announcements published")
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
    await department.populate("staff.user", "fullname username studentId email role active status");
    if (!(await membership(req, department))) return res.status(403).json({ success: false, message: "You are not assigned to this department" });
    const [contentCount, examCount, courseCount] = await Promise.all([
      DepartmentContent.countDocuments({ departmentId: department._id }),
      ExamSet.countDocuments({ departmentId: department._id }),
      Course.countDocuments({ departmentId: department._id })
    ]);
    const staffRole = department.staff.find(s => idOf(s.user) === idOf(req.user))?.role || (globalAdmin(req.user) ? "global_admin" : "");
    res.json({ success: true, department, permissions: { role: staffRole }, stats: { content: contentCount, examinations: examCount, courses: courseCount, announcements: department.announcements.length } });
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
    if (!globalAdmin(req.user)) return res.status(403).json({ success: false, message: "Only platform administrators can search staff accounts" });
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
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
    if (!globalAdmin(req.user)) return res.status(403).json({ success: false, message: "Only platform administrators can invite department staff" });
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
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
        meta: { pendingDepartmentRole: role }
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
      department.pendingStaffInvitations.push({ user: user._id, role, tokenHash: crypto.createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now()+48*60*60*1000) });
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
    const password = String(req.body.password || "");
    if (password.length < 10) return res.status(400).json({ success: false, message: "Choose a password with at least 10 characters" });
    user.password = await bcrypt.hash(password, 12); user.resetPasswordToken = undefined; user.resetPasswordExpires = undefined;
    user.active = true; user.approved = true; user.status = "active"; user.emailVerified = true; user.userType = "staff";
    await user.save();
    department.staff.push({ user: user._id, role: user.meta?.pendingDepartmentRole || "editor" });
    await department.save();
    res.json({ success: true, message: "Account verified and staff invitation accepted. You can now sign in." });
  } catch (error) { res.status(400).json({ success: false, message: error.message }); }
});

// Assign / update department staff. Only global administrators can grant access.
router.post("/:slug/staff", requireAuth, async (req, res) => {
  return res.status(410).json({ success: false, message: "Direct staff assignment is disabled. Use the email invitation workflow so the user can verify and accept access." });
});
router.delete("/:slug/staff/:userId", requireAuth, async (req, res) => {
  try {
    if (!globalAdmin(req.user)) return res.status(403).json({ success: false, message: "Only platform administrators can remove department staff" });
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    department.staff = department.staff.filter(item => String(item.user) !== String(req.params.userId));
    await department.save();
    res.json({ success: true, staff: department.staff });
  } catch (error) { res.status(400).json({ success: false, message: error.message }); }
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

export default router;
