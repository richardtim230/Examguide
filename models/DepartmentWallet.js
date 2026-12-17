import mongoose from "mongoose";

const payoutAccountSchema = new mongoose.Schema({
  bankCode: String, bankName: String, accountNumber: String, accountName: String,
  verified: { type: Boolean, default: false }, verifiedAt: Date, updatedAt: Date
}, { _id: false });

const dedicatedAccountSchema = new mongoose.Schema({
  id: Number, accountName: String, accountNumber: String, bankName: String, bankSlug: String,
  currency: { type: String, default: "NGN" }, active: { type: Boolean, default: false },
  assigned: { type: Boolean, default: false }, createdAt: Date, consentAt: Date, consentedBy: String
}, { _id: false });

const DepartmentWalletSchema = new mongoose.Schema({
  department: { type: mongoose.Schema.Types.ObjectId, ref: "Department", required: true, unique: true, index: true },
  currency: { type: String, default: "NGN" },
  balancePoints: { type: Number, default: 0, min: 0 },
  totalFundedNaira: { type: Number, default: 0, min: 0 },
  totalPointsIssued: { type: Number, default: 0, min: 0 },
  totalPointsTransferred: { type: Number, default: 0, min: 0 },
  // Staff creator earnings are swept here and become department-owned withdrawable funds.
  withdrawableBalanceNaira: { type: Number, default: 0, min: 0 },
  totalEarningsNaira: { type: Number, default: 0, min: 0 },
  totalWithdrawnNaira: { type: Number, default: 0, min: 0 },
  payoutAccount: { type: payoutAccountSchema, default: null },
  paystackCustomerCode: { type: String, default: "", index: true },
  dedicatedAccount: { type: dedicatedAccountSchema, default: null },
  dedicatedAccountCreationLockUntil: Date,
  dvaReferences: [{ reference: { type: String, required: true }, amount: { type: Number, required: true }, createdAt: { type: Date, default: Date.now } }]
}, { timestamps: true });

const DepartmentWalletTransactionSchema = new mongoose.Schema({
  department: { type: mongoose.Schema.Types.ObjectId, ref: "Department", required: true, index: true },
  wallet: { type: mongoose.Schema.Types.ObjectId, ref: "DepartmentWallet", required: true },
  type: { type: String, enum: ["funding", "credit_transfer", "adjustment", "admin_event", "staff_earning", "withdrawal", "withdrawal_reversal"], required: true },
  direction: { type: String, enum: ["credit", "debit"], required: true },
  amountNaira: { type: Number, default: 0, min: 0 },
  points: { type: Number, default: 0, min: 0 },
  reference: { type: String, unique: true, required: true, index: true },
  status: { type: String, enum: ["pending", "successful", "failed", "reversed", "processing", "paid", "rejected"], default: "pending", index: true },
  initiatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  recipient: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  description: { type: String, default: "" },
  metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
  completedAt: Date
}, { timestamps: true });

const DepartmentWalletWithdrawalSchema = new mongoose.Schema({
  department: { type: mongoose.Schema.Types.ObjectId, ref: "Department", required: true, index: true },
  wallet: { type: mongoose.Schema.Types.ObjectId, ref: "DepartmentWallet", required: true },
  amount: { type: Number, required: true, min: 1 },
  status: { type: String, enum: ["pending", "processing", "paid", "rejected", "failed"], default: "pending", index: true },
  reference: { type: String, required: true, unique: true },
  payoutAccount: { type: payoutAccountSchema, required: true },
  requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  adminNote: String, processedAt: Date
}, { timestamps: true });

export const DepartmentWallet = mongoose.models.DepartmentWallet || mongoose.model("DepartmentWallet", DepartmentWalletSchema);
export const DepartmentWalletTransaction = mongoose.models.DepartmentWalletTransaction || mongoose.model("DepartmentWalletTransaction", DepartmentWalletTransactionSchema);
export const DepartmentWalletWithdrawal = mongoose.models.DepartmentWalletWithdrawal || mongoose.model("DepartmentWalletWithdrawal", DepartmentWalletWithdrawalSchema);
