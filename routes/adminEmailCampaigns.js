import express from "express";
import mongoose from "mongoose";
import sanitizeHtml from "sanitize-html";
import User from "../models/User.js";
import EmailCampaign from "../models/EmailCampaign.js";
import { authAdmin } from "../middleware/authAdmin.js";
import { sendEmail } from "../services/emailService.js";

const router = express.Router();
router.use(authAdmin);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CONCURRENCY = 3;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const escapeHtml = value => String(value ?? "").replace(/[&<>\"']/g, ch => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", "\"":"&quot;", "'":"&#39;" }[ch]));

function safeContent(raw) {
  return sanitizeHtml(String(raw || ""), {
    allowedTags: ["p", "br", "strong", "b", "em", "i", "u", "ul", "ol", "li", "a", "h1", "h2", "h3", "blockquote", "hr", "div", "span"],
    allowedAttributes: { a: ["href", "target", "rel"], div: ["style"], span: ["style"], p: ["style"], h1: ["style"], h2: ["style"], h3: ["style"] },
    allowedSchemes: ["http", "https", "mailto"],
    transformTags: { a: sanitizeHtml.simpleTransform("a", { rel: "noopener noreferrer", target: "_blank" }) }
  });
}

function personalize(value, recipient) {
  const firstName = String(recipient.name || "there").trim().split(/\s+/)[0] || "there";
  return String(value || "")
    .replace(/\{\{\s*firstName\s*\}\}/gi, escapeHtml(firstName))
    .replace(/\{\{\s*fullName\s*\}\}/gi, escapeHtml(recipient.name || "there"))
    .replace(/\{\{\s*email\s*\}\}/gi, escapeHtml(recipient.email));
}

function buildEmailHtml(subject, preheader, content, recipient) {
  const body = personalize(content, recipient);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(subject)}</title></head><body style="margin:0;background:#f3f6fb;padding:28px 12px;font-family:Arial,Helvetica,sans-serif;color:#182230;"><div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheader || subject)}</div><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:660px;background:#fff;border:1px solid #e5eaf2;border-radius:16px;overflow:hidden;"><tr><td style="background:#123d70;padding:25px 32px;color:#fff;font-size:22px;font-weight:700;">ExamCompass Africa</td></tr><tr><td style="padding:34px 32px;font-size:15px;line-height:1.75;color:#344054;">${body}</td></tr><tr><td style="padding:20px 32px;background:#f8fafc;border-top:1px solid #e9eef5;color:#8792a2;font-size:11px;line-height:1.7;text-align:center;">You are receiving this message because you have an account with ExamCompass Africa.<br>© ${new Date().getFullYear()} ExamCompass Africa. All rights reserved.</td></tr></table></td></tr></table></body></html>`;
}

function publicCampaign(campaign) {
  return {
    id: campaign._id,
    subject: campaign.subject,
    status: campaign.status,
    totalRecipients: campaign.totalRecipients,
    sentCount: campaign.sentCount,
    failedCount: campaign.failedCount,
    pendingCount: campaign.pendingCount,
    createdAt: campaign.createdAt,
    startedAt: campaign.startedAt,
    completedAt: campaign.completedAt
  };
}

