import mongoose from "mongoose";

const RecipientSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  email: { type: String, required: true, lowercase: true, trim: true },
  name: { type: String, default: "" },
  status: { type: String, enum: ["pending", "sent", "failed"], default: "pending" },
  sentAt: { type: Date, default: null },
  error: { type: String, default: "" }
}, { _id: false });

const EmailCampaignSchema = new mongoose.Schema({
  subject: { type: String, required: true, trim: true, maxlength: 180 },
  html: { type: String, required: true },
  text: { type: String, default: "" },
  preheader: { type: String, default: "", maxlength: 150 },
  status: { type: String, enum: ["queued", "sending", "completed", "completed_with_errors", "cancelled", "failed"], default: "queued", index: true },
  recipients: { type: [RecipientSchema], default: [] },
  totalRecipients: { type: Number, default: 0 },
  sentCount: { type: Number, default: 0 },
  failedCount: { type: Number, default: 0 },
  pendingCount: { type: Number, default: 0 },
  cancelRequested: { type: Boolean, default: false },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "Admin", default: null },
  startedAt: { type: Date, default: null },
  completedAt: { type: Date, default: null }
}, { timestamps: true });

export default mongoose.models.EmailCampaign || mongoose.model("EmailCampaign", EmailCampaignSchema);
