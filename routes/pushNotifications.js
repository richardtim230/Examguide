import express from "express";
import { authenticate, authorizeRole } from "../middleware/authenticate.js";
import {
  isOneSignalEnabled,
  sendNotificationToUser,
  sendNotificationToUsers,
  sendNotificationToAllUsers
} from "../services/notificationService.js";

const router = express.Router();

function currentUserId(req) {
  return req.user?.id || req.user?._id || req.user?.userId || null;
}

router.get("/status", authenticate, (req, res) => {
  res.json({
    success: true,
    configured: isOneSignalEnabled(),
    userId: String(currentUserId(req) || "")
  });
});

// Allows an authenticated user to verify that their own device is subscribed.
router.post("/test", authenticate, async (req, res) => {
  try {
    const userId = currentUserId(req);
    if (!userId) return res.status(401).json({ success: false, message: "User identity missing from session." });
    const result = await sendNotificationToUser(userId, {
      title: "Push notifications are connected",
      message: "Your ExamGuard device is linked successfully. You can now receive important updates.",
      type: "push_test",
      url: req.body?.url || "https://oau.examguard.com.ng/tutor-dashbod.html"
    });
    if (!result) return res.status(503).json({ success: false, message: "Push notifications are not configured." });
    res.json({ success: true, message: "Test notification submitted.", notificationId: result.id || null });
  } catch (error) {
    console.error("[Push] Test notification failed:", error.message);
    res.status(502).json({ success: false, message: "Could not send the test notification." });
  }
});

// Admin-only push broadcast. Provide userIds for selected users, or all=true for all subscribed users.
router.post("/send", authenticate, authorizeRole("admin", "superadmin"), async (req, res) => {
  try {
    const { title, message, url, image, userIds, all, type, data } = req.body || {};
    if (!title || !message) return res.status(400).json({ success: false, message: "Title and message are required." });
    if (String(title).length > 120 || String(message).length > 2000) {
      return res.status(400).json({ success: false, message: "Title or message exceeds the allowed length." });
    }
    const content = { title, message, url, image, type: type || "announcement", data };
    let result;
    if (Array.isArray(userIds) && userIds.length) result = await sendNotificationToUsers(userIds, content);
    else if (all === true) result = await sendNotificationToAllUsers(content);
    else return res.status(400).json({ success: false, message: "Provide userIds or set all=true." });
    if (!result) return res.status(503).json({ success: false, message: "Push notifications are not configured." });
    res.json({ success: true, message: "Push notification submitted.", notificationId: result.id || null, recipients: result.recipients ?? null });
  } catch (error) {
    console.error("[Push] Broadcast failed:", error.message);
    res.status(502).json({ success: false, message: "Could not send the push notification." });
  }
});

export default router;