async function processCampaign(campaignId) {
  let campaign = await EmailCampaign.findById(campaignId);
  if (!campaign || campaign.status === "completed" || campaign.status === "cancelled") return;
  await EmailCampaign.updateOne({ _id: campaignId }, { $set: { status: "sending", startedAt: campaign.startedAt || new Date() } });

  while (true) {
    campaign = await EmailCampaign.findById(campaignId).select("recipients cancelRequested subject preheader html text");
    if (!campaign) return;
    if (campaign.cancelRequested) {
      const counts = await EmailCampaign.findById(campaignId).select("sentCount failedCount pendingCount");
      await EmailCampaign.updateOne({ _id: campaignId }, { $set: { status: "cancelled", completedAt: new Date(), pendingCount: counts?.pendingCount || 0 } });
      return;
    }
    const pending = campaign.recipients.filter(item => item.status === "pending").slice(0, CONCURRENCY);
    if (!pending.length) break;

    const outcomes = await Promise.all(pending.map(async recipient => {
      try {
        const html = buildEmailHtml(campaign.subject, campaign.preheader, campaign.html, recipient);
        const text = personalize(campaign.text || "", recipient);
        await sendEmail({ to: recipient.email, subject: campaign.subject, html, ...(text ? { text } : {}) });
        return { userId: recipient.userId, status: "sent", sentAt: new Date(), error: "" };
      } catch (error) {
        return { userId: recipient.userId, status: "failed", sentAt: null, error: String(error?.message || "Email delivery failed").slice(0, 500) };
      }
    }));

    const operations = outcomes.map(outcome => ({
      updateOne: {
        filter: { _id: campaignId },
        update: { $set: {
          "recipients.$[recipient].status": outcome.status,
          "recipients.$[recipient].sentAt": outcome.sentAt,
          "recipients.$[recipient].error": outcome.error
        } },
        arrayFilters: [{ "recipient.userId": outcome.userId }]
      }
    }));
    if (operations.length) await EmailCampaign.bulkWrite(operations, { ordered: false });

    const sentCount = await EmailCampaign.aggregate([
      { $match: { _id: new mongoose.Types.ObjectId(campaignId) } },
      { $unwind: "$recipients" },
      { $group: { _id: null, sent: { $sum: { $cond: [{ $eq: ["$recipients.status", "sent"] }, 1, 0] } }, failed: { $sum: { $cond: [{ $eq: ["$recipients.status", "failed"] }, 1, 0] } }, pending: { $sum: { $cond: [{ $eq: ["$recipients.status", "pending"] }, 1, 0] } } } }
    ]);
    const counts = sentCount[0] || { sent: 0, failed: 0, pending: 0 };
    await EmailCampaign.updateOne({ _id: campaignId }, { $set: { sentCount: counts.sent, failedCount: counts.failed, pendingCount: counts.pending } });
    await sleep(250);
  }

  const finalCampaign = await EmailCampaign.findById(campaignId).select("sentCount failedCount pendingCount cancelRequested");
  if (!finalCampaign) return;
  await EmailCampaign.updateOne({ _id: campaignId }, { $set: {
    status: finalCampaign.failedCount > 0 ? "completed_with_errors" : "completed",
    completedAt: new Date(),
    pendingCount: finalCampaign.pendingCount
  } });
}

function launch(campaignId) {
  setImmediate(() => processCampaign(campaignId).catch(async error => {
    console.error("[Admin email campaign] Worker failed:", error);
    await EmailCampaign.updateOne({ _id: campaignId }, { $set: { status: "failed" } }).catch(() => {});
  }));
}

// Counts every user role; only accounts with a valid email address are included.
router.get("/audience-summary", async (req, res) => {
  try {
    const users = await User.find({ email: { $type: "string", $ne: "" } }).select("email").lean();
    const unique = new Set(users.map(user => String(user.email || "").trim().toLowerCase()).filter(email => EMAIL_RE.test(email)));
    res.json({ success: true, totalUsers: await User.countDocuments({}), deliverableRecipients: unique.size, excluded: Math.max(0, users.length - unique.size), scope: "all_roles" });
  } catch (error) {
    console.error("Email audience summary failed:", error);
    res.status(500).json({ success: false, message: "Unable to load the email audience." });
  }
});

router.get("/campaigns", async (req, res) => {
  try {
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
    const campaigns = await EmailCampaign.find().sort({ createdAt: -1 }).limit(limit).lean();
    res.json({ success: true, campaigns: campaigns.map(publicCampaign) });
  } catch (error) {
    res.status(500).json({ success: false, message: "Unable to load email campaign history." });
  }
});

router.get("/campaigns/:id", async (req, res) => {
  try {
    const campaign = await EmailCampaign.findById(req.params.id).lean();
    if (!campaign) return res.status(404).json({ success: false, message: "Campaign not found." });
    res.json({ success: true, campaign: { ...publicCampaign(campaign), recipients: campaign.recipients.map(item => ({ email: item.email, name: item.name, status: item.status, sentAt: item.sentAt, error: item.error })) } });
  } catch (error) {
    res.status(400).json({ success: false, message: "Invalid campaign ID." });
  }
});

