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
import authMiddleware from "../middleware/auth.js";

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
  const entry = department.staff.find(item => String(item.user) === idOf(req.user));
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
      .select("name slug faculty institution subtitle description welcomeMessage logo backgroundImage accentColor contactEmail contactPhone website courses announcements published")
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
      Course.find({ departmentId: department._id, published: true }).select("title slug description level semester academicYear imageUrl cover createdAt").sort({ level: 1, semester: 1, title: 1 }).lean(),
      Resource.find({ departmentId: department._id }).select("title description type course link fileId fileMime fileSize downloads createdAt").sort({ createdAt: -1 }).limit(100).lean(),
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
      .select("name slug faculty institution subtitle description welcomeMessage logo backgroundImage accentColor contactEmail contactPhone website courses announcements published")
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
      Course.find({ departmentId: department._id, published: true }).select("title slug description level semester academicYear imageUrl cover createdAt").sort({ level: 1, semester: 1, title: 1 }).lean(),
      Resource.find({ departmentId: department._id }).select("title description type course link fileId fileMime fileSize downloads createdAt").sort({ createdAt: -1 }).limit(100).lean(),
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
    if (!(await membership(req, department))) return res.status(403).json({ success: false, message: "You are not assigned to this department" });
    const [contentCount, examCount, courseCount] = await Promise.all([
      DepartmentContent.countDocuments({ departmentId: department._id }),
      ExamSet.countDocuments({ departmentId: department._id }),
      Course.countDocuments({ departmentId: department._id })
    ]);
    const staffRole = department.staff.find(s => String(s.user) === idOf(req.user))?.role || (globalAdmin(req.user) ? "global_admin" : "");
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

// Assign / update department staff. Only global administrators can grant access.
router.post("/:slug/staff", requireAuth, async (req, res) => {
  try {
    if (!globalAdmin(req.user)) return res.status(403).json({ success: false, message: "Only platform administrators can assign department staff" });
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    const { userId, role } = req.body;
    if (!mongoose.Types.ObjectId.isValid(String(userId)) || !["department_admin", "lecturer", "editor"].includes(role)) return res.status(400).json({ success: false, message: "A valid userId and department role are required" });
    const existing = department.staff.find(item => String(item.user) === String(userId));
    if (existing) existing.role = role;
    else department.staff.push({ user: userId, role });
    await department.save();
    res.json({ success: true, staff: department.staff });
  } catch (error) { res.status(400).json({ success: false, message: error.message }); }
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

// Create/update/delete academic content metadata. Lecturers may manage resources; editors/admins may manage all types.
router.post("/:slug/content", requireAuth, async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin", "lecturer", "editor"]))) return res.status(403).json({ success: false, message: "Insufficient department permissions" });
    const { type, title } = req.body;
    const allowedTypes = ["note", "resource", "video", "past_question", "link"];
    if (!allowedTypes.includes(type) || !clean(title)) return res.status(400).json({ success: false, message: "Valid content type and title are required" });
    const item = await DepartmentContent.create({
      departmentId: department._id, type, title: clean(title), description: clean(req.body.description),
      courseCode: clean(req.body.courseCode), level: clean(req.body.level), semester: clean(req.body.semester),
      academicYear: clean(req.body.academicYear), url: clean(req.body.url), fileUrl: clean(req.body.fileUrl),
      published: req.body.published === true, createdBy: req.user._id || req.user.id
    });
    res.status(201).json({ success: true, content: item });
  } catch (error) { res.status(400).json({ success: false, message: error.message }); }
});
router.patch("/:slug/content/:contentId", requireAuth, async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin", "lecturer", "editor"]))) return res.status(403).json({ success: false, message: "Insufficient department permissions" });
    const item = await DepartmentContent.findOne({ _id: req.params.contentId, departmentId: department._id });
    if (!item) return res.status(404).json({ success: false, message: "Content not found in this department" });
    const fields = ["title", "description", "courseCode", "level", "semester", "academicYear", "url", "fileUrl", "published"];
    for (const field of fields) if (Object.hasOwn(req.body, field)) item[field] = req.body[field];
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

// Attach an existing central ExamSet to a department without creating a second exam engine.
router.post("/:slug/examinations/:examId/attach", requireAuth, async (req, res) => {
  try {
    const department = await getDepartment(req.params.slug);
    if (!department) return res.status(404).json({ success: false, message: "Department not found" });
    if (!(await membership(req, department, ["department_admin", "lecturer", "editor"]))) return res.status(403).json({ success: false, message: "Insufficient department permissions" });
    const exam = await ExamSet.findById(req.params.examId);
    if (!exam) return res.status(404).json({ success: false, message: "Examination not found" });
    if (!globalAdmin(req.user) && String(exam.createdBy) !== idOf(req.user)) return res.status(403).json({ success: false, message: "You can only attach examinations you own" });
    if (exam.departmentId && String(exam.departmentId) !== String(department._id)) return res.status(409).json({ success: false, message: "This examination already belongs to another department" });
    exam.departmentId = department._id;
    await exam.save();
    res.json({ success: true, examination: exam });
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
