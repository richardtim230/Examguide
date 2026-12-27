import express from "express";
import mongoose from "mongoose";
import auth from "../middleware/auth.js";
import User from "../models/User.js";
import ExamSet from "../models/ExamSet.js";
import CbtQuestion from "../models/CbtQuestion.js";

const router = express.Router();
const COST = 0.5, BONUS = 20, TARGET = 10, SECONDS = 20, GRACE = 5;
const games = new Map(); // single server instance; resets on restart
router.use(auth);

const clean = v => String(v || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const label = v => v?.name || (typeof v === "string" && !/^[a-f0-9]{24}$/i.test(v) ? v : "");
const send = fn => (req, res) => fn(req, res).catch(e => {
  console.error("streak:", e);
  res.status(500).json({ message: "Something went wrong. Please try again." });
});

// Exam sets with the same course (and institution) become one course.
async function courses() {
  const [sets, counts] = await Promise.all([
    ExamSet.find({ examType: { $ne: "theory" } }).select("subject title institutionName academicLevel").lean(),
    CbtQuestion.aggregate([{ $group: { _id: "$examSet", n: { $sum: 1 } } }])
  ]);
  const size = new Map(counts.map(c => [String(c._id), c.n]));
  const map = new Map();
  for (const s of sets) {
    const n = size.get(String(s._id)) || 0;
    if (!n) continue;
    const key = `${clean(s.subject)}|${clean(s.institutionName)}`;
    const c = map.get(key) || { id: key, code: s.subject, institution: s.institutionName || "",
      level: s.academicLevel || "", questions: 0, sets: [], title: s.title, top: 0 };
    c.questions += n;
    c.sets.push(s._id);
    if (n > c.top) { c.top = n; c.title = s.title; }
    map.set(key, c);
  }
  return [...map.values()].sort((a, b) => a.code.localeCompare(b.code));
}

router.get("/me", send(async (req, res) => {
  const u = req.user;
  res.json({ name: u.fullname || u.username || "Student", email: u.email || "",
    level: u.level || "", institution: label(u.institution), faculty: label(u.faculty),
    department: label(u.department), points: Number(u.creditPoints) || 0 });
}));

router.get("/courses", send(async (req, res) => {
  res.json((await courses()).map(({ sets, top, ...c }) => ({ ...c, sets: sets.length })));
}));

router.post("/next", send(async (req, res) => {
  const id = String(req.user._id);
  const g = games.get(id) || { streak: 0 };
  games.set(id, g);
  if (g.busy) return res.status(409).json({ message: "Please wait a moment." });
  g.busy = true;
  try {
    if (g.course !== req.body.course) {
      const c = (await courses()).find(x => x.id === req.body.course);
      if (!c) return res.status(404).json({ message: "That course is not available." });
      Object.assign(g, { course: c.id, sets: c.sets, queue: [], streak: 0, pending: null });
    }
    const points = async () => (await User.findById(id).select("creditPoints").lean()).creditPoints;
    const view = balance => ({ ...g.pending.view, token: g.pending.at, points: balance, streak: g.streak,
      secondsLeft: Math.max(0, SECONDS - (Date.now() - g.pending.at) / 1000) });
    // A reload gets the same question back without a second charge.
    if (g.pending && Date.now() - g.pending.at < SECONDS * 1000) return res.json(view(await points()));
    if (g.pending) { g.streak = 0; g.pending = null; }

    if (!g.queue.length) {
      const all = await CbtQuestion.find({ examSet: { $in: g.sets.map(s => new mongoose.Types.ObjectId(s)) } }).lean();
      const unique = new Map(all
        .filter(q => q.options.some(o => clean(o.key) === clean(q.answer)))
        .map(q => [q.question.trim(), q]));
      g.queue = [...unique.values()].sort(() => Math.random() - 0.5);
    }
    const q = g.queue.pop();
    if (!q) return res.status(404).json({ message: "This course has no usable questions." });
    const user = await User.findOneAndUpdate({ _id: id, creditPoints: { $gte: COST } },
      { $inc: { creditPoints: -COST } }, { new: true, select: "creditPoints" });
    if (!user) return res.status(402).json({ message: "You do not have enough points to continue." });
    g.pending = { at: Date.now(), answer: clean(q.answer), explanation: q.explanation,
      view: { question: q.question, image: q.image, options: q.options.map(o => ({ key: o.key, text: o.text })) } };
    res.json(view(user.creditPoints));
  } finally { g.busy = false; }
}));

router.post("/answer", send(async (req, res) => {
  const id = String(req.user._id);
  const g = games.get(id);
  const p = g?.pending;
  if (!p || p.at !== req.body.token) return res.status(409).json({ message: "That question has closed." });
  g.pending = null;
  const correct = Date.now() - p.at <= (SECONDS + GRACE) * 1000 && clean(req.body.choice) === p.answer;
  g.streak = correct ? g.streak + 1 : 0;
  let bonus = 0;
  if (g.streak === TARGET) { bonus = BONUS; g.streak = 0; }
  const user = await User.findByIdAndUpdate(id, { $inc: { creditPoints: bonus } }, { new: true, select: "creditPoints" });
  res.json({ correct, answer: p.answer, explanation: p.explanation, bonus, streak: g.streak, points: user.creditPoints });
}));

router.post("/quit", (req, res) => {
  games.delete(String(req.user._id));
  res.json({ ok: true });
});

export default router;
