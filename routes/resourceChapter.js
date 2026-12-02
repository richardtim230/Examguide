import express from "express";
import mongoose from "mongoose";
import Resources from "../models/Resources.js";
import ResourceChapter from "../models/ResourceChapter.js";
import User from "../models/User.js";
import { authenticate } from "../middleware/authenticate.js";
import { creditEarnedCashInSession, TASK_POINT_VALUE_NAIRA } from "./wallet.js";

const router = express.Router();

function isValidId(id) {
  return mongoose.Types.ObjectId.isValid(String(id));
}

async function refreshResourceStats(resourceId) {
  const total = await ResourceChapter.countDocuments({ resource: resourceId });
  const lastChapter = await ResourceChapter.findOne({ resource: resourceId }).sort({ chapterNumber: -1 }).select("chapterNumber").lean();
  const lastChapterNumber = lastChapter ? lastChapter.chapterNumber : 0;
  const totalWordsAgg = await ResourceChapter.aggregate([
    { $match: { resource: mongoose.Types.ObjectId(resourceId) } },
    { $group: { _id: null, words: { $sum: "$wordCount" } } }
  ]);
  const totalWords = (totalWordsAgg[0] && totalWordsAgg[0].words) || 0;
  await Resources.findByIdAndUpdate(resourceId, { totalChapters: total, lastChapterNumber, totalWords }).catch(()=>{});
}

const BookmarkSchema = new mongoose.Schema({
  resource: { type: mongoose.Schema.Types.ObjectId, ref: "Resources", required: true, index: true },
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  createdAt: { type: Date, default: Date.now }
}, { timestamps: true });
const Bookmark = mongoose.models.Bookmark || mongoose.model("Bookmark", BookmarkSchema);

const ProgressSchema = new mongoose.Schema({
  resource: { type: mongoose.Schema.Types.ObjectId, ref: "Resources", required: true, index: true },
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  chapter: { type: mongoose.Schema.Types.ObjectId, ref: "ResourceChapter", default: null },
  page: { type: Number, default: 1 },
  updatedAt: { type: Date, default: Date.now }
}, { timestamps: true });
const Progress = mongoose.models.ReaderProgress || mongoose.model("ReaderProgress", ProgressSchema);

// A permanent, per-user entitlement for an individual paid chapter.
const ResourceChapterUnlockSchema = new mongoose.Schema({
  resource: { type: mongoose.Schema.Types.ObjectId, ref: "Resources", required: true },
  chapter: { type: mongoose.Schema.Types.ObjectId, ref: "ResourceChapter", required: true },
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  cost: { type: Number, required: true, default: 20 },
  unlockedAt: { type: Date, default: Date.now }
}, { timestamps: true });
ResourceChapterUnlockSchema.index(
  { resource: 1, chapter: 1, user: 1 },
  { unique: true, name: "unique_user_resource_chapter_unlock" }
);
const ResourceChapterUnlock = mongoose.models.ResourceChapterUnlock ||
  mongoose.model("ResourceChapterUnlock", ResourceChapterUnlockSchema);

const FREE_CHAPTER_COUNT = 4;
const CHAPTER_UNLOCK_COST = 20;

function getRequestUserId(req) {
  const user = req.user;
  return user && (user._id || user.id || user.userId || user);
}

// Chapter listing/search stays public for previews, but validates a supplied
// login token so each signed-in reader receives their own permanent unlocks.
function optionalAuthenticate(req, res, next) {
  const hasAuthorization = Boolean(req.headers && req.headers.authorization);
  const hasSessionCookie = Boolean(req.cookies && (req.cookies.token || req.cookies.accessToken || req.cookies.jwt));
  if (!hasAuthorization && !hasSessionCookie) return next();
  return authenticate(req, res, next);
}

// OWNER CHECKING HELPER
async function ensureOwner(req, res, next) {
  try {
    const resourceId = req.params.resourceId;
    if (!isValidId(resourceId)) return res.status(400).json({ error: "Invalid resource id" });

    const resource = await Resources.findById(resourceId).select("uploader").lean();
    if (!resource) return res.status(404).json({ error: "Resource not found" });

    // req.user expected to be set by authenticate middleware
    const userId = req.user && (req.user._id || req.user.id || req.user);
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    if (String(resource.uploader) !== String(userId)) {
      return res.status(403).json({ error: "Forbidden" });
    }

    // Attach resource for downstream handlers if needed
    req._resource = resource;
    return next();
  } catch (err) {
    return next(err);
  }
}

