import express from "express";
import bcrypt from "bcryptjs";
import User from "../models/User.js";
import BloggerDashboard from "../models/BloggerDashboard.js";
import mongoose from "mongoose";
import Faculty from "../models/Faculty.js";
import Department from "../models/Department.js";
import Institution from "../models/Institution.js";
import crypto from "crypto";
import Task from "../models/Task.js";
import CreditTransaction from "../models/CreditTransaction.js";
import Withdrawal from "../models/Withdrawal.js";
import { authenticate, authorizeRole } from "../middleware/authenticate.js";
const router = express.Router();
function isObjectId(id) {
  return mongoose.Types.ObjectId.isValid(id);
}
router.get("/", async (req, res) => {
  const filter = {};
  if (req.query.role) filter.role = req.query.role;
  if (req.query.faculty) {
    const facultyValue = req.query.faculty.trim();
    if (/^[0-9a-fA-F]{24}$/.test(facultyValue)) {
      filter.$or = [
        { faculty: facultyValue },
        { faculty: facultyValue }
      ];
    } else if (facultyValue !== "") {
      const fac = await Faculty.findOne({ name: facultyValue });
      if (fac) {
        filter.$or = [
          { faculty: fac._id },
          { faculty: facultyValue }
        ];
      } else {
        return res.json([]);
      }
    }
  }
  if (req.query.department) {
    const departmentValue = req.query.department.trim();
    if (/^[0-9a-fA-F]{24}$/.test(departmentValue)) {
      filter.$or = filter.$or || [];
      filter.$or.push({ department: departmentValue }, { department: departmentValue });
    } else if (departmentValue !== "") {
      const dept = await Department.findOne({ name: departmentValue });
      if (dept) {
        filter.$or = filter.$or || [];
        filter.$or.push({ department: dept._id }, { department: departmentValue });
      } else {
        return res.json([]);
      }
    }
  }
  try {
    const users = await User.find(filter)
      .select("-password")
      .sort({ createdAt: -1 });
    for (const user of users) {
      if (typeof user.faculty === "string") {
        user.faculty = { name: user.faculty };
      }
      if (typeof user.department === "string") {
        user.department = { name: user.department };
      }
      if (
        typeof user.faculty === "object" &&
        user.faculty !== null &&
        !user.faculty._id &&
        !user.faculty.name
      ) {
        user.faculty = "";
      }
      if (
        typeof user.department === "object" &&
        user.department !== null &&
        !user.department._id &&
        !user.department.name
      ) {
        user.department = "";
      }
      if (
        typeof user.faculty === "object" &&
        user.faculty !== null &&
        !user.faculty._id &&
        typeof user.faculty.name === "string"
      ) {
      }
      if (
        typeof user.department === "object" &&
        user.department !== null &&
        !user.department._id &&
        typeof user.department.name === "string"
      ) {
      }
    }
    const usersToPopulate = users.filter(u =>
      mongoose.Types.ObjectId.isValid(u.faculty) ||
      mongoose.Types.ObjectId.isValid(u.department)
    );
    await User.populate(usersToPopulate, [
      {
        path: "faculty",
        select: "name"
      },
      {
        path: "department",
        select: "name"
      }
    ]);
    const data = users.map(u => u.toObject());
    res.json(data);
  } catch (err) {
    res.status(500).json({ message: err.message || "Server error" });
  }
});
// Return the canonical institution catalogue and ensure its entries exist in MongoDB.
// The dropdown receives database IDs; clients must never submit institution names as references.
const NIGERIAN_INSTITUTION_NAMES = [
  "Abia State University (ABSU)",
  "Abubakar Tafawa Balewa University (ATBU)",
  "Achievers University",
  "Adamawa State University (ADSU)",
  "Adekunle Ajasin University (AAUA)",
  "Adeleke University",
  "African University of Science and Technology (AUST)",
  "Ahmadu Bello University (ABU)",
  "Ajayi Crowther University",
  "Akwa Ibom State University (AKSU)",
  "Al-Hikmah University",
  "American University of Nigeria (AUN)",
  "Anchor University",
  "Arthur Jarvis University",
  "Auchi Polytechnic",
  "Augustine University",
  "Babcock University",
  "Bauchi State University (BASUG)",
  "Bayero University Kano (BUK)",
  "Baze University",
  "Bells University of Technology",
  "Benson Idahosa University",
  "Benue State University (BSU)",
  "Bingham University",
  "Bowen University",
  "Caleb University",
  "Caritas University",
  "Chrisland University",
  "Christopher University",
  "Clifford University",
  "Coal City University",
  "College of Education, Warri",
  "Covenant University",
  "Crawford University",
  "Crescent University",
  "Cross River University of Technology (UNICROSS)",
  "Delta State University, Abraka (DELSU)",
  "Dennis Osadebay University",
  "Dominican University, Ibadan",
  "Ebonyi State University (EBSU)",
  "Edo State University, Uzairue",
  "Ekiti State University (EKSU)",
  "Elizade University",
  "Enugu State University of Science and Technology (ESUT)",
  "Federal Polytechnic, Ado-Ekiti",
  "Federal Polytechnic, Bauchi",
  "Federal Polytechnic, Bida",
  "Federal Polytechnic, Ede",
  "Federal Polytechnic, Ilaro",
  "Federal Polytechnic, Nekede",
  "Federal Polytechnic, Oko",
  "Federal University of Agriculture, Abeokuta (FUNAAB)",
  "Federal University of Agriculture, Makurdi",
  "Federal University of Petroleum Resources, Effurun (FUPRE)",
  "Federal University of Technology, Akure (FUTA)",
  "Federal University of Technology, Minna (FUTMINNA)",
  "Federal University of Technology, Owerri (FUTO)",
  "Federal University, Birnin Kebbi (FUBK)",
  "Federal University, Dutse (FUD)",
  "Federal University, Dutsin-Ma (FUDMA)",
  "Federal University, Gashua (FUGASHUA)",
  "Federal University, Gusau (FUGUS)",
  "Federal University, Kashere (FUKASHERE)",
  "Federal University, Lafia (FULAFIA)",
  "Federal University, Lokoja (FUL)",
  "Federal University, Otuoke (FUOTUOKE)",
  "Federal University, Wukari (FUWUKARI)",
  "Federal University, Ndifu-Alike (FUNAI)",
  "Federal University of Health Sciences, Otukpo",
  "Federal University of Health Sciences, Ila-Orangun",
  "Federal University of Health Sciences, Azare",
  "Federal University of Technology, Babura",
  "Fountain University",
  "Godfrey Okoye University",
  "Gregory University",
  "Hallmark University",
  "Hezekiah University",
  "Igbinedion University",
  "Ignatius Ajuru University of Education (IAUE)",
  "Imo State University (IMSU)",
  "Joseph Ayo Babalola University",
  "Kaduna State University (KASU)",
  "Kano State University of Science and Technology (KUST)",
  "Kebbi State University of Science and Technology (KSUSTA)",
  "Kings University",
  "Kogi State University, Kabba",
  "Kwara State University (KWASU)",
  "Kwararafa University",
  "Lagos State University (LASU)",
  "Lagos State University of Education (LASUED)",
  "Lagos State University of Science and Technology (LASUSTECH)",
  "Landmark University",
  "Lead City University",
  "Legacy University",
  "Madonna University",
  "McPherson University",
  "Michael Okpara University of Agriculture, Umudike (MOUAU)",
  "Michael and Cecilia Ibru University",
  "Modibbo Adama University, Yola (MAU)",
  "Mountain Top University",
  "Nasarawa State University, Keffi (NSUK)",
  "National Open University of Nigeria (NOUN)",
  "Niger Delta University (NDU)",
  "Nigerian Army University, Biu",
  "Nigerian Defence Academy (NDA)",
  "Nigerian Maritime University",
  "Nnamdi Azikiwe University (UNIZIK)",
  "Northwest University, Kano",
  "Novena University",
  "Obafemi Awolowo University (OAU)",
  "Oduduwa University",
  "Ondo State University of Medical Sciences (UNIMED)",
  "Osun State University (UNIOSUN)",
  "PAMO University of Medical Sciences",
  "Pan-Atlantic University",
  "Paul University",
  "Plateau State University (PLASU)",
  "Prince Abubakar Audu University (PAAU)",
  "Redeemer's University",
  "Renaissance University",
  "Rhema University",
  "Ritman University",
  "Rivers State University (RSU)",
  "Salem University",
  "Skyline University Nigeria",
  "Sokoto State University",
  "Southwestern University",
  "Spiritan University",
  "Tai Solarin University of Education (TASUED)",
  "Tansian University",
  "Taraba State University",
  "The Polytechnic, Ibadan",
  "Thomas Adewumi University",
  "University of Abuja (UNIABUJA)",
  "University of Benin (UNIBEN)",
  "University of Calabar (UNICAL)",
  "University of Ibadan (UI)",
  "University of Ilorin (UNILORIN)",
  "University of Jos (UNIJOS)",
  "University of Lagos (UNILAG)",
  "University of Maiduguri (UNIMAID)",
  "University of Medical Sciences, Ondo (UNIMED)",
  "University of Nigeria, Nsukka (UNN)",
  "University of Port Harcourt (UNIPORT)",
  "University of Uyo (UNIUYO)",
  "Usmanu Danfodiyo University, Sokoto (UDUS)",
  "Veritas University",
  "Wellspring University",
  "Wesley University",
  "Western Delta University",
  "Yaba College of Technology (YABATECH)",
  "Yusuf Maitama Sule University, Kano",
  "Zamfara State University",
  "Federal University of Technology, Babura (FUTB)",
  "Federal University of Education, Kano",
  "Federal University of Education, Zaria",
  "Federal University of Education, Pankshin",
  "Federal University of Education, Kontagora",
  "Federal University of Education, Abeokuta",
  "Federal University of Education, Ondo",
  "Federal University of Education, Omoku",
  "Federal University of Education, Bichi",
  "Federal University of Education, Katsina",
  "Federal University of Education, Eha-Amufu",
  "Federal University of Education, Akoka",
  "Federal University of Health Sciences, Ila-Orangun (FUHSI)",
  "Federal University of Health Sciences, Azare (FUHSA)",
  "Federal University of Health Sciences, Otukpo (FUHSO)",
  "University of Agriculture and Environmental Sciences, Umuagwo",
  "University of Delta, Agbor",
  "University of Ilesa",
  "University of Africa, Toru-Orua",
  "University of Mkar",
  "University of Maiduguri Teaching Hospital College of Nursing",
  "Abia State Polytechnic",
  "Abraham Adesanya Polytechnic",
  "Akwa Ibom State Polytechnic",
  "Benue State Polytechnic",
  "D.S. Adegbenro ICT Polytechnic",
  "Delta State Polytechnic, Otefe-Oghara",
  "Delta State Polytechnic, Ogwashi-Uku",
  "Edo State Polytechnic, Usen",
  "Gateway ICT Polytechnic, Saapade",
  "Hassan Usman Katsina Polytechnic",
  "Hussaini Adamu Federal Polytechnic",
  "Institute of Management and Technology, Enugu (IMT)",
  "Jigawa State Polytechnic",
  "Kaduna Polytechnic",
  "Kano State Polytechnic",
  "Kogi State Polytechnic",
  "Lagos State Polytechnic (legacy name)",
  "Moshood Abiola Polytechnic (MAPOLY)",
  "Niger State Polytechnic",
  "Nuhu Bamalli Polytechnic",
  "Offa Polytechnic",
  "Osun State Polytechnic, Iree",
  "Plateau State Polytechnic",
  "Ramat Polytechnic, Maiduguri",
  "Rivers State Polytechnic",
  "The Polytechnic, Ile-Ife",
  "Umaru Ali Shinkafi Polytechnic",
  " Waziri Umaru Federal Polytechnic, Birnin Kebbi",
  "Federal College of Education, Abeokuta",
  "Federal College of Education, Akoka",
  "Federal College of Education, Asaba",
  "Federal College of Education, Eha-Amufu",
  "Federal College of Education, Kano",
  "Federal College of Education, Kontagora",
  "Federal College of Education, Okene",
  "Federal College of Education, Omoku",
  "Federal College of Education, Pankshin",
  "Federal College of Education, Zaria",
  "Adeyemi College of Education",
  "Alvan Ikoku Federal University of Education",
  "Emmanuel Alayande University of Education",
  "College of Education, Agbor",
  "College of Education, Ikere-Ekiti",
  "College of Education, Minna",
  "College of Education, Oro",
  "College of Education, Zing",
  "Federal College of Education (Technical), Akoka",
  "Federal College of Education (Technical), Bichi",
  "Federal College of Education (Technical), Gombe",
  "Federal College of Education (Technical), Gusau",
  "Federal College of Education (Technical), Omoku",
  "Federal College of Education (Technical), Potiskum",
  "Federal College of Education (Technical), Umunze"
];
router.post("/institutions", authenticate, authorizeRole("admin", "superadmin"), async (req, res) => {
  try {
    const name = String(req.body.name || "").trim();
    const abbreviation = String(req.body.abbreviation || "").trim().toUpperCase();
    if (!name || !abbreviation) return res.status(400).json({ success: false, message: "Institution name and official abbreviation are required." });
    const existing = await Institution.findOne({ name: { $regex: `^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, $options: "i" } }).collation({ locale: "en", strength: 2 });
    if (existing) return res.status(409).json({ success: false, message: "This institution already exists.", institution: existing });
    const institution = await Institution.create({ name, abbreviation, domain: String(req.body.domain || "").trim() });
    res.status(201).json({ success: true, institution });
  } catch (error) { res.status(error.code === 11000 ? 409 : 400).json({ success: false, message: error.message }); }
});

router.patch("/institutions/:id", authenticate, authorizeRole("admin", "superadmin"), async (req, res) => {
  try {
    const institution = await Institution.findById(req.params.id);
    if (!institution) return res.status(404).json({ success: false, message: "Institution not found." });
    if (req.body.name !== undefined) institution.name = String(req.body.name).trim();
    if (req.body.abbreviation !== undefined) institution.abbreviation = String(req.body.abbreviation).trim().toUpperCase();
    if (req.body.domain !== undefined) institution.domain = String(req.body.domain).trim();
    await institution.save();
    res.json({ success: true, institution });
  } catch (error) { res.status(error.code === 11000 ? 409 : 400).json({ success: false, message: error.message }); }
});

router.get("/institutions", authenticate, async (req, res) => {
  try {
    const operations = NIGERIAN_INSTITUTION_NAMES.map(name => ({
      updateOne: {
        filter: { name },
        update: { $setOnInsert: { name } },
        upsert: true
      }
    }));
    try {
      await Institution.bulkWrite(operations, { ordered: false });
    } catch (seedError) {
      // Duplicate-key races can occur if two users load the catalogue simultaneously.
      if (seedError?.code !== 11000 && !seedError?.writeErrors?.every(e => e.code === 11000)) throw seedError;
    }
    const institutions = await Institution.find({})
      .select("name abbreviation slug")
      .sort({ name: 1 })
      .lean();
    res.json({ success: true, institutions: institutions.map(item => ({
      _id: String(item._id), id: String(item._id), name: item.name,
      abbreviation: item.abbreviation || "", slug: item.slug || ""
    })) });
  } catch (err) {
    console.error("GET /api/users/institutions error:", err);
    res.status(500).json({ success: false, message: "Failed to load institutions" });
  }
});

router.put("/profile", authenticate, async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({
        success: false,
        message: "Unauthorized"
      });
    }
    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found"
      });
    }
    const updates = req.body || {};
    const allowedFields = [
      "fullname",
      "phone",
      "religion",
      "level",
      "location",
      "address",
      "zip",
      "bio"
    ];
    for (const field of allowedFields) {
      if (updates[field] !== undefined) {
        user[field] = updates[field];
      }
    }
    // A student ID may be assigned once, but a previously assigned ID is immutable.
    if (updates.studentId !== undefined) {
      const requestedStudentId = String(updates.studentId || "").trim();
      const existingStudentId = String(user.studentId || "").trim();
      if (existingStudentId && requestedStudentId && requestedStudentId !== existingStudentId) {
        return res.status(403).json({
          success: false,
          code: "STUDENT_ID_LOCKED",
          message: "Your student ID has already been assigned and cannot be changed or regenerated."
        });
      }
      if (existingStudentId && !requestedStudentId) {
        return res.status(403).json({
          success: false,
          code: "STUDENT_ID_LOCKED",
          message: "Your assigned student ID cannot be removed."
        });
      }
      if (!existingStudentId && requestedStudentId) {
        user.studentId = requestedStudentId;
      }
    }
    if (updates.faculty !== undefined) {
      const value = updates.faculty;
      if (
        value === "" ||
        value === null
      ) {
        user.faculty = null;
      } else {
        const facultyId =
          typeof value === "object"
            ? value._id || value.id
            : value;
        if (
          typeof facultyId === "string" &&
          mongoose.Types.ObjectId.isValid(facultyId)
        ) {
          const faculty = await Faculty.findById(facultyId);
          if (!faculty) {
            return res.status(400).json({
              success: false,
              message: "Faculty not found"
            });
          }
          user.faculty = faculty._id;
        } else {
          const facultyName =
            typeof value === "object" ? value.name : value;
          if (
            typeof facultyName !== "string" ||
            !facultyName.trim()
          ) {
            return res.status(400).json({
              success: false,
              message: "Invalid faculty"
            });
          }
          let faculty = await Faculty.findOne({
            name: facultyName.trim()
          });
          if (!faculty) {
            return res.status(400).json({
              success: false,
              message: "Faculty not found"
            });
          }
          user.faculty = faculty._id;
        }
      }
    }
    if (updates.department !== undefined) {
      const value = updates.department;
      if (
        value === "" ||
        value === null
      ) {
        user.department = null;
      } else {
        const departmentId =
          typeof value === "object"
            ? value._id || value.id
            : value;
        if (
          typeof departmentId === "string" &&
          mongoose.Types.ObjectId.isValid(departmentId)
        ) {
          const department = await Department.findById(departmentId);
          if (!department) {
            return res.status(400).json({
              success: false,
              message: "Department not found"
            });
          }
          user.department = department._id;
        } else {
          const departmentName =
            typeof value === "object" ? value.name : value;
          if (
            typeof departmentName !== "string" ||
            !departmentName.trim()
          ) {
            return res.status(400).json({
              success: false,
              message: "Invalid department"
            });
          }
          let department = await Department.findOne({
            name: departmentName.trim()
          });
          if (!department) {
            return res.status(400).json({
              success: false,
              message: "Department not found"
            });
          }
          user.department = department._id;
        }
      }
    }
    if (updates.institution !== undefined) {
      const value = updates.institution;
      if (
        typeof value !== "string" ||
        !/^[0-9a-fA-F]{24}$/.test(value)
      ) {
        return res.status(400).json({
          success: false,
          message: "A valid institution ID is required"
        });
      }
      const institution = await Institution.findById(value).select("_id name");
      if (!institution) {
        return res.status(400).json({
          success: false,
          message: "The selected institution was not found. Please choose an institution from the list."
        });
      }
      user.institution = institution._id;
    }
    if (updates.program !== undefined) {
      if (typeof updates.program !== "string") {
        return res.status(400).json({
          success: false,
          message: "Program must be a string"
        });
      }
      user.set("program", updates.program.trim());
    }
    await user.save();
    const updatedUser = await User.findById(user._id)
      .populate("faculty", "name")
      .populate("department", "name")
      .populate("institution", "name");
    const result = updatedUser.toObject();
    result.faculty =
      updatedUser.faculty?.name ||
      (typeof updatedUser.faculty === "string"
        ? updatedUser.faculty
        : "");
    result.department =
      updatedUser.department?.name ||
      (typeof updatedUser.department === "string"
        ? updatedUser.department
        : "");
    result.institution = updatedUser.institution
      ? {
          _id: String(updatedUser.institution._id),
          id: String(updatedUser.institution._id),
          name: updatedUser.institution.name || ""
        }
      : null;
    res.json({
      success: true,
      message: "Profile updated successfully",
      user: result
    });
  } catch (err) {
    console.error("PUT /api/users/profile error:", err);
    res.status(500).json({
      success: false,
      message: err.message || "Failed to update profile"
    });
  }
});

router.get("/:id/points-history", authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const requester = req.user;
    if (!requester) return res.status(401).json({ ok: false, message: "Unauthorized" });
    if (String(requester.id) !== String(id) && !["admin", "superadmin"].includes(requester.role)) {
      return res.status(403).json({ ok: false, message: "Forbidden" });
    }
    const page = Math.max(1, parseInt(req.query.page || "1", 10));
    const limit = Math.max(1, Math.min(200, parseInt(req.query.limit || "50", 10)));
    const typeFilter = req.query.type ? String(req.query.type).toLowerCase() : null;
    const from = req.query.from ? new Date(req.query.from) : null;
    const to = req.query.to ? new Date(req.query.to) : null;
    const user = await User.findById(id).select("rewardHistory points").lean();
    if (!user) return res.status(404).json({ ok: false, message: "User not found" });
    const rh = user.rewardHistory || {};
    const entries = [];
    const pushEntry = (obj) => entries.push(obj);
    if (Array.isArray(rh.practiced)) {
      for (const p of rh.practiced) {
        pushEntry({
          id: `practiced_${p.key || ''}_${p.date ? new Date(p.date).getTime() : Math.random()}`,
          type: "practiced",
          source: p.key || null,
          points: Number(p.points || 0),
          amount: null,
          date: p.date ? new Date(p.date) : null,
          meta: {}
        });
      }
    }
    if (Array.isArray(rh.reading)) {
      for (const r of rh.reading) {
        pushEntry({
          id: `reading_${r.postId || ''}_${r.date ? new Date(r.date).getTime() : Math.random()}`,
          type: "reading",
          source: r.postId || null,
          points: Number(r.points || 0),
          amount: null,
          date: r.date ? new Date(r.date) : null,
          meta: {}
        });
      }
    }
    if (Array.isArray(rh.bonus)) {
      for (const b of rh.bonus) {
        pushEntry({
          id: `bonus_${(b.reason||'')}_${b.date ? new Date(b.date).getTime() : Math.random()}`,
          type: "bonus",
          source: b.reason || null,
          points: Number(b.points || 0),
          amount: null,
          date: b.date ? new Date(b.date) : null,
          meta: { by: b.by || null }
        });
      }
    }
    if (Array.isArray(rh.admin)) {
      for (const a of rh.admin) {
        pushEntry({
          id: `admin_${(a.reason||'')}_${a.date ? new Date(a.date).getTime() : Math.random()}`,
          type: "admin",
          source: a.reason || null,
          points: Number(a.points || 0),
          amount: null,
          date: a.date ? new Date(a.date) : null,
          meta: { by: a.by || null }
        });
      }
    }
    if (Array.isArray(rh.referrals)) {
      for (const r of rh.referrals) {
        pushEntry({
          id: `referral_${(r.referredUser||'')}_${r.date ? new Date(r.date).getTime() : Math.random()}`,
          type: "referral",
          source: r.referredUser || null,
          points: Number((r.points !== undefined) ? r.points : 10),
          amount: null,
          date: r.date ? new Date(r.date) : null,
          meta: {}
        });
      }
    }
    if (Array.isArray(rh.spent)) {
      for (const s of rh.spent) {
        pushEntry({
          id: `spent_${(s.reason||'')}_${s.date ? new Date(s.date).getTime() : Math.random()}`,
          type: "spent",
          source: s.reason || null,
          points: -Math.abs(Number(s.points || 0)),
          amount: null,
          date: s.date ? new Date(s.date) : null,
          meta: {}
        });
      }
    }
    try {
      const taskQuery = {
        user: id,
        $or: [
          { status: "done" },
          { rewardGranted: true }
        ]
      };
      if (req.query.taskActivity) {
        taskQuery.activityType = req.query.taskActivity;
      }
      const tasks = await Task.find(taskQuery)
        .select("title points completedAt updatedAt createdAt activityType _id")
        .sort({ completedAt: -1, updatedAt: -1, createdAt: -1 })
        .lean();
      for (const t of tasks) {
        const tsDate = t.completedAt || t.updatedAt || t.createdAt || null;
        pushEntry({
          id: `task_${t._id}`,
          type: "task",
          source: t._id,
          points: (typeof t.points === "number") ? t.points : 0,
          amount: null,
          date: tsDate ? new Date(tsDate) : null,
          meta: { title: t.title || null, activityType: t.activityType || null }
        });
      }
    } catch (e) {
      console.warn("points-history: Task load failed", e && e.message);
    }
    try {
      const ctQuery = { $or: [{ from: id }, { to: id }] };
      const creditTx = await CreditTransaction.find(ctQuery).sort({ createdAt: -1 }).lean();
      for (const tx of creditTx) {
        const isIn = String(tx.to) === String(id);
        pushEntry({
          id: `ct_${tx._id}`,
          type: "credit_transaction",
          source: tx.resource || null,
          points: null,
          amount: typeof tx.amount === "number" ? (isIn ? tx.amount : -Math.abs(tx.amount)) : (tx.uploaderReward || null),
          date: tx.createdAt ? new Date(tx.createdAt) : null,
          meta: {
            direction: isIn ? "in" : "out",
            uploaderReward: tx.uploaderReward || null,
            rawType: tx.type || null,
            from: tx.from || null,
            to: tx.to || null
          }
        });
      }
    } catch (e) {
      console.warn("points-history: CreditTransaction load failed", e && e.message);
    }
    try {
      const withdrawals = await Withdrawal.find({ user: id }).sort({ requestedAt: -1 }).lean();
      for (const w of withdrawals) {
        pushEntry({
          id: `withdrawal_${w._id}`,
          type: "withdrawal",
          source: null,
          points: null,
          amount: typeof w.amount === "number" ? -Math.abs(w.amount) : null,
          date: w.requestedAt ? new Date(w.requestedAt) : null,
          meta: { status: w.status || null, accountNumber: w.accountNumber || null }
        });
      }
    } catch (e) {
      console.warn("points-history: Withdrawal load failed", e && e.message);
    }
    const normalized = entries
      .map(e => ({
        id: e.id || `${e.type}_${Math.random().toString(36).slice(2,9)}`,
        type: e.type,
        source: e.source || null,
        points: (typeof e.points === "number") ? e.points : null,
        amount: (typeof e.amount === "number") ? e.amount : null,
        date: e.date || null,
        meta: e.meta || {}
      }))
      .filter(e => {
        if (from && e.date && e.date < from) return false;
        if (to && e.date && e.date > to) return false;
        if (typeFilter && e.type !== typeFilter) return false;
        return true;
      });
    normalized.sort((a, b) => {
      if (!a.date && !b.date) return 0;
      if (!a.date) return 1;
      if (!b.date) return -1;
      return b.date - a.date;
    });
    const total = normalized.length;
    const pages = Math.ceil(total / limit) || 1;
    const start = (page - 1) * limit;
    const pageItems = normalized.slice(start, start + limit);
    res.json({
      ok: true,
      meta: { total, page, limit, pages },
      balance: typeof user.points === "number" ? user.points : 0,
      data: pageItems
    });
  } catch (err) {
    console.error("GET /api/users/:id/points-history error:", err);
    res.status(500).json({ ok: false, message: err.message || "Server error" });
  }
});
router.post("/:studentId/activation-key", authenticate, authorizeRole("admin", "superadmin"), async (req, res) => {
  try {
    const studentId = req.params.studentId;
    const user = await User.findOne({ studentId });
    if (!user) return res.status(404).json({ message: "Student not found" });
    const key = crypto.randomBytes(8).toString("hex").toUpperCase();
    user.assignedActivationKey = key;
    user.activationKeyStatus = "pending";
    await user.save();
    res.json({ message: "Activation key assigned", studentId, activationKey: key });
  } catch (err) {
    res.status(500).json({ message: err.message || "Could not assign key" });
  }
});
router.post("/redeem-activation", authenticate, async (req, res) => {
  try {
    const { activationKey } = req.body;
    if (!activationKey) return res.status(400).json({ message: "Activation key required." });
    const user = await User.findOne({ assignedActivationKey: activationKey, activationKeyStatus: "pending", _id: req.user.id });
    if (!user) return res.status(404).json({ message: "Invalid or expired key." });
    user.isPremium = true;
    user.activationKeyStatus = "redeemed";
    await user.save();
    res.json({ message: "Account successfully upgraded to premium!", isPremium: true });
  } catch (err) {
    res.status(500).json({ message: err.message || "Could not redeem key." });
  }
});
router.patch("/:id/verify", authenticate, authorizeRole("admin", "superadmin"), async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ message: "User not found" });
    user.verified = true;
    await user.save();
    res.json({ message: "User verified." });
  } catch (err) {
    res.status(500).json({ message: err.message || "Server error" });
  }
});
router.get("/:id/daily-tasks", authenticate, async (req, res) => {
  const { id } = req.params;
  const { date } = req.query;
  if (!date) return res.status(400).json({ error: "Missing date" });
  const user = await User.findById(id);
  if (!user) return res.status(404).json({ error: "User not found" });
  const daily = (user.dailyTasks || []).find(d => d.date === date);
  res.json({ done: daily ? daily.done : [] });
});
router.post("/:id/daily-tasks", authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const { date, taskId } = req.body;
    if (!date || !taskId) {
      return res.status(400).json({ error: "Missing date or taskId" });
    }
    if (taskId === "daily_login") {
      return res.status(400).json({
        error: "Use /api/task-actions/complete for the daily login reward."
      });
    }
    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }
    if (!Array.isArray(user.dailyTasks)) {
      user.dailyTasks = [];
    }
    let daily = user.dailyTasks.find(d => d.date === date);
    if (!daily) {
      daily = {
        date,
        done: []
      };
      user.dailyTasks.push(daily);
    }
    if (!daily.done.includes(taskId)) {
      daily.done.push(taskId);
      await user.save();
    }
    res.json({
      success: true,
      done: daily.done
    });
  } catch (err) {
    res.status(500).json({
      error: err.message || "Server error"
    });
  }
});
router.patch("/:id/ban", authenticate, authorizeRole("admin", "superadmin"), async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ message: "User not found" });
    user.active = false;
    await user.save();
    res.json({ message: "User banned." });
  } catch (err) {
    res.status(500).json({ message: err.message || "Server error" });
  }
});
router.get("/count", async (req, res) => {
  try {
    const count = await User.countDocuments({});
    res.json({ count });
  } catch (err) {
    res.status(500).json({ message: err.message || "Server error" });
  }
});
router.patch('/:userId/approval', authenticate, authorizeRole('admin', 'superadmin'), async (req, res) => {
  try {
    const { approved } = req.body;
    const user = await User.findById(req.params.userId);
    if (!user) return res.status(404).json({ message: 'User not found' });
    user.approved = approved;
    if (approved === true) {
      if (user.role === "pending_blogger") {
        user.role = "blogger";
      } else if (user.role === "pending_publisher") {
        user.role = "publisher";
      }
    }
    await user.save();
    res.json(user);
  } catch (e) {
    res.status(500).json({ error: 'Could not update user approval.' });
  }
});
router.get("/me", authenticate, async (req, res) => {
  try {
    const user = await User.findById(req.user.id)
      .populate("faculty", "name")
      .populate("department", "name")
      .select("-password");
    if (!user)
      return res.status(404).json({ message: "User not found" });
    res.json({
      user: {
        ...user.toObject(),
        faculty: user.faculty?.name || "",
        department: user.department?.name || ""
      }
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});
router.get("/:id", async (req, res) => {
  try {
    const user = await User.findById(req.params.id)
      .populate("faculty", "name")
      .populate("department", "name")
      .select("fullname username profilePic faculty department bio phone bank accountName accountNumber location email");
    if (!user) return res.status(404).json({ error: "User not found" });
    let faculty = user.faculty;
    let department = user.department;
    if (typeof faculty === "string") faculty = { name: faculty };
    if (typeof department === "string") department = { name: department };
    res.json({
      user: {
        fullname: user.fullname,
        username: user.username,
        profilePic: user.profilePic,
        faculty: faculty?.name || "",
        department: department?.name || "",
        bio: user.bio,
        phone: user.phone || "",
        bank: user.bank || "",
        accountName: user.accountName || "",
        accountNumber: user.accountNumber || "",
        location: user.location || "",
        email: user.email || ""
      }
    });
  } catch (e) {
    res.status(500).json({ error: "Could not fetch user" });
  }
});
router.post("/batch-assign-keys", authenticate, authorizeRole("admin", "superadmin"), async (req, res) => {
  const { studentIds } = req.body;
  if (!studentIds || !Array.isArray(studentIds)) return res.status(400).json({ message: "studentIds array required" });
  const results = [];
  for (let studentId of studentIds) {
    const user = await User.findOne({ studentId });
    if (!user) {
      results.push({ studentId, error: "Not found" });
      continue;
    }
    if (user.isPremium || (user.activationKeyStatus === "pending" && user.assignedActivationKey)) {
      results.push({ studentId, status: "Already premium or has pending key" });
      continue;
    }
    const key = crypto.randomBytes(8).toString("hex").toUpperCase();
    user.assignedActivationKey = key;
    user.activationKeyStatus = "pending";
    await user.save();
    results.push({ studentId, activationKey: key, status: "Assigned" });
  }
  res.json({ results });
});
router.patch("/:studentId/expire-key", authenticate, authorizeRole("admin", "superadmin"), async (req, res) => {
  const user = await User.findOne({ studentId: req.params.studentId });
  if (!user) return res.status(404).json({ message: "Student not found" });
  user.activationKeyStatus = "expired";
  user.assignedActivationKey = "";
  user.isPremium = false;
  await user.save();
  res.json({ message: "Activation key expired/revoked", studentId: user.studentId });
});
router.get("/activation-keys", authenticate, authorizeRole("admin", "superadmin"), async (req, res) => {
  const { status, studentId } = req.query;
  let filter = { assignedActivationKey: { $ne: "" } };
  if (status) filter.activationKeyStatus = status;
  if (studentId) filter.studentId = studentId;
  const users = await User.find(filter).select("studentId fullname email assignedActivationKey activationKeyStatus isPremium");
  res.json({ data: users });
});
router.get("/admin/users/:id", authenticate, async (req, res) => {
  try {
    const user = await User.findById(req.params.id)
      .populate("faculty", "name")
      .populate("department", "name");
    if (!user) return res.status(404).json({ error: "User not found" });
    if (!req.user || !["admin", "superadmin"].includes(req.user.role)) {
      let faculty = user.faculty;
      let department = user.department;
      if (typeof faculty === "string") faculty = { name: faculty };
      if (typeof department === "string") department = { name: department };
      return res.json({
        user: {
          fullname: user.fullname,
          username: user.username,
          profilePic: user.profilePic,
          faculty: faculty,
          department: department,
          bio: user.bio,
        },
      });
    }
    const { password, ...safeUser } = user.toObject();
    res.json(safeUser);
  } catch (err) {
    res.status(500).json({ error: err.message || "Server error" });
  }
});
router.patch('/api/auth/me', authenticate, async (req, res) => {
  const updates = req.body;
  const user = await User.findById(req.user.id);
  if (!user) return res.status(404).json({ error: "User not found" });
  const allowed = [
    "fullname", "institution", "country", "location", "phone",
    "level", "department", "faculty", "role", "religion",
    "address", "zip", "bio"
  ];
  allowed.forEach(key => {
    if (updates[key] !== undefined) user[key] = updates[key];
  });
  if (typeof updates.social === "object" && updates.social !== null) {
    user.social = user.social || {};
    for (const [k, v] of Object.entries(updates.social)) {
      user.social[k] = v;
    }
  }
  await user.save();
  res.json(user);
});
router.patch('/:id', authenticate, async (req, res) => {
  if (req.user.id !== req.params.id) return res.status(403).json({ error: "Forbidden" });
  const user = await User.findById(req.params.id);
  if (!user) return res.status(404).json({ error: "User not found" });
  Object.assign(user, req.body);
  await user.save();
  res.json(user);
});
router.post("/", authenticate, authorizeRole("admin", "superadmin"), async (req, res) => {
  try {
    const {
      fullname, username, email, password, institution,
      role = "student", faculty, department, profilePic, active = true
    } = req.body;
    if (!username || !email || !password || !fullname)
      return res.status(400).json({ message: "fullname, username, email, and password are required." });
    const allowedRoles = ["student", "admin", "superadmin", "uploader"];
    if (!allowedRoles.includes(role)) return res.status(400).json({ message: "Invalid role." });
    let institutionDoc = null;
    if (institution) institutionDoc = await Institution.findById(institution);
    if ((faculty || department) && !institutionDoc) return res.status(400).json({ message: "A valid institution is required when assigning a faculty or department." });
    let facultyId = null;
    let departmentId = null;
    if (faculty) {
      const fac = await Faculty.findOne({ _id: faculty, institution: institutionDoc._id });
      if (!fac) return res.status(400).json({ message: "Faculty does not belong to the selected institution." });
      facultyId = fac._id;
    }
    if (department) {
      const dept = await Department.findOne({ _id: department, institution: institutionDoc._id, ...(facultyId ? { faculty: facultyId } : {}) });
      if (!dept) return res.status(400).json({ message: "Department does not belong to the selected institution and faculty." });
      departmentId = dept._id;
    }
    const exists = await User.findOne({ $or: [{ username }, { email }] });
    if (exists) return res.status(400).json({ message: "Username or email already exists." });
    const hashed = await bcrypt.hash(password, 12);
    const user = new User({
      fullname, username, email, password: hashed, role,
      faculty: facultyId,
      department: departmentId,
      institution: institutionDoc?._id,
      profilePic, active
    });
    await user.save();
    const retUser = await User.findById(user._id)
      .populate("faculty", "name")
      .populate("department", "name")
      .select("-password");
    res.status(201).json({ message: "User created.", user: retUser });
  } catch (err) {
    res.status(500).json({ message: err.message || "Server error" });
  }
});
router.put("/:id", authenticate, authorizeRole("admin", "blogger", "student", "pq-uploader", "superadmin"), async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ message: "User not found" });
    for (const field of ["fullname", "username", "email", "level", "phone", "profilePic", "active", "religion", "role"]) {
      if (req.body[field] !== undefined) user[field] = req.body[field];
    }
    if (req.body.faculty !== undefined) {
      let facultyId = null;
      if (req.body.faculty === "") facultyId = null;
      else if (isObjectId(req.body.faculty)) {
        const fac = await Faculty.findOne({ _id: req.body.faculty, institution: user.institution });
        if (!fac) return res.status(400).json({ message: "Faculty not found for this user's institution." });
        facultyId = fac._id;
      } else {
        const fac = await Faculty.findOne({ name: String(req.body.faculty).trim(), institution: user.institution }).collation({ locale: "en", strength: 2 });
        if (!fac) return res.status(400).json({ message: "Faculty not found for this user's institution." });
        facultyId = fac._id;
      }
      user.faculty = facultyId || req.body.faculty;
    }
    if (req.body.department !== undefined) {
      let departmentId = null;
      if (req.body.department === "") departmentId = null;
      else if (isObjectId(req.body.department)) {
        const dept = await Department.findOne({ _id: req.body.department, institution: user.institution, ...(user.faculty ? { faculty: user.faculty } : {}) });
        if (!dept) return res.status(400).json({ message: "Department not found for this user's institution and faculty." });
        departmentId = dept._id;
      } else {
        const dept = await Department.findOne({ name: String(req.body.department).trim(), institution: user.institution, ...(user.faculty ? { faculty: user.faculty } : {}) }).collation({ locale: "en", strength: 2 });
        if (!dept) return res.status(400).json({ message: "Department not found for this user's institution and faculty." });
        departmentId = dept._id;
      }
      user.department = departmentId || req.body.department;
    }
    if (req.body.password) {
      user.password = await bcrypt.hash(req.body.password, 12);
    }
    await user.save();
    const retUser = await User.findById(user._id)
      .populate("faculty", "name")
      .populate("department", "name")
      .select("-password");
    res.json({ message: "User updated", user: retUser });
  } catch (err) {
    res.status(500).json({ message: err.message || "Server error" });
  }
});
router.patch("/:id/status", authenticate, authorizeRole("admin", "superadmin"), async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ message: "User not found" });
    user.active = !!req.body.active;
    await user.save();
    res.json({ message: "User status updated", active: user.active });
  } catch (err) {
    res.status(500).json({ message: err.message || "Server error" });
  }
});
router.delete("/:id", authenticate, authorizeRole("admin", "superadmin"), async (req, res) => {
  try {
    const user = await User.findByIdAndDelete(req.params.id);
    if (!user) return res.status(404).json({ message: "User not found" });
    res.json({ message: "User deleted." });
  } catch (err) {
    res.status(500).json({ message: err.message || "Server error" });
  }
});
export default router;