router.post("/send", async (req, res) => {
  try {
    const subject = String(req.body.subject || "").trim();
    const rawHtml = String(req.body.html || "");
    const html = safeContent(rawHtml);
    const preheader = String(req.body.preheader || "").trim().slice(0, 150);
    const text = String(req.body.text || "").trim();
    if (!subject || subject.length > 180) return res.status(400).json({ success: false, message: "Enter an email subject of 1–180 characters." });
    if (!html || !sanitizeHtml(html).trim()) return res.status(400).json({ success: false, message: "Write the email content before sending." });

    const users = await User.find({ email: { $type: "string", $ne: "" } }).select("_id email fullname username").lean();
    const byEmail = new Map();
    for (const user of users) {
      const email = String(user.email || "").trim().toLowerCase();
      if (!EMAIL_RE.test(email) || byEmail.has(email)) continue;
      byEmail.set(email, { userId: user._id, email, name: user.fullname || user.username || "" });
    }
    const recipients = [...byEmail.values()];
    if (!recipients.length) return res.status(400).json({ success: false, message: "No users with valid email addresses were found." });

    const campaign = await EmailCampaign.create({
      subject, html, text, preheader,
      status: "queued",
      recipients,
      totalRecipients: recipients.length,
      pendingCount: recipients.length,
      createdBy: req.admin?._id || null
    });
    launch(campaign._id);
    res.status(202).json({ success: true, message: "Email campaign queued.", campaign: publicCampaign(campaign) });
  } catch (error) {
    console.error("Unable to queue admin email campaign:", error);
    res.status(500).json({ success: false, message: "Unable to queue the email campaign." });
  }
});

router.post("/campaigns/:id/retry-failed", async (req, res) => {
  try {
    const campaign = await EmailCampaign.findById(req.params.id);
    if (!campaign) return res.status(404).json({ success: false, message: "Campaign not found." });
    if (campaign.status === "sending" || campaign.status === "queued") return res.status(409).json({ success: false, message: "This campaign is already running." });
    const failed = campaign.recipients.filter(item => item.status === "failed");
    if (!failed.length) return res.status(400).json({ success: false, message: "There are no failed recipients to retry." });
    campaign.recipients.forEach(item => { if (item.status === "failed") { item.status = "pending"; item.error = ""; item.sentAt = null; } });
    campaign.pendingCount = campaign.recipients.filter(item => item.status === "pending").length;
    campaign.failedCount = 0;
    campaign.cancelRequested = false;
    campaign.status = "queued";
    campaign.completedAt = null;
    await campaign.save();
    launch(campaign._id);
    res.status(202).json({ success: true, message: `${failed.length} failed email(s) queued for retry.`, campaign: publicCampaign(campaign) });
  } catch (error) {
    res.status(400).json({ success: false, message: "Unable to retry failed recipients." });
  }
});

router.post("/campaigns/:id/resume", async (req, res) => {
  try {
    const campaign = await EmailCampaign.findById(req.params.id);
    if (!campaign) return res.status(404).json({ success: false, message: "Campaign not found." });
    if (["sending", "queued"].includes(campaign.status)) return res.status(409).json({ success: false, message: "This campaign is already running." });
    const pending = campaign.recipients.filter(item => item.status === "pending").length;
    if (!pending) return res.status(400).json({ success: false, message: "There are no pending recipients to resume." });
    campaign.cancelRequested = false;
    campaign.pendingCount = pending;
    campaign.status = "queued";
    campaign.completedAt = null;
    await campaign.save();
    launch(campaign._id);
    res.status(202).json({ success: true, message: `${pending} pending email(s) queued to resume.`, campaign: publicCampaign(campaign) });
  } catch (error) {
    res.status(400).json({ success: false, message: "Unable to resume this campaign." });
  }
});

router.post("/campaigns/:id/cancel", async (req, res) => {
  try {
    const campaign = await EmailCampaign.findById(req.params.id);
    if (!campaign) return res.status(404).json({ success: false, message: "Campaign not found." });
    if (!["queued", "sending"].includes(campaign.status)) return res.status(409).json({ success: false, message: "This campaign is no longer running." });
    campaign.cancelRequested = true;
    await campaign.save();
    res.json({ success: true, message: "Cancellation requested. The current in-flight emails may still complete." });
  } catch (error) {
    res.status(400).json({ success: false, message: "Unable to cancel this campaign." });
  }
});

export default router;