router.get("/resources", async (req, res, next) => {
  try {
    const page = Math.max(1, parseInt(req.query.page || "1", 10));
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || "25", 10)));
    const skip = (page - 1) * limit;
    const q = (req.query.q || "").trim();
    const filter = {};
    if (req.query.faculty) filter.faculty = req.query.faculty;
    if (req.query.department) filter.department = req.query.department;
    if (req.query.visibility) filter.visibility = req.query.visibility;
    if (req.query.published) filter.published = req.query.published === "true";
    if (q) filter.$text = { $search: q };
    const [items, total] = await Promise.all([
      Resources.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      Resources.countDocuments(filter)
    ]);
    res.json({ success: true, page, limit, total, resources: items });
  } catch (err) { next(err); }
});

router.post("/resources", async (req, res, next) => {
  try {
    const payload = {
      resourceType: req.body.resourceType || "textbook",
      title: req.body.title,
      subtitle: req.body.subtitle || "",
      authors: Array.isArray(req.body.authors) ? req.body.authors : (req.body.authors ? [req.body.authors] : []),
      coauthors: Array.isArray(req.body.coauthors) ? req.body.coauthors : [],
      publisher: req.body.publisher || "",
      edition: req.body.edition || "",
      isbn10: req.body.isbn10 || "",
      isbn13: req.body.isbn13 || "",
      language: req.body.language || "English",
      publicationYear: req.body.publicationYear || "",
      pages: req.body.pages || 0,
      format: req.body.format || "",
      faculty: req.body.faculty || "",
      department: req.body.department || "",
      level: req.body.level || "",
      semester: req.body.semester || "",
      courseCode: req.body.courseCode || "",
      courseTitle: req.body.courseTitle || "",
      lecturer: req.body.lecturer || "",
      description: req.body.description || "",
      introduction: req.body.introduction || "",
      files: Array.isArray(req.body.files) ? req.body.files : (req.body.files ? [req.body.files] : []),
      cover: req.body.cover || {},
      tags: Array.isArray(req.body.tags) ? req.body.tags : []
    };
    const resource = new Resources(payload);
    await resource.save();
    res.status(201).json({ success: true, resource });
  } catch (err) { next(err); }
});

router.get("/resources/:resourceId", async (req, res, next) => {
  try {
    const id = req.params.resourceId;
    if (!isValidId(id)) return res.status(400).json({ error: "Invalid id" });
    const resource = await Resources.findById(id).lean();
    if (!resource) return res.status(404).json({ error: "Resource not found" });
    res.json({ success: true, resource });
  } catch (err) { next(err); }
});

router.put("/resources/:resourceId", async (req, res, next) => {
  try {
    const id = req.params.resourceId;
    if (!isValidId(id)) return res.status(400).json({ error: "Invalid id" });
    const allowed = ["resourceType","title","subtitle","authors","coauthors","publisher","edition","isbn10","isbn13","language","publicationYear","pages","format","faculty","department","level","semester","courseCode","courseTitle","lecturer","description","introduction","files","cover","tags","visibility","allowPreview","enableDownload","published","publishDate"];
    const update = {};
    allowed.forEach(k => { if (typeof req.body[k] !== "undefined") update[k] = req.body[k]; });
    const resource = await Resources.findByIdAndUpdate(id, update, { new: true, runValidators: true });
    if (!resource) return res.status(404).json({ error: "Resource not found" });
    res.json({ success: true, resource });
  } catch (err) { next(err); }
});

router.delete("/resources/:resourceId", async (req, res, next) => {
  try {
    const id = req.params.resourceId;
    if (!isValidId(id)) return res.status(400).json({ error: "Invalid id" });
    const resource = await Resources.findByIdAndDelete(id);
    if (!resource) return res.status(404).json({ error: "Resource not found" });
    await ResourceChapter.deleteMany({ resource: id }).catch(()=>{});
    await Bookmark.deleteMany({ resource: id }).catch(()=>{});
    await Progress.deleteMany({ resource: id }).catch(()=>{});
    res.json({ success: true, message: "Resource and related data removed", resourceId: id });
  } catch (err) { next(err); }
});

