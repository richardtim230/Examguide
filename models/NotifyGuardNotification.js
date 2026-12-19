import mongoose from "mongoose";

const NotifyGuardNotificationSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  sourceDeviceId: { type: String, required: true, index: true },
  notificationId: { type: String, required: true },
  appName: { type: String, default: "", maxlength: 160 },
  packageName: { type: String, default: "", maxlength: 255 },
  title: { type: String, default: "", maxlength: 2000 },
  text: { type: String, default: "", maxlength: 12000 },
  timestamp: { type: Date, required: true, index: true },
  isOngoing: { type: Boolean, default: false }
}, { timestamps: true });

NotifyGuardNotificationSchema.index(
  { userId: 1, sourceDeviceId: 1, notificationId: 1 },
  { unique: true }
);
NotifyGuardNotificationSchema.index({ userId: 1, timestamp: -1 });

export default mongoose.models.NotifyGuardNotification || mongoose.model("NotifyGuardNotification", NotifyGuardNotificationSchema);
