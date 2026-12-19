import mongoose from "mongoose";

const NotifyGuardDeviceSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: true,
    index: true
  },
  deviceId: { type: String, required: true, trim: true },
  name: { type: String, default: "Android device", trim: true, maxlength: 120 },
  platform: { type: String, default: "android", enum: ["android", "web", "other"] },
  isActive: { type: Boolean, default: true, index: true },
  registeredAt: { type: Date, default: Date.now },
  lastSeen: { type: Date, default: Date.now }
}, { timestamps: true });

NotifyGuardDeviceSchema.index({ userId: 1, deviceId: 1 }, { unique: true });
NotifyGuardDeviceSchema.index({ userId: 1, lastSeen: -1 });

export default mongoose.models.NotifyGuardDevice || mongoose.model("NotifyGuardDevice", NotifyGuardDeviceSchema);