router.get("/resources/:resourceId/chapters", optionalAuthenticate, async (req, res, next) => {
  try {
    const resourceId = req.params.resourceId;
    if (!isValidId(resourceId)) return res.status(400).json({ error: "Invalid resource id" });
    const resource = await Resources.findById(resourceId).select("_id");
    if (!resource) return res.status(404).json({ error: "Resource not found" });

    const userId = getRequestUserId(req);
    const validUserId = userId && isValidId(userId) ? userId : null;

    const page = Math.max(1, parseInt(req.query.page || "1", 10));
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit || "50", 10)));
    const skip = (page - 1) * limit;
    const sort = req.query.sort || "chapterNumber";
    const [chapters, total, unlocks] = await Promise.all([
      ResourceChapter.find({ resource: resourceId, status: "published" }).sort(sort).skip(skip).limit(limit).lean(),
      ResourceChapter.countDocuments({ resource: resourceId, status: "published" }),
      validUserId
        ? ResourceChapterUnlock.find({ resource: resourceId, user: validUserId }).select("chapter").lean()
        : Promise.resolve([])
    ]);

    const unlockedIds = new Set(unlocks.map(item => String(item.chapter)));
    const safeChapters = chapters.map(chapter => {
      const isFree = Number(chapter.chapterNumber) <= FREE_CHAPTER_COUNT;
      const isUnlocked = isFree || unlockedIds.has(String(chapter._id));
      const safeChapter = { ...chapter, locked: !isUnlocked, isUnlocked, unlockCost: isFree ? 0 : CHAPTER_UNLOCK_COST };
      if (!isUnlocked) {
        delete safeChapter.contentHtml;
        delete safeChapter.content;
      }
      return safeChapter;
    });

    res.json({ success: true, page, limit, total, chapters: safeChapters, freeChapterCount: FREE_CHAPTER_COUNT, unlockCost: CHAPTER_UNLOCK_COST });
  } catch (err) { next(err); }
});

