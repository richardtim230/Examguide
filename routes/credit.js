import express from "express";
import CreditCode from "../models/creditCode.js";
import User from "../models/User.js";

const router = express.Router();

/* === NO ADMIN AUTH on these endpoints! === */

// Escape user input before using it in a regular expression.
function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Generate credit codes (POST: {count, points})
router.post("/generate", async (req, res) => {
  try {
    const count = Math.max(1, Math.min(5000, Number.parseInt(req.body.count, 10) || 1));
    const points = Math.max(0, Number(req.body.points) || 250);

    function genCode() {
      const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
      let out = "";
      for (let i = 0; i < 12; i++) out += chars[Math.floor(Math.random() * chars.length)];
      return out;
    }

    const codes = [];
    for (let i = 0; i < count; i++) {
      let code;
      do {
        code = genCode();
      } while (await CreditCode.exists({ code }));
      codes.push(await CreditCode.create({ code, points }));
    }

    res.json({ codes: codes.map(c => ({ code: c.code, points: c.points })) });
  } catch (err) {
    console.error("Generate credit codes error:", err);
    res.status(500).json({ message: "Server error.", error: err.message });
  }
});

// ADMIN/STAFF: assign credit by email or username.
router.post("/admin-redeem", async (req, res) => {
  try {
    const identifier = String(req.body.identifier || "").trim();
    const code = String(req.body.code || "").trim().toUpperCase();

    if (!identifier || !code) {
      return res.status(400).json({ message: "identifier and code required." });
    }

    // Match email or username without case sensitivity.
    const identifierPattern = new RegExp(`^${escapeRegex(identifier)}$`, "i");
    const user = await User.findOne({
      $or: [
        { email: identifierPattern },
        { username: identifierPattern }
      ]
    });

    if (!user) {
      console.warn("Credit assignment: no User record matched identifier.", {
        identifierLength: identifier.length
      });
      return res.status(404).json({ message: "Student not found for identifier." });
    }

    const credit = await CreditCode.findOne({ code });
    if (!credit) return res.status(404).json({ message: "Recharge code not found." });
    if (credit.used) return res.status(409).json({ message: "Recharge code already used." });

    const points = Number(credit.points) || 250;
    user.creditPoints = (Number(user.creditPoints) || 0) + points;
    await user.save();

    credit.used = true;
    credit.usedBy = user._id;
    credit.usedAt = new Date();
    await credit.save();

    return res.json({
      success: true,
      message: `Credit points added to ${user.email || user.username}.`,
      creditPoints: user.creditPoints,
      points
    });
  } catch (err) {
    console.error("Admin credit redemption error:", err);
    res.status(500).json({ message: "Server error.", error: err.message });
  }
});

// List credit codes (GET, filter by used/unused)
router.get("/", async (req, res) => {
  try {
    const { status } = req.query;
    const filter = {};
    if (status === "used") filter.used = true;
    else if (status === "unused") filter.used = false;

    const codes = await CreditCode.find(filter)
      .sort({ createdAt: -1 })
      .populate("usedBy", "fullname fullName email username");
    res.json(codes);
  } catch (err) {
    res.status(500).json({ message: "Server error.", error: err.message });
  }
});

// Delete code (single)
router.delete("/:code", async (req, res) => {
  try {
    await CreditCode.findOneAndDelete({ code: String(req.params.code).toUpperCase() });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ message: "Server error.", error: err.message });
  }
});

// Optional: revoke a used code (reset to unused)
router.post("/restore/:code", async (req, res) => {
  try {
    await CreditCode.findOneAndUpdate(
      { code: String(req.params.code).toUpperCase() },
      { used: false, usedBy: null, usedAt: null }
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ message: "Server error.", error: err.message });
  }
});

/* === STUDENT REDEEM ENDPOINT === */
function studentAuth(req, res, next) {
  const auth = req.headers.authorization;
  if (!auth) return res.status(401).json({ message: "No authorization token." });
  const token = auth.replace(/^Bearer\s/i, "");

  try {
    // Keep the existing authentication approach unchanged, as requested.
    const jwt = require("jsonwebtoken");
    const JWT_SECRET = process.env.JWT_SECRET || "devsecret";
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch {
    return res.status(401).json({ message: "Invalid/expired token." });
  }
}

router.post("/redeem-credit", studentAuth, async (req, res) => {
  try {
    const code = typeof req.body.code === "string" ? req.body.code.trim().toUpperCase() : "";
    if (!/^[A-Z0-9]{12}$/.test(code)) {
      return res.status(400).json({ message: "Invalid code." });
    }

    const userId = req.user?.id || req.user?._id || req.user?.userId;
    const user = userId ? await User.findById(userId) : null;
    if (!user) return res.status(401).json({ message: "Student not found." });

    const credit = await CreditCode.findOne({ code });
    if (!credit) return res.status(404).json({ message: "Recharge code not found." });
    if (credit.used) return res.status(409).json({ message: "Recharge code already used." });

    const points = Number(credit.points) || 250;
    user.creditPoints = (Number(user.creditPoints) || 0) + points;
    await user.save();

    credit.used = true;
    credit.usedBy = user._id;
    credit.usedAt = new Date();
    await credit.save();

    res.json({ success: true, message: "Credit points added.", creditPoints: user.creditPoints, points });
  } catch (err) {
    console.error("Student credit redemption error:", err);
    res.status(500).json({ message: "Server error.", error: err.message });
  }
});

export default router;
