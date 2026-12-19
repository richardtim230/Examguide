import express from "express";
import crypto from "crypto";
import mongoose from "mongoose";
import authMiddleware from "../middleware/auth.js";
import NotifyGuardDevice from "../models/NotifyGuardDevice.js";
import NotifyGuardNotification from "../models/NotifyGuardNotification.js";

const router = express.Router();
router.use(authMiddleware);

function ownerId(req) {
  return req.user?._id || req.user?.id || null;
}

function requireStandardAccount(req, res, next) {
  if (req.userSource !== "standard" || !ownerId(req) || !mongoose.Types.ObjectId.isValid(String(ownerId(req)))) {
    return res.status(403).json({ success: false, message: "NotifyGuard requires a standard ExamGuard account." });
  }
  next();
}
router.use(requireStandardAccount);

// Register this installation under the authenticated ExamGuard account.
router.post("/devices", async (req, res) => {
  try {
    const userId = ownerId(req);
    const deviceId = String(req.body?.deviceId || crypto.randomUUID());
    const name = String(req.body?.name || "Android device").trim().slice(0, 120);
    const platform = ["android", "web", "other"].includes(req.body?.platform) ? req.body.platform : "android";

    let device = await NotifyGuardDevice.findOne({ userId, deviceId });
    if (device) {
      device.name = name || device.name;
      device.platform = platform;
      device.isActive = true;
      device.lastSeen = new Date();
      await device.save();
    } else {
      device = await NotifyGuardDevice.create({ userId, deviceId, name, platform });
    }

    return res.status(201).json({ success: true, deviceId: device.deviceId, device: {
      id: device.deviceId, name: device.name, platform: device.platform,
      registeredAt: device.registeredAt, lastSeen: device.lastSeen
    }});
  } catch (error) {
    console.error("NotifyGuard device registration error:", error);
    return res.status(500).json({ success: false, message: "Could not register this device." });
  }
});

router.get("/devices", async (req, res) => {
  try {
    const devices = await NotifyGuardDevice.find({ userId: ownerId(req), isActive: true })
      .sort({ lastSeen: -1 }).lean();
    return res.json({ success: true, devices: devices.map(d => ({
      id: d.deviceId, name: d.name, platform: d.platform,
      registeredAt: d.registeredAt, lastSeen: d.lastSeen
    })) });
  } catch (error) {
    console.error("NotifyGuard device list error:", error);
    return res.status(500).json({ success: false, message: "Could not load devices." });
  }
});

router.delete("/devices/:deviceId", async (req, res) => {
  try {
    const device = await NotifyGuardDevice.findOneAndUpdate(
      { userId: ownerId(req), deviceId: req.params.deviceId, isActive: true },
      { $set: { isActive: false } }, { new: true }
    );
    if (!device) return res.status(404).json({ success: false, message: "Device not found." });
    return res.json({ success: true, message: "Device disconnected." });
  } catch (error) {
    console.error("NotifyGuard device disconnect error:", error);
    return res.status(500).json({ success: false, message: "Could not disconnect device." });
  }
});

// Accept batches from the Android notification listener's local queue.
router.post("/notifications", async (req, res) => {
  try {
    const userId = ownerId(req);
    const deviceId = String(req.body?.deviceId || "");
    const items = req.body?.items;
    if (!deviceId || !Array.isArray(items) || items.length > 50) {
      return res.status(400).json({ success: false, message: "A deviceId and a batch of up to 50 notifications are required." });
    }

    const device = await NotifyGuardDevice.findOne({ userId, deviceId, isActive: true });
    if (!device) return res.status(403).json({ success: false, message: "This device is not registered or has been disconnected." });

    const operations = [];
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const notificationId = String(item.id || "").slice(0, 300);
      if (!notificationId) continue;
      const rawTimestamp = Number(item.timestamp);
      const timestamp = Number.isFinite(rawTimestamp) && rawTimestamp > 0
        ? new Date(rawTimestamp) : new Date();
      operations.push({ updateOne: {
        filter: { userId, sourceDeviceId: deviceId, notificationId },
        update: {
          $setOnInsert: {
            userId,
            sourceDeviceId: deviceId,
            notificationId,
            timestamp
          },
          $set: {
          appName: String(item.appName || "").slice(0, 160),
          packageName: String(item.packageName || "").slice(0, 255),
          title: String(item.title || "").slice(0, 2000),
          text: String(item.text || "").slice(0, 12000),
          timestamp,
          isOngoing: Boolean(item.isOngoing)
          }
        },
        upsert: true
      }});
    }

    if (operations.length) {
      await NotifyGuardNotification.bulkWrite(operations, { ordered: false });
    }
    device.lastSeen = new Date();
    await device.save();
    return res.json({ success: true, accepted: operations.length });
  } catch (error) {
    console.error("NotifyGuard notification upload error:", error);
    return res.status(500).json({ success: false, message: "Could not synchronise notifications." });
  }
});

router.get("/notifications", async (req, res) => {
  try {
    const requested = Number.parseInt(req.query.limit, 10);
    const limit = Number.isFinite(requested) ? Math.min(Math.max(requested, 1), 500) : 200;
    const notifications = await NotifyGuardNotification.find({ userId: ownerId(req) })
      .sort({ timestamp: -1 }).limit(limit).lean();
    return res.json({ success: true, notifications: notifications.map(n => ({
      id: n.notificationId,
      sourceDevice: n.sourceDeviceId,
      appName: n.appName,
      packageName: n.packageName,
      title: n.title,
      text: n.text,
      timestamp: n.timestamp ? new Date(n.timestamp).getTime() : Date.now(),
      isOngoing: Boolean(n.isOngoing)
    })) });
  } catch (error) {
    console.error("NotifyGuard notification history error:", error);
    return res.status(500).json({ success: false, message: "Could not load notification history." });
  }
});

router.delete("/notifications", async (req, res) => {
  try {
    const result = await NotifyGuardNotification.deleteMany({ userId: ownerId(req) });
    return res.json({ success: true, deleted: result.deletedCount || 0 });
  } catch (error) {
    console.error("NotifyGuard clear history error:", error);
    return res.status(500).json({ success: false, message: "Could not clear notification history." });
  }
});

export default router;