// Unlock one chapter permanently for the authenticated student.
// The credit deduction and entitlement record are committed together.
router.post("/resources/:resourceId/chapters/:chapterId/unlock", authenticate, async (req, res, next) => {
  let session;
  try {
    session = await mongoose.startSession();
    const { resourceId, chapterId } = req.params;
    if (!isValidId(resourceId) || !isValidId(chapterId)) {
      return res.status(400).json({ error: "Invalid resource or chapter id." });
    }
    const userId = getRequestUserId(req);
    if (!userId || !isValidId(userId)) return res.status(401).json({ error: "Please sign in to unlock this chapter." });

    let result;
    await session.withTransaction(async () => {
      const chapter = await ResourceChapter.findOne({
        _id: chapterId,
        resource: resourceId,
        status: "published"
      }).session(session);
      if (!chapter) {
        const error = new Error("Published chapter not found.");
        error.status = 404;
        throw error;
      }

      if (Number(chapter.chapterNumber) <= FREE_CHAPTER_COUNT) {
        result = { alreadyUnlocked: true, free: true, chapter };
        return;
      }

      const resource = await Resources.findById(resourceId).select("uploader").session(session);
      if (!resource) {
        const error = new Error("Resource not found.");
        error.status = 404;
        throw error;
      }
      const publisherId = resource.uploader && (resource.uploader._id || resource.uploader);
      if (!publisherId || !isValidId(publisherId)) {
        throw new Error("This resource does not have a valid publisher account. Please contact support.");
      }

      const existing = await ResourceChapterUnlock.findOne({
        resource: resourceId, chapter: chapterId, user: userId
      }).session(session);
      if (existing) {
        result = { alreadyUnlocked: true, free: false, chapter };
        return;
      }

      const updatedUser = await User.findOneAndUpdate(
        { _id: userId, creditPoints: { $gte: CHAPTER_UNLOCK_COST } },
        { $inc: { creditPoints: -CHAPTER_UNLOCK_COST } },
        { new: true, session, projection: { creditPoints: 1 } }
      );
      if (!updatedUser) {
        const currentUser = await User.findById(userId).select("creditPoints").session(session);
        const error = new Error("You do not have enough Credit Points to unlock this chapter.");
        error.status = 402;
        error.required = CHAPTER_UNLOCK_COST;
        error.balance = currentUser ? Number(currentUser.creditPoints || 0) : 0;
        throw error;
      }

      const [unlockRecord] = await ResourceChapterUnlock.create([{
        resource: resourceId,
        chapter: chapterId,
        user: userId,
        cost: CHAPTER_UNLOCK_COST
      }], { session });

      let publisherEarning = null;
      // The publisher receives 15 of the 20 points. The remaining 5 points
      // are retained by the platform. Self-unlocks do not generate earnings.
      if (String(publisherId) !== String(userId)) {
        const publisher = await User.findById(publisherId).select("_id").session(session);
        if (!publisher) throw new Error("The publisher account for this resource could not be found.");
        const publisherPoints = 15;
        const earningAmount = Math.round((publisherPoints * TASK_POINT_VALUE_NAIRA + Number.EPSILON) * 100) / 100;
        if (earningAmount > 0) {
          await creditEarnedCashInSession(
            publisherId,
            earningAmount,
            `CHAPTER-UNLOCK-${unlockRecord._id}`,
            {
              source: "resource_chapter_unlock",
              unlockId: String(unlockRecord._id),
              resourceId: String(resourceId),
              chapterId: String(chapterId),
              readerId: String(userId),
              publisherPoints,
              pointValueNaira: TASK_POINT_VALUE_NAIRA,
              readerPaidPoints: CHAPTER_UNLOCK_COST,
              platformRetainedPoints: CHAPTER_UNLOCK_COST - publisherPoints
            },
            session
          );
          publisherEarning = { points: publisherPoints, amount: earningAmount, currency: "NGN" };
        }
      }

      result = {
        alreadyUnlocked: false,
        free: false,
        creditPoints: Number(updatedUser.creditPoints || 0),
        publisherEarning,
        chapter
      };
    });

    const chapterData = result.chapter.toObject ? result.chapter.toObject() : result.chapter;
    res.json({
      success: true,
      message: result.alreadyUnlocked ? "This chapter is already unlocked." : "Chapter unlocked successfully.",
      alreadyUnlocked: result.alreadyUnlocked,
      creditPoints: result.creditPoints,
      publisherEarning: result.publisherEarning || null,
      chapter: { ...chapterData, locked: false, isUnlocked: true, unlockCost: 0 }
    });
  } catch (err) {
    if (err && err.code === 11000) {
      // A duplicate entitlement means another request already unlocked it.
      const chapter = await ResourceChapter.findOne({ _id: req.params.chapterId, resource: req.params.resourceId }).lean();
      return res.json({ success: true, alreadyUnlocked: true, chapter: chapter ? { ...chapter, locked: false, isUnlocked: true } : null });
    }
    if (err && err.status) {
      return res.status(err.status).json({
        success: false,
        error: err.message,
        required: err.required,
        balance: err.balance
      });
    }
    next(err);
  } finally {
    if (session) await session.endSession();
  }
});

// OWNER-ONLY: fetch all chapters for editor (includes drafts & full contentHtml)
router.get("/resources/:resourceId/chapters/editor", authenticate, ensureOwner, async (req, res, next) => {
  try {
    const resourceId = req.params.resourceId;
    const chapters = await ResourceChapter.find({ resource: resourceId }).sort({ chapterNumber: 1 }).lean();
    res.json({ success: true, resource: req._resource || null, chapters });
  } catch (err) { next(err); }
});

// OWNER-ONLY: fetch single chapter for editor
router.get("/resources/:resourceId/chapters/:chapterId/editor", authenticate, ensureOwner, async (req, res, next) => {
  try {
    const resourceId = req.params.resourceId;
    const chapterId = req.params.chapterId;
    if (!isValidId(resourceId) || !isValidId(chapterId)) return res.status(400).json({ error: "Invalid id(s)" });
    const chapter = await ResourceChapter.findOne({ _id: chapterId, resource: resourceId }).lean();
    if (!chapter) return res.status(404).json({ error: "Chapter not found" });
    res.json({ success: true, resource: req._resource || null, chapter });
  } catch (err) { next(err); }
});

