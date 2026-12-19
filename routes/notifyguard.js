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
  if (
    req.userSource !== "standard" ||
    !ownerId(req) ||
    !mongoose.Types.ObjectId.isValid(String(ownerId(req)))
  ) {
    return res.status(403).json({
      success: false,
      message: "NotifyGuard requires a standard ExamGuard account."
    });
  }

  next();
}

router.use(requireStandardAccount);


// ==========================================
// REGISTER DEVICE
// ==========================================

router.post("/devices", async (req, res) => {
  try {
    const userId = ownerId(req);
    const deviceId = String(req.body?.deviceId || crypto.randomUUID());
    const name = String(req.body?.name || "Android device")
      .trim()
      .slice(0, 120);

    const platform = ["android", "web", "other"].includes(req.body?.platform)
      ? req.body.platform
      : "android";

    let device = await NotifyGuardDevice.findOne({
      userId,
      deviceId
    });

    if (device) {
      device.name = name || device.name;
      device.platform = platform;
      device.isActive = true;
      device.lastSeen = new Date();

      await device.save();
    } else {
      device = await NotifyGuardDevice.create({
        userId,
        deviceId,
        name,
        platform
      });
    }

    return res.status(201).json({
      success: true,
      deviceId: device.deviceId,
      device: {
        id: device.deviceId,
        name: device.name,
        platform: device.platform,
        registeredAt: device.registeredAt,
        lastSeen: device.lastSeen
      }
    });

  } catch (error) {
    console.error("NotifyGuard device registration error:", error);

    return res.status(500).json({
      success: false,
      message: "Could not register this device."
    });
  }
});


// ==========================================
// GET CONNECTED DEVICES
// ==========================================

router.get("/devices", async (req, res) => {
  try {
    const devices = await NotifyGuardDevice.find({
      userId: ownerId(req),
      isActive: true
    })
      .sort({ lastSeen: -1 })
      .lean();

    return res.json({
      success: true,
      devices: devices.map(d => ({
        id: d.deviceId,
        name: d.name,
        platform: d.platform,
        registeredAt: d.registeredAt,
        lastSeen: d.lastSeen
      }))
    });

  } catch (error) {
    console.error("NotifyGuard device list error:", error);

    return res.status(500).json({
      success: false,
      message: "Could not load devices."
    });
  }
});


// ==========================================
// DISCONNECT DEVICE
// ==========================================

router.delete("/devices/:deviceId", async (req, res) => {
  try {
    const device = await NotifyGuardDevice.findOneAndUpdate(
      {
        userId: ownerId(req),
        deviceId: req.params.deviceId,
        isActive: true
      },
      {
        $set: {
          isActive: false
        }
      },
      {
        new: true
      }
    );

    if (!device) {
      return res.status(404).json({
        success: false,
        message: "Device not found."
      });
    }

    return res.json({
      success: true,
      message: "Device disconnected."
    });

  } catch (error) {
    console.error("NotifyGuard device disconnect error:", error);

    return res.status(500).json({
      success: false,
      message: "Could not disconnect device."
    });
  }
});


// ==========================================
// UPLOAD NOTIFICATIONS
// ==========================================

router.post("/notifications", async (req, res) => {
  try {
    const userId = ownerId(req);

    const deviceId = String(req.body?.deviceId || "");
    const items = req.body?.items;

    if (
      !deviceId ||
      !Array.isArray(items) ||
      items.length > 50
    ) {
      return res.status(400).json({
        success: false,
        message: "A deviceId and a batch of up to 50 notifications are required."
      });
    }

    // Verify that the uploading device belongs to this account.
    const device = await NotifyGuardDevice.findOne({
      userId,
      deviceId,
      isActive: true
    });

    if (!device) {
      return res.status(403).json({
        success: false,
        message: "This device is not registered or has been disconnected."
      });
    }

    const operations = [];

    for (const item of items) {
      if (!item || typeof item !== "object") {
        continue;
      }

      const notificationId = String(item.id || "").slice(0, 300);

      if (!notificationId) {
        continue;
      }

      const rawTimestamp = Number(item.timestamp);

      const timestamp =
        Number.isFinite(rawTimestamp) && rawTimestamp > 0
          ? new Date(rawTimestamp)
          : new Date();

      operations.push({
        updateOne: {
          filter: {
            userId,
            sourceDeviceId: deviceId,
            notificationId
          },

          update: {
            // Preserve the original timestamp when inserting.
            $setOnInsert: {
              userId,
              sourceDeviceId: deviceId,
              notificationId,
              timestamp
            },

            // Refresh notification content on subsequent uploads.
            // Do not include timestamp here because it is already
            // handled by $setOnInsert.
            $set: {
              appName: String(item.appName || "").slice(0, 160),
              packageName: String(item.packageName || "").slice(0, 255),
              title: String(item.title || "").slice(0, 2000),
              text: String(item.text || "").slice(0, 12000),
              isOngoing: Boolean(item.isOngoing)
            }
          },

          upsert: true
        }
      });
    }

    // Upload notification batch.
    if (operations.length > 0) {
      await NotifyGuardNotification.bulkWrite(
        operations,
        {
          ordered: false
        }
      );
    }

    // Update device activity.
    device.lastSeen = new Date();

    await device.save();

    return res.json({
      success: true,
      accepted: operations.length
    });

  } catch (error) {
    console.error("NotifyGuard notification upload error:", error);

    return res.status(500).json({
      success: false,
      message: "Could not synchronise notifications."
    });
  }
});


// ==========================================
// GET NOTIFICATION HISTORY
// ==========================================

router.get("/notifications", async (req, res) => {
  try {
    const requested = Number.parseInt(req.query.limit, 10);

    const limit = Number.isFinite(requested)
      ? Math.min(Math.max(requested, 1), 500)
      : 200;

    const notifications = await NotifyGuardNotification.find({
      userId: ownerId(req)
    })
      .sort({ timestamp: -1 })
      .limit(limit)
      .lean();

    return res.json({
      success: true,

      notifications: notifications.map(n => ({
        id: n.notificationId,
        sourceDevice: n.sourceDeviceId,
        appName: n.appName,
        packageName: n.packageName,
        title: n.title,
        text: n.text,

        timestamp: n.timestamp
          ? new Date(n.timestamp).getTime()
          : Date.now(),

        isOngoing: Boolean(n.isOngoing)
      }))
    });

  } catch (error) {
    console.error("NotifyGuard notification history error:", error);

    return res.status(500).json({
      success: false,
      message: "Could not load notification history."
    });
  }
});


// ==========================================
// CLEAR NOTIFICATION HISTORY
// ==========================================

router.delete("/notifications", async (req, res) => {
  try {
    const result = await NotifyGuardNotification.deleteMany({
      userId: ownerId(req)
    });

    return res.json({
      success: true,
      deleted: result.deletedCount || 0
    });

  } catch (error) {
    console.error("NotifyGuard clear history error:", error);

    return res.status(500).json({
      success: false,
      message: "Could not clear notification history."
    });
  }
});


export default router;
