import mongoose from "mongoose";

const DepartmentWalletSchema = new mongoose.Schema({
  department: { type: mongoose.Schema.Types.ObjectId, ref: "Department", required: true, unique: true, index: true },
  currency: { type: String, default: "NGN" },
  balancePoints: { type: Number, default: 0, min: 0 },
  totalFundedNaira: { type: Number, default: 0, min: 0 },
  totalPointsIssued: { type: Number, default: 0, min: 0 },
  totalPointsTransferred: { type: Number, default: 0, min: 0 }
}, { timestamps: true });

const DepartmentWalletTransactionSchema = new mongoose.Schema({
  department: { type: mongoose.Schema.Types.ObjectId, ref: "Department", required: true, index: true },
  wallet: { type: mongoose.Schema.Types.ObjectId, ref: "DepartmentWallet", required: true },
  type: { type: String, enum: ["funding", "credit_transfer", "adjustment"], required: true },
  direction: { type: String, enum: ["credit", "debit"], required: true },
  amountNaira: { type: Number, default: 0, min: 0 },
  points: { type: Number, required: true, min: 0 },
  reference: { type: String, unique: true, required: true, index: true },
  status: { type: String, enum: ["pending", "successful", "failed"], default: "pending", index: true },
  initiatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  recipient: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  description: { type: String, default: "" },
  metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
  completedAt: Date
}, { timestamps: true });

export const DepartmentWallet = mongoose.models.DepartmentWallet || mongoose.model("DepartmentWallet", DepartmentWalletSchema);
export const DepartmentWalletTransaction = mongoose.models.DepartmentWalletTransaction || mongoose.model("DepartmentWalletTransaction", DepartmentWalletTransactionSchema);