// OWNER-ONLY: update chapter for editor — safer owner-only update route
router.put("/resources/:resourceId/chapters/:chapterId/editor", authenticate, ensureOwner, async (req, res, next) => {
  try {
    const resourceId = req.params.resourceId;
    const chapterId = req.params.chapterId;
    if (!isValidId(resourceId) || !isValidId(chapterId)) return res.status(400).json({ error: "Invalid id(s)" });
    const chapter = await ResourceChapter.findOne({ _id: chapterId, resource: resourceId });
    if (!chapter) return res.status(404).json({ error: "Chapter not found" });

    const allowed = ["chapterNumber","title","slug","description","contentHtml","isLocked","allowComments","status","publishedAt","lastEditedBy","wordCount"];
    let changed = false;
    allowed.forEach(k => {
      if (typeof req.body[k] !== "undefined") {
        chapter[k] = req.body[k];
        changed = true;
      }
    });
    if (changed) await chapter.save();
    await refreshResourceStats(resourceId);
    res.json({ success: true, chapter });
  } catch (err) { next(err); }
});

router.post("/resources/:resourceId/chapters", async (req, res, next) => {
  try {
    const resourceId = req.params.resourceId;
    if (!isValidId(resourceId)) return res.status(400).json({ error: "Invalid resource id" });
    const resource = await Resources.findById(resourceId).select("_id");
    if (!resource) return res.status(404).json({ error: "Resource not found" });
    const payload = {
      resource: resourceId,
      chapterNumber: req.body.chapterNumber,
      title: req.body.title,
      slug: req.body.slug || "",
      description: req.body.description || "",
      contentHtml: req.body.contentHtml || "",
      isLocked: req.body.isLocked || false,
      allowComments: typeof req.body.allowComments === "boolean" ? req.body.allowComments : true,
      status: req.body.status || "draft",
      publishedAt: req.body.publishedAt || null,
      lastEditedBy: req.body.lastEditedBy || null
    };
    const chapter = new ResourceChapter(payload);
    await chapter.save();
    await refreshResourceStats(resourceId);
    res.status(201).json({ success: true, chapter });
  } catch (err) {
    if (err && err.code === 11000) return res.status(409).json({ error: "Chapter number already exists for this resource" });
    next(err);
  }
});

router.get("/resources/:resourceId/chapters/latest", async (req, res, next) => {
  try {
    const resourceId = req.params.resourceId;
    if (!isValidId(resourceId)) return res.status(400).json({ error: "Invalid resource id" });
    const resource = await Resources.findById(resourceId).select("_id");
    if (!resource) return res.status(404).json({ error: "Resource not found" });
    let chapter = await ResourceChapter.findOne({ resource: resourceId, status: "published" }).sort({ chapterNumber: -1 }).lean();
    if (!chapter) chapter = await ResourceChapter.findOne({ resource: resourceId }).sort({ chapterNumber: -1 }).lean();
    if (!chapter) return res.status(404).json({ error: "No chapters found" });
    res.json({ success: true, chapter });
  } catch (err) { next(err); }
});

router.get("/resources/:resourceId/chapters/:chapterId", async (req, res, next) => {
  try {
    const { resourceId, chapterId } = req.params;
    if (!isValidId(resourceId) || !isValidId(chapterId)) return res.status(400).json({ error: "Invalid id(s)" });
    const userId = getRequestUserId(req);
    const validUserId = userId && isValidId(userId) ? userId : null;
    const chapter = await ResourceChapter.findOne({ _id: chapterId, resource: resourceId, status: "published" }).lean();
    if (!chapter) return res.status(404).json({ error: "Chapter not found" });

    const isFree = Number(chapter.chapterNumber) <= FREE_CHAPTER_COUNT;
    const entitlement = (isFree || !validUserId) ? null : await ResourceChapterUnlock.findOne({
      resource: resourceId, chapter: chapterId, user: validUserId
    }).select("_id").lean();
    const isUnlocked = isFree || Boolean(entitlement);
    const safeChapter = { ...chapter, locked: !isUnlocked, isUnlocked, unlockCost: isFree ? 0 : CHAPTER_UNLOCK_COST };
    if (!isUnlocked) {
      delete safeChapter.contentHtml;
      delete safeChapter.content;
    }
    res.json({ success: true, chapter: safeChapter });
  } catch (err) { next(err); }
});

router.put("/resources/:resourceId/chapters/:chapterId", async (req, res, next) => {
  try {
    const resourceId = req.params.resourceId;
    const chapterId = req.params.chapterId;
    if (!isValidId(resourceId) || !isValidId(chapterId)) return res.status(400).json({ error: "Invalid id(s)" });
    const chapter = await ResourceChapter.findOne({ _id: chapterId, resource: resourceId });
    if (!chapter) return res.status(404).json({ error: "Chapter not found" });
    const allowed = ["chapterNumber","title","slug","description","contentHtml","isLocked","allowComments","status","publishedAt","lastEditedBy"];
    allowed.forEach(k => { if (typeof req.body[k] !== "undefined") chapter[k] = req.body[k]; });
    await chapter.save();
    await refreshResourceStats(resourceId);
    res.json({ success: true, chapter });
  } catch (err) {
    if (err && err.code === 11000) return res.status(409).json({ error: "Chapter number conflict" });
    next(err);
  }
});

router.delete("/resources/:resourceId/chapters/:chapterId", async (req, res, next) => {
  try {
    const resourceId = req.params.resourceId;
    const chapterId = req.params.chapterId;
    if (!isValidId(resourceId) || !isValidId(chapterId)) return res.status(400).json({ error: "Invalid id(s)" });
    const chapter = await ResourceChapter.findOneAndDelete({ _id: chapterId, resource: resourceId });
    if (!chapter) return res.status(404).json({ error: "Chapter not found" });
    const remaining = await ResourceChapter.find({ resource: resourceId }).sort({ chapterNumber: 1 }).lean();
    for (let i = 0; i < remaining.length; i++) {
      const desired = i + 1;
      if (remaining[i].chapterNumber !== desired) await ResourceChapter.updateOne({ _id: remaining[i]._id }, { chapterNumber: desired });
    }
    await refreshResourceStats(resourceId);
    res.json({ success: true, message: "Chapter deleted", chapterId });
  } catch (err) { next(err); }
});

router.patch("/resources/:resourceId/chapters/:chapterId/autosave", async (req, res, next) => {
  try {
    const resourceId = req.params.resourceId;
    const chapterId = req.params.chapterId;
    if (!isValidId(resourceId) || !isValidId(chapterId)) return res.status(400).json({ error: "Invalid id(s)" });
    const chapter = await ResourceChapter.findOne({ _id: chapterId, resource: resourceId });
    if (!chapter) return res.status(404).json({ error: "Chapter not found" });
    if (typeof req.body.contentHtml !== "undefined") chapter.contentHtml = req.body.contentHtml;
    if (typeof req.body.title !== "undefined") chapter.title = req.body.title;
    chapter.lastEditedBy = req.body.lastEditedBy || chapter.lastEditedBy || null;
    await chapter.save();
    res.json({ success: true, chapter, autosavedAt: chapter.updatedAt });
  } catch (err) { next(err); }
});

router.put("/resources/:resourceId/chapters/:chapterId/publish", async (req, res, next) => {
  try {
    const resourceId = req.params.resourceId;
    const chapterId = req.params.chapterId;
    if (!isValidId(resourceId) || !isValidId(chapterId)) return res.status(400).json({ error: "Invalid id(s)" });
    const chapter = await ResourceChapter.findOne({ _id: chapterId, resource: resourceId });
    if (!chapter) return res.status(404).json({ error: "Chapter not found" });
    chapter.status = "published";
    if (!chapter.publishedAt) chapter.publishedAt = new Date();
    await chapter.save();
    res.json({ success: true, chapter });
  } catch (err) { next(err); }
});

router.put("/resources/:resourceId/chapters/:chapterId/unpublish", async (req, res, next) => {
  try {
    const resourceId = req.params.resourceId;
    const chapterId = req.params.chapterId;
    if (!isValidId(resourceId) || !isValidId(chapterId)) return res.status(400).json({ error: "Invalid id(s)" });
    const chapter = await ResourceChapter.findOne({ _id: chapterId, resource: resourceId });
    if (!chapter) return res.status(404).json({ error: "Chapter not found" });
    chapter.status = "draft";
    await chapter.save();
    res.json({ success: true, chapter });
  } catch (err) { next(err); }
});

router.post("/resources/:resourceId/chapters/:chapterId/duplicate", async (req, res, next) => {
  try {
    const resourceId = req.params.resourceId;
    const chapterId = req.params.chapterId;
    if (!isValidId(resourceId) || !isValidId(chapterId)) return res.status(400).json({ error: "Invalid id(s)" });
    const original = await ResourceChapter.findOne({ _id: chapterId, resource: resourceId });
    if (!original) return res.status(404).json({ error: "Chapter not found" });
    const toShift = await ResourceChapter.find({ resource: resourceId, chapterNumber: { $gt: original.chapterNumber } }).sort({ chapterNumber: -1 });
    const bulk = toShift.map(c => ({ updateOne: { filter: { _id: c._id }, update: { $inc: { chapterNumber: 1 } } } }));
    if (bulk.length) await ResourceChapter.bulkWrite(bulk);
    const dup = new ResourceChapter({
      resource: resourceId,
      chapterNumber: original.chapterNumber + 1,
      title: (original.title || "") + " (Copy)",
      slug: "",
      description: original.description || "",
      contentHtml: original.contentHtml || "",
      isLocked: original.isLocked,
      allowComments: original.allowComments,
      status: "draft",
      lastEditedBy: req.body.lastEditedBy || null
    });
    await dup.save();
    await refreshResourceStats(resourceId);
    res.status(201).json({ success: true, chapter: dup });
  } catch (err) { next(err); }
});

router.get("/resources/:resourceId/chapters/:chapterId/navigation", async (req, res, next) => {
  try {
    const resourceId = req.params.resourceId;
    const chapterId = req.params.chapterId;
    if (!isValidId(resourceId) || !isValidId(chapterId)) return res.status(400).json({ error: "Invalid id(s)" });
    const chapter = await ResourceChapter.findOne({ _id: chapterId, resource: resourceId }).lean();
    if (!chapter) return res.status(404).json({ error: "Chapter not found" });
    const prev = await ResourceChapter.findOne({ resource: resourceId, chapterNumber: { $lt: chapter.chapterNumber } }).sort({ chapterNumber: -1 }).select("_id chapterNumber title slug").lean();
    const next = await ResourceChapter.findOne({ resource: resourceId, chapterNumber: { $gt: chapter.chapterNumber } }).sort({ chapterNumber: 1 }).select("_id chapterNumber title slug").lean();
    res.json({ success: true, navigation: { previous: prev || null, next: next || null } });
  } catch (err) { next(err); }
});

router.put("/resources/:resourceId/chapters/reorder", async (req, res, next) => {
  try {
    const resourceId = req.params.resourceId;
    const order = req.body.order;
    if (!isValidId(resourceId)) return res.status(400).json({ error: "Invalid resource id" });
    if (!Array.isArray(order) || order.length === 0) return res.status(400).json({ error: "Order must be non-empty array" });
    const invalid = order.find(id => !isValidId(id));
    if (invalid) return res.status(400).json({ error: "Order contains invalid id" });
    const existing = await ResourceChapter.find({ resource: resourceId }).select("_id").lean();
    if (order.length !== existing.length) return res.status(400).json({ error: "Order length mismatch" });
    const existingIds = new Set(existing.map(c => String(c._id)));
    for (const id of order) if (!existingIds.has(String(id))) return res.status(400).json({ error: "Order contains chapter not belonging to resource" });
    const bulkOps = order.map((chapterId, idx) => ({ updateOne: { filter: { _id: chapterId, resource: resourceId }, update: { chapterNumber: idx + 1 } } }));
    if (bulkOps.length) await ResourceChapter.bulkWrite(bulkOps);
    await refreshResourceStats(resourceId);
    res.json({ success: true, order });
  } catch (err) { next(err); }
});

router.get("/resources/:resourceId/search", optionalAuthenticate, async (req, res, next) => {
  try {
    const resourceId = req.params.resourceId;
    const q = (req.query.q || "").trim();
    if (!isValidId(resourceId)) return res.status(400).json({ error: "Invalid resource id" });
    if (!q) return res.status(400).json({ error: "Query parameter q is required" });
    const userId = getRequestUserId(req);
    const validUserId = userId && isValidId(userId) ? userId : null;
    const page = Math.max(1, parseInt(req.query.page || "1", 10));
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || "25", 10)));
    const skip = (page - 1) * limit;
    const [chapters, total, unlocks] = await Promise.all([
      ResourceChapter.find({ resource: resourceId, status: "published", $text: { $search: q } }, { score: { $meta: "textScore" } }).sort({ score: { $meta: "textScore" } }).skip(skip).limit(limit).lean(),
      ResourceChapter.countDocuments({ resource: resourceId, status: "published", $text: { $search: q } }),
      validUserId
        ? ResourceChapterUnlock.find({ resource: resourceId, user: validUserId }).select("chapter").lean()
        : Promise.resolve([])
    ]);
    const unlockedIds = new Set(unlocks.map(item => String(item.chapter)));
    const safeChapters = chapters.map(chapter => {
      const isFree = Number(chapter.chapterNumber) <= FREE_CHAPTER_COUNT;
      const isUnlocked = isFree || unlockedIds.has(String(chapter._id));
      const safe = { ...chapter, locked: !isUnlocked, isUnlocked, unlockCost: isFree ? 0 : CHAPTER_UNLOCK_COST };
      if (!isUnlocked) { delete safe.contentHtml; delete safe.content; }
      return safe;
    });
    res.json({ success: true, q, page, limit, total, chapters: safeChapters });
  } catch (err) { next(err); }
});

router.get("/resources/:resourceId/statistics", async (req, res, next) => {
  try {
    const resourceId = req.params.resourceId;
    if (!isValidId(resourceId)) return res.status(400).json({ error: "Invalid resource id" });
    const resource = await Resources.findById(resourceId).lean();
    if (!resource) return res.status(404).json({ error: "Resource not found" });
    const chapters = await ResourceChapter.find({ resource: resourceId }).select("chapterNumber wordCount").lean();
    const totalChapters = chapters.length;
    const totalWords = chapters.reduce((s, c) => s + (c.wordCount || 0), 0);
    const lastChapterNumber = chapters.length ? Math.max(...chapters.map(c => c.chapterNumber || 0)) : 0;
    const bookmarksCount = await Bookmark.countDocuments({ resource: resourceId });
    res.json({ success: true, statistics: { totalChapters, totalWords, lastChapterNumber, bookmarksCount, resourceCreatedAt: resource.createdAt } });
  } catch (err) { next(err); }
});

router.post("/resources/:resourceId/bookmarks", async (req, res, next) => {
  try {
    const resourceId = req.params.resourceId;
    const userId = req.body.userId;
    if (!isValidId(resourceId) || !isValidId(userId)) return res.status(400).json({ error: "Invalid id(s)" });
    const resource = await Resources.findById(resourceId).select("_id");
    if (!resource) return res.status(404).json({ error: "Resource not found" });
    const existing = await Bookmark.findOne({ resource: resourceId, user: userId });
    if (existing) return res.status(200).json({ success: true, bookmark: existing });
    const bm = new Bookmark({ resource: resourceId, user: userId });
    await bm.save();
    res.status(201).json({ success: true, bookmark: bm });
  } catch (err) { next(err); }
});

router.get("/resources/:resourceId/continue", async (req, res, next) => {
  try {
    const resourceId = req.params.resourceId;
    const userId = req.query.userId;
    if (!isValidId(resourceId) || !isValidId(userId)) return res.status(400).json({ error: "Invalid id(s)" });
    const prog = await Progress.findOne({ resource: resourceId, user: userId }).sort({ updatedAt: -1 }).populate("chapter").lean();
    if (!prog) return res.status(404).json({ error: "No reading progress found" });
    res.json({ success: true, continue: { chapter: prog.chapter || null, page: prog.page || 1, updatedAt: prog.updatedAt } });
  } catch (err) { next(err); }
});

router.get("/resources/recent", async (req, res, next) => {
  try {
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit || "20", 10)));
    const items = await Resources.find({}).sort({ createdAt: -1 }).limit(limit).lean();
    res.json({ success: true, resources: items });
  } catch (err) { next(err); }
});

router.get("/resources/favourites", async (req, res, next) => {
  try {
    const userId = req.query.userId;
    if (!isValidId(userId)) return res.status(400).json({ error: "Invalid userId" });
    const bookmarks = await Bookmark.find({ user: userId }).populate("resource").sort({ createdAt: -1 }).lean();
    const resources = bookmarks.map(b => b.resource).filter(Boolean);
    res.json({ success: true, resources });
  } catch (err) { next(err); }
});

export default router;
