/**
 * ExamGuard / ExamCompass Personal Wallet API
 *
 * Mount in index.js:
 *   import walletRoutes from "./routes/wallet.js";
 *   app.use("/api/wallet", walletRoutes);
 *
 * Required environment:
 *   PAYSTACK_SECRET_KEY=sk_live_...
 *   FRONTEND_ORIGIN=https://...
 * Optional:
 *   WALLET_MIN_FUNDING_NAIRA=100
 *   WALLET_MAX_FUNDING_NAIRA=5000000
 *   WALLET_POINT_RATE=1                 // credit points per ₦1
 *   WALLET_MIN_WITHDRAWAL_NAIRA=500
 *
 * Important accounting rules:
 * - wallet.balance is deposited / non-withdrawable money.
 * - wallet.earnedCashBalance is earned cash and is withdrawable.
 * - User.creditPoints is the platform's existing spendable credit-point balance.
 * - Purchased points are recorded with source="wallet_purchase"; they are never
 *   added to earnedCashBalance and cannot be withdrawn.
 * - All wallet movements are recorded in WalletTransaction.
 *
 * This file deliberately does not change the existing User schema. It stores
 * wallet balances in a separate Wallet collection keyed to the authenticated
 * User document.
 */

import express from "express";
import mongoose from "mongoose";
import crypto from "crypto";
import User from "../models/User.js";
import Department from "../models/Department.js";
import { DepartmentWallet, DepartmentWalletTransaction } from "../models/DepartmentWallet.js";
import Resources from "../models/Resources.js";
import authMiddleware from "../middleware/auth.js";
import { sendUserTransactionEmail } from "../services/emailService.js";
import { sendNotificationToUser } from "../services/notificationService.js";

const router = express.Router();

const PAYSTACK_BASE = "https://api.paystack.co";
const MIN_FUNDING = Number(process.env.WALLET_MIN_FUNDING_NAIRA || 100);
const MAX_FUNDING = Number(process.env.WALLET_MAX_FUNDING_NAIRA || 5000000);
const POINT_RATE = Number(process.env.WALLET_POINT_RATE || 1);
export const TASK_POINT_VALUE_NAIRA = Number(process.env.TASK_POINT_VALUE_NAIRA || 0.5);
const MIN_WITHDRAWAL = Number(process.env.WALLET_MIN_WITHDRAWAL_NAIRA || 500);
const DVA_LOCK_MS = 3 * 60 * 1000;

// Push notifications are best-effort: transaction commits must never fail
// because OneSignal is unavailable or returns an error.
async function notifyWalletUser(userId, notificationData, label = "Wallet transaction") {
  try {
    await sendNotificationToUser(userId, notificationData);
  } catch (pushError) {
    console.error(`[Wallet][Push] ${label} notification failed:`, pushError);
  }
}

function formatNaira(amount) {
  return `₦${Number(amount || 0).toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const walletSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, unique: true, index: true },
  currency: { type: String, default: "NGN" },
  // Deposited funds. Not withdrawable.
  balance: { type: Number, default: 0, min: 0 },
  // Cash earned from approved platform activities. Withdrawable.
  earnedCashBalance: { type: Number, default: 0, min: 0 },
  // One-time marker preventing legacy task points from being converted twice.
  legacyTaskPointsMigratedAt: { type: Date, default: null },
  totalFunded: { type: Number, default: 0, min: 0 },
  totalEarned: { type: Number, default: 0, min: 0 },
  totalSpentOnPoints: { type: Number, default: 0, min: 0 },
  totalWithdrawn: { type: Number, default: 0, min: 0 },
  payoutAccount: {
    bankCode: String,
    bankName: String,
    accountNumber: String,
    accountName: String,
    verified: { type: Boolean, default: false },
    verifiedAt: Date,
    updatedAt: Date
  },
  // Paystack customer and permanently assigned student DVA.
  paystackCustomerCode: { type: String, default: "", index: true },
  dedicatedAccount: {
    id: Number,
    accountName: String,
    accountNumber: String,
    bankName: String,
    bankSlug: String,
    currency: { type: String, default: "NGN" },
    active: { type: Boolean, default: false },
    assigned: { type: Boolean, default: false },
    createdAt: Date,
    consentAt: Date,
    consentedBy: String
  },
  dedicatedAccountCreationLockUntil: Date,
  dvaReferences: [{ reference: { type: String, required: true }, amount: { type: Number, required: true }, createdAt: { type: Date, default: Date.now } }]
}, { timestamps: true });

const transactionSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  wallet: { type: mongoose.Schema.Types.ObjectId, ref: "Wallet", required: true, index: true },
  type: {
    type: String,
    enum: [
      "funding", "points_purchase", "earned_cash_credit",
      "withdrawal", "withdrawal_reversal", "adjustment", "department_earning_redirect"
    ],
    required: true
  },
  direction: { type: String, enum: ["credit", "debit"], required: true },
  amount: { type: Number, required: true, min: 0 },
  currency: { type: String, default: "NGN" },
  status: { type: String, enum: ["pending", "successful", "failed", "reversed"], default: "pending", index: true },
  reference: { type: String, unique: true, sparse: true, index: true },
  description: { type: String, default: "" },
  // "personal_wallet" or "earned_cash"; points are always platform-use-only.
  balanceType: { type: String, enum: ["personal_wallet", "earned_cash", "credit_points"], default: "personal_wallet" },
  metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
  completedAt: Date
}, { timestamps: true });

const withdrawalSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  wallet: { type: mongoose.Schema.Types.ObjectId, ref: "Wallet", required: true },
  amount: { type: Number, required: true, min: 1 },
  status: { type: String, enum: ["pending", "processing", "paid", "rejected", "failed"], default: "pending", index: true },
  reference: { type: String, required: true, unique: true },
  payoutAccount: {
    bankCode: String,
    bankName: String,
    accountNumber: String,
    accountName: String
  },
  adminNote: String,
  processedAt: Date
}, { timestamps: true });

const Wallet = mongoose.models.Wallet || mongoose.model("Wallet", walletSchema);
export const WalletTransaction = mongoose.models.WalletTransaction || mongoose.model("WalletTransaction", transactionSchema);
const WalletWithdrawal = mongoose.models.WalletWithdrawal || mongoose.model("WalletWithdrawal", withdrawalSchema);

const naira = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const makeReference = prefix => `${prefix}-${Date.now()}-${crypto.randomBytes(6).toString("hex").toUpperCase()}`;

function getUserId(req) {
  return req.user?.id || req.user?._id || req.user?.userId || req.user?.user?.id || req.user?.user?._id;
}

function normalizePhone(value) {
  const raw = String(value || "").trim();
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("0")) return `+234${digits.slice(1)}`;
  if (digits.length === 13 && digits.startsWith("234")) return `+${digits}`;
  if (raw.startsWith("+") && digits.length >= 10) return `+${digits}`;
  return "";
}

function splitName(value) {
  // ExamCompass fullname is stored as "Surname Firstname".
  // Paystack expects first_name followed by last_name.
  // Example: "Timothy Richard" -> first_name "Richard", last_name "Timothy".
  const parts = String(value || "Student").trim().split(/\s+/).filter(Boolean);

  if (!parts.length) {
    return { firstName: "Student", lastName: "Student" };
  }

  if (parts.length === 1) {
    return { firstName: parts[0], lastName: parts[0] };
  }

  const firstName = parts.pop();
  const lastName = parts.join(" ");

  return {
    firstName: firstName || "Student",
    lastName: lastName || "Student"
  };
}

function publicDedicatedAccount(account) {
  if (!account?.accountNumber || !account.active) return null;
  return {
    id: account.id || null,
    accountName: account.accountName || "",
    accountNumber: account.accountNumber || "",
    bankName: account.bankName || "",
    bankSlug: account.bankSlug || "",
    currency: account.currency || "NGN",
    active: Boolean(account.active),
    assigned: Boolean(account.assigned),
    createdAt: account.createdAt || null
  };
}

async function getWallet(userId, session = null) {
  let query = Wallet.findOneAndUpdate(
    { user: userId },
    { $setOnInsert: { user: userId } },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );
  if (session) query = query.session(session);
  return query;
}


// Release a referral reward only after every qualification condition is verified
// against server-side records. A stable reward key prevents duplicate credits.
export async function processPendingReferralReward(referredStudentId) {
  const student = await User.findById(referredStudentId).select("_id role referredBy emailVerified meta").lean();
  if (!student?.referredBy || student.emailVerified !== true) return { released: false, reason: "email_not_verified" };

  const wallet = await Wallet.findOne({ user: student._id }).lean();
  const payout = wallet?.payoutAccount;
  if (!payout?.accountNumber || !payout?.accountName || payout.verified !== true) {
    return { released: false, reason: "verified_bank_account_required" };
  }

  const qualifyingDeposit = await WalletTransaction.findOne({
    user: student._id,
    type: "funding",
    direction: "credit",
    status: "successful",
    amount: { $gte: 500 }
  }).select("_id amount reference").lean();
  if (!qualifyingDeposit) return { released: false, reason: "minimum_deposit_required" };

  const referrer = await User.findById(student.referredBy).select("_id role status approved active");
  if (!referrer) return { released: false, reason: "referrer_not_found" };
  if (!["student", "ambassador"].includes(referrer.role)) return { released: false, reason: "unsupported_referrer_role" };
  if (referrer.role === "ambassador" &&
      !(referrer.status === "approved" && referrer.approved === true && referrer.active === true)) {
    return { released: false, reason: "ambassador_not_approved" };
  }

  const isAmbassador = referrer.role === "ambassador";
  const points = isAmbassador ? 30 : 15;
  const key = `referral:${String(student._id)}`;
  const credit = isAmbassador
    ? { $inc: { points, "meta.ambassador.rewardPoints": points, "meta.ambassador.nonWithdrawableReferralPoints": points } }
    : { $inc: { creditPoints: points } };
  const creditedEntry = {
    key,
    type: "referral",
    title: isAmbassador ? "Verified student referral task points" : "Verified student referral credit points",
    points,
    date: new Date(),
    by: String(student._id),
    referenceId: String(qualifyingDeposit._id),
    status: "credited"
  };

  // First transition the existing pending entry. The status predicate makes
  // concurrent verification/payment callbacks idempotent.
  let updated = await User.findOneAndUpdate(
    { _id: referrer._id, rewardHistory: { $elemMatch: { key, status: "pending" } } },
    { ...credit, $set: {
      "rewardHistory.$.status": "credited",
      "rewardHistory.$.date": new Date(),
      "rewardHistory.$.referenceId": String(qualifyingDeposit._id)
    } },
    { new: true }
  );
  // Compatibility path for referral records created before pending history was
  // introduced. It still permits only one credit for this referred student.
  if (!updated) {
    updated = await User.findOneAndUpdate(
      { _id: referrer._id, "rewardHistory.key": { $ne: key } },
      { ...credit, $push: { rewardHistory: creditedEntry } },
      { new: true }
    );
  }
  if (!updated) return { released: false, alreadyCredited: true };

  await User.updateOne(
    { _id: student._id },
    { $set: {
      "meta.referralReward.status": "credited",
      "meta.referralReward.points": points,
      "meta.referralReward.creditedAt": new Date(),
      "meta.referralReward.depositTransaction": String(qualifyingDeposit._id)
    } }
  );
  return { released: true, points, rewardType: isAmbassador ? "task_points" : "credit_points" };
}

async function paystackRequest(endpoint, options = {}) {
  const secret = process.env.PAYSTACK_SECRET_KEY;
  if (!secret) {
    const error = new Error("Paystack is not configured. Set PAYSTACK_SECRET_KEY.");
    error.status = 503;
    throw error;
  }
  const response = await fetch(`${PAYSTACK_BASE}${endpoint}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.status) {
    const error = new Error(data.message || "Paystack request failed.");
    error.status = response.status || 502;
    error.paystack = data;
    throw error;
  }
  return data.data;
}

async function completeFunding(reference) {
  const tx = await WalletTransaction.findOne({ reference, type: "funding" });
  if (!tx) {
    const error = new Error("Wallet funding reference was not found.");
    error.status = 404;
    throw error;
  }
  if (tx.status === "successful") return { alreadyProcessed: true, transaction: tx };

  const payment = await paystackRequest(`/transaction/verify/${encodeURIComponent(reference)}`);
  if (payment.status !== "success") {
    await WalletTransaction.updateOne(
      { _id: tx._id, status: "pending" },
      { $set: { status: "failed", metadata: { ...tx.metadata, paystackStatus: payment.status } } }
    );
    const error = new Error("Payment has not been completed successfully.");
    error.status = 400;
    throw error;
  }

  const paidNaira = naira(Number(payment.amount) / 100);
  const requestedNaira = naira(tx.amount);
  if (!Number.isFinite(paidNaira) || paidNaira < requestedNaira) {
    const error = new Error("Verified payment amount is less than the requested wallet funding amount.");
    error.status = 409;
    throw error;
  }
  // Paystack may charge the customer a gateway fee on top of the wallet amount.
  // Only accept a modest, bounded difference; never credit the fee to the wallet.
  const gatewayFee = naira(paidNaira - requestedNaira);
  const maxGatewayFeePercent = Math.max(0, Number(process.env.WALLET_MAX_GATEWAY_FEE_PERCENT || 5));
  const maxGatewayFee = naira(requestedNaira * maxGatewayFeePercent / 100 + 1);
  if (gatewayFee > maxGatewayFee) {
    const error = new Error("Verified payment exceeds the permitted gateway-fee allowance. Manual review is required.");
    error.status = 409;
    throw error;
  }
  if (payment.currency && payment.currency !== "NGN") {
    const error = new Error("Only NGN payments are accepted for this wallet.");
    error.status = 400;
    throw error;
  }

  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      const currentTx = await WalletTransaction.findOne({ _id: tx._id, status: "pending" }).session(session);
      if (!currentTx) {
        const latest = await WalletTransaction.findById(tx._id).session(session);
        result = { alreadyProcessed: true, transaction: latest };
        return;
      }
      const wallet = await Wallet.findById(currentTx.wallet).session(session);
      if (!wallet) throw new Error("Wallet record not found.");
      wallet.balance = naira(wallet.balance + requestedNaira);
      wallet.totalFunded = naira(wallet.totalFunded + requestedNaira);
      await wallet.save({ session });

      currentTx.status = "successful";
      currentTx.completedAt = new Date();
      currentTx.metadata = {
        ...currentTx.metadata,
        paystackTransactionId: payment.id,
        channel: payment.channel,
        paidAt: payment.paid_at,
        requestedAmount: requestedNaira,
        actualAmountCharged: paidNaira,
        gatewayFee,
        walletCredit: requestedNaira
      };
      await currentTx.save({ session });
      result = { alreadyProcessed: false, transaction: currentTx };
    });
    await processPendingReferralReward(tx.user).catch(err => console.error("[ReferralReward] release after funding failed:", err));
    if (!result.alreadyProcessed) {
      await notifyWalletUser(tx.user, {
        title: "Wallet funded successfully",
        message: `${formatNaira(requestedNaira)} has been added to your personal wallet.`,
        type: "wallet_funded", url: "/personal-wallet.html",
        data: { reference, amount: requestedNaira, direction: "credit", status: "successful", balanceType: "personal_wallet", transactionType: "funding" }
      }, "Wallet funding");
      try {
        await sendUserTransactionEmail(tx.user, "wallet_funded", { amount: requestedNaira, reference, description: "Paystack wallet funding", direction: "credit", status: "successful", balanceType: "personal_wallet", date: new Date() });
      } catch (emailError) {
        console.error("[Wallet][Email] Funding email failed:", emailError);
      }
    }
    return result;
  } finally {
    await session.endSession();
  }
}


/**
 * One-time migration for task points awarded before task-point cash conversion
 * was connected. User.points is the existing task/reward-points balance.
 * The migration is recorded in the wallet ledger and protected by a stable
 * reference plus a wallet marker, so page refreshes cannot credit it twice.
 */
async function migrateLegacyTaskPointsToCash(userId, taskPoints) {
  const session = await mongoose.startSession();
  try {
    let result;
    let migrationEmail = null;
    await session.withTransaction(async () => {
      const wallet = await getWallet(userId, session);
      if (wallet.legacyTaskPointsMigratedAt) {
        result = wallet;
        return;
      }

      const reference = `LEGACY-TASK-POINTS-${String(userId)}`;
      const existing = await WalletTransaction.findOne({ reference }).session(session);

      if (!existing) {
        const points = Math.max(0, Number(taskPoints) || 0);
        const taskUser = await User.findById(userId).select("meta").session(session).lean();
        const protectedReferralPoints = Math.max(0, Number(taskUser?.meta?.ambassador?.nonWithdrawableReferralPoints || 0));
        const convertiblePoints = Math.max(0, points - protectedReferralPoints);
        const amount = naira(convertiblePoints * TASK_POINT_VALUE_NAIRA);

        if (amount > 0) {
          const migrationMetadata = { source: "legacy_task_points_migration", taskPoints: convertiblePoints, protectedReferralPoints, pointValueNaira: TASK_POINT_VALUE_NAIRA };
          const redirected = await redirectAssignedStaffEarningInSession(userId, amount, "Conversion of existing approved task points", reference, migrationMetadata, session);
          if (!redirected?.redirected) {
            wallet.earnedCashBalance = naira(wallet.earnedCashBalance + amount);
            wallet.totalEarned = naira(wallet.totalEarned + amount);
            await WalletTransaction.create([{ user: userId, wallet: wallet._id, type: "earned_cash_credit", direction: "credit", amount, status: "successful", reference, balanceType: "earned_cash", description: "Conversion of existing approved task points", completedAt: new Date(), metadata: migrationMetadata }], { session });
            migrationEmail = { amount, reference, description: "Conversion of existing approved task points" };
          }
        }
      }

      wallet.legacyTaskPointsMigratedAt = new Date();
      await wallet.save({ session });
      result = wallet;
    });
    if (migrationEmail) {
      await notifyWalletUser(userId, {
        title: "Legacy earnings converted",
        message: `${formatNaira(migrationEmail.amount)} has been added to your withdrawable earned-cash balance.`,
        type: "earned_cash_credited", url: "/personal-wallet.html",
        data: { ...migrationEmail, direction: "credit", status: "successful", balanceType: "earned_cash", transactionType: "earned_cash_credit", source: "legacy_task_points_migration" }
      }, "Legacy earnings migration");
      try {
        await sendUserTransactionEmail(userId, "earned_cash_credited", { ...migrationEmail, direction: "credit", status: "successful", balanceType: "earned_cash", date: new Date() });
      } catch (emailError) {
        console.error("[Wallet][Email] Legacy earnings migration email failed:", emailError);
      }
    }
    return result;
  } finally {
    await session.endSession();
  }
}

// GET /api/wallet — current balances and summary.
router.get("/", authMiddleware, async (req, res) => {
  try {
    const userId = getUserId(req);
    const user = await User.findById(userId).select("creditPoints points fullname username email");
    if (!user) return res.status(404).json({ message: "User not found." });

    let wallet = await getWallet(userId);
    wallet = await migrateLegacyTaskPointsToCash(userId, Number(user.points || 0));

    res.json({
      success: true,
      wallet: {
        balance: wallet.balance,
        personalWalletBalance: wallet.balance,
        earnedCashBalance: wallet.earnedCashBalance,
        withdrawableBalance: wallet.earnedCashBalance,
        taskPoints: Number(user.points || 0),
        pointsRate: TASK_POINT_VALUE_NAIRA,
        creditPoints: Number(user.creditPoints || 0),
        currency: wallet.currency,
        totalFunded: wallet.totalFunded,
        totalEarned: wallet.totalEarned,
        totalSpentOnPoints: wallet.totalSpentOnPoints,
        totalWithdrawn: wallet.totalWithdrawn,
        payoutAccount: wallet.payoutAccount || null,
        dedicatedAccount: publicDedicatedAccount(wallet.dedicatedAccount),
        hasDedicatedAccount: Boolean(wallet.dedicatedAccount?.accountNumber && wallet.dedicatedAccount?.active)
      }
    });
  } catch (error) {
    console.error("[Wallet] load error:", error);
    res.status(500).json({ message: "Unable to load wallet." });
  }
});

// GET /api/wallet/transactions?page=1&limit=20&type=funding
router.get("/transactions", authMiddleware, async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const filter = { user: getUserId(req) };
    if (req.query.type) filter.type = req.query.type;
    if (req.query.status) filter.status = req.query.status;

    const [transactions, total] = await Promise.all([
      WalletTransaction.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      WalletTransaction.countDocuments(filter)
    ]);
    res.json({ success: true, transactions, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
  } catch (error) {
    console.error("[Wallet] transactions error:", error);
    res.status(500).json({ message: "Unable to load wallet transactions." });
  }
});

// POST /api/wallet/fund/initialize { amount, callbackUrl }
router.post("/fund/initialize", authMiddleware, async (req, res) => {
  try {
    const amount = naira(req.body.amount);
    if (!Number.isFinite(amount) || amount < MIN_FUNDING || amount > MAX_FUNDING) {
      return res.status(400).json({ message: `Funding amount must be between ₦${MIN_FUNDING} and ₦${MAX_FUNDING.toLocaleString()}.` });
    }
    const user = await User.findById(getUserId(req)).select("email fullname username");
    if (!user) return res.status(404).json({ message: "User not found." });
    if (!user.email) return res.status(400).json({ message: "Add an email address to your account before funding your wallet." });

    const wallet = await getWallet(user._id);
    const reference = makeReference("WALLET-FUND");
    const callbackUrl = typeof req.body.callbackUrl === "string" && /^https:\/\//i.test(req.body.callbackUrl)
      ? req.body.callbackUrl
      : `${(process.env.FRONTEND_ORIGIN || "https://examguard.com.ng").replace(/\/$/, "")}/personal-wallet.html`;

    const tx = await WalletTransaction.create({
      user: user._id,
      wallet: wallet._id,
      type: "funding",
      direction: "credit",
      amount,
      status: "pending",
      reference,
      balanceType: "personal_wallet",
      description: "Wallet funding",
      metadata: { initiatedAt: new Date() }
    });

    try {
      const payment = await paystackRequest("/transaction/initialize", {
        method: "POST",
        body: JSON.stringify({
          email: user.email,
          amount: Math.round(amount * 100),
          currency: "NGN",
          reference,
          callback_url: callbackUrl,
          metadata: {
            purpose: "personal_wallet_funding",
            userId: String(user._id),
            walletId: String(wallet._id),
            walletTransactionId: String(tx._id)
          }
        })
      });
      tx.metadata = { ...tx.metadata, accessCode: payment.access_code };
      await tx.save();
      return res.json({
        success: true,
        reference,
        authorization_url: payment.authorization_url,
        authorizationUrl: payment.authorization_url,
        access_code: payment.access_code,
        amount
      });
    } catch (error) {
      tx.status = "failed";
      tx.metadata = { ...tx.metadata, initializationError: error.message };
      await tx.save();
      throw error;
    }
  } catch (error) {
    console.error("[Wallet] funding initialization error:", error);
    res.status(error.status || 500).json({ message: error.message || "Unable to initialize wallet funding." });
  }
});

// POST /api/wallet/fund/verify { reference }
router.post("/fund/verify", authMiddleware, async (req, res) => {
  try {
    const { reference } = req.body;
    if (!reference || typeof reference !== "string") return res.status(400).json({ message: "Payment reference is required." });
    const tx = await WalletTransaction.findOne({ reference, user: getUserId(req), type: "funding" });
    if (!tx) return res.status(404).json({ message: "Funding transaction not found." });
    const result = await completeFunding(reference);
    await processPendingReferralReward(getUserId(req)).catch(err => console.error("[ReferralReward] release after funding failed:", err));
    const wallet = await getWallet(getUserId(req));
    res.json({
      success: true,
      alreadyProcessed: result.alreadyProcessed,
      message: "Wallet funding verified.",
      balance: wallet.balance,
      transaction: result.transaction
    });
  } catch (error) {
    res.status(error.status || 500).json({ message: error.message || "Unable to verify wallet funding." });
  }
});

// POST /api/wallet/webhook — Paystack webhook. Set this URL in Paystack:
// https://YOUR_API_HOST/api/wallet/webhook
// Paystack signature is checked with PAYSTACK_SECRET_KEY and the transaction is
// independently verified against Paystack before the wallet is credited.
router.post("/webhook", async (req, res) => {
  try {
    const secret = process.env.PAYSTACK_SECRET_KEY;
    if (!secret) return res.sendStatus(503);
    const signature = req.headers["x-paystack-signature"];
    const raw = req.rawBody;
    if (!signature || !raw) return res.status(400).json({ message: "Missing Paystack signature or raw request body." });
    const expected = crypto.createHmac("sha512", secret).update(raw).digest("hex");
    const a = Buffer.from(String(signature));
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.sendStatus(401);

    if (req.body?.event !== "charge.success") return res.sendStatus(200);
    const eventData = req.body?.data || {};
    const reference = String(eventData.reference || "").trim();
    if (!reference) return res.sendStatus(200);

    // Checkout funding uses a wallet transaction reference and is verified server-to-server.
    const fundingTx = await WalletTransaction.findOne({ reference, type: "funding" });
    if (fundingTx) {
      try {
        await completeFunding(reference);
      } catch (error) {
        console.error("[Wallet] webhook checkout funding processing error:", error);
        return res.sendStatus(error.status === 400 ? 200 : 500);
      }
      return res.sendStatus(200);
    }

    // Department wallet checkout funding shares the same verified Paystack webhook.
    // It is kept in a separate ledger and never credits a staff member's personal wallet.
    const { DepartmentWallet, DepartmentWalletTransaction } = await import("../models/DepartmentWallet.js");
    const departmentFunding = await DepartmentWalletTransaction.findOne({ reference, type: "funding" });
    if (departmentFunding) {
      try {
        const verified = await paystackRequest(`/transaction/verify/${encodeURIComponent(reference)}`);
        if (verified.status !== "success" || Math.round(Number(verified.amount)) !== Math.round(Number(departmentFunding.amountNaira) * 100) || String(verified.currency).toUpperCase() !== "NGN" || String(verified.metadata?.departmentId) !== String(departmentFunding.department)) return res.sendStatus(200);
        const session = await mongoose.startSession();
        try {
          await session.withTransaction(async () => {
            const fresh = await DepartmentWalletTransaction.findOne({ _id: departmentFunding._id, status: "pending" }).session(session);
            if (!fresh) return;
            const wallet = await DepartmentWallet.findById(fresh.wallet).session(session);
            if (!wallet) throw new Error("Department wallet not found for verified funding");
            wallet.balancePoints = Number(wallet.balancePoints || 0) + Number(fresh.points || 0);
            wallet.totalFundedNaira = Number(wallet.totalFundedNaira || 0) + Number(fresh.amountNaira || 0);
            wallet.totalPointsIssued = Number(wallet.totalPointsIssued || 0) + Number(fresh.points || 0);
            await wallet.save({ session });
            fresh.status = "successful";
            fresh.completedAt = new Date();
            fresh.metadata = { ...(fresh.metadata || {}), paystackTransactionId: verified.id, channel: verified.channel, verifiedBy: "paystack_webhook" };
            await fresh.save({ session });
          });
        } finally { await session.endSession(); }
      } catch (error) {
        console.error("[Wallet] department funding webhook processing error:", error);
        return res.sendStatus(500);
      }
      return res.sendStatus(200);
    }

    // Paystack DVA transfers are identified by the dedicated_nuban channel.
    const eventChannel = String(eventData.authorization?.channel || "").toLowerCase();
    if (eventChannel !== "dedicated_nuban") return res.sendStatus(200);

    const verified = await paystackRequest(`/transaction/verify/${encodeURIComponent(reference)}`);
    const auth = verified.authorization || {};
    const verifiedChannel = String(auth.channel || "").toLowerCase();
    const receiverNumber = String(
      auth.receiver_bank_account_number || auth.receiver_account_number || auth.account_number ||
      verified.receiver_bank_account_number || eventData.authorization?.receiver_bank_account_number || ""
    ).replace(/\D/g, "");
    const customerCode = String(verified.customer?.customer_code || eventData.customer?.customer_code || "").trim();
    const amountKobo = Number(verified.amount);
    const verifiedReference = String(verified.reference || "").trim();
    if (String(verified.status || "").toLowerCase() !== "success" || verifiedReference !== reference ||
        !Number.isSafeInteger(amountKobo) || amountKobo <= 0 || String(verified.currency || "").toUpperCase() !== "NGN" ||
        (verifiedChannel && verifiedChannel !== "dedicated_nuban")) {
      console.warn("[Wallet][DVA] Transfer failed verification checks", { reference, status: verified.status, verifiedReference, amountKobo, currency: verified.currency, verifiedChannel });
      return res.sendStatus(200);
    }

    // Department dedicated accounts are checked before personal student wallets.
    let departmentWallet = null;
    if (receiverNumber) departmentWallet = await DepartmentWallet.findOne({ "dedicatedAccount.accountNumber": receiverNumber, "dedicatedAccount.active": true });
    if (!departmentWallet && !receiverNumber && customerCode) departmentWallet = await DepartmentWallet.findOne({ paystackCustomerCode: customerCode, "dedicatedAccount.active": true });
    if (departmentWallet) {
      if (receiverNumber && String(departmentWallet.dedicatedAccount?.accountNumber) !== receiverNumber) return res.sendStatus(200);
      if (!receiverNumber && customerCode && String(departmentWallet.paystackCustomerCode) !== customerCode) return res.sendStatus(200);
      const amount = naira(amountKobo / 100);
      const points = Math.floor(amount * POINT_RATE);
      const payerName = String(auth.sender_name || `${eventData.customer?.first_name || ""} ${eventData.customer?.last_name || ""}`.trim() || "Bank transfer").trim();
      const session = await mongoose.startSession(); let duplicate = false;
      try { await session.withTransaction(async () => {
        const existing = await DepartmentWalletTransaction.findOne({ reference }).session(session);
        if (existing) { duplicate = true; return; }
        const current = await DepartmentWallet.findById(departmentWallet._id).session(session);
        if (!current?.dedicatedAccount?.active) throw new Error("Department dedicated account is no longer active.");
        current.balancePoints = Number(current.balancePoints || 0) + points;
        current.totalFundedNaira = Number(current.totalFundedNaira || 0) + amount;
        current.totalPointsIssued = Number(current.totalPointsIssued || 0) + points;
        current.dvaReferences.push({ reference, amount, createdAt: new Date(verified.paid_at || Date.now()) });
        await current.save({ session });
        await DepartmentWalletTransaction.create([{ department: current.department, wallet: current._id, type: "funding", direction: "credit", amountNaira: amount, points, reference, status: "successful", description: "Department dedicated virtual account bank transfer", completedAt: new Date(verified.paid_at || Date.now()), metadata: { source: "paystack_department_dva", paystackTransactionId: String(verified.id || ""), payerName, receivingAccountLast4: receiverNumber.slice(-4), paystackCustomerCode: customerCode } }], { session });
      }); } finally { await session.endSession(); }
      return res.status(200).json({ received: true, duplicate, handled: "department_wallet_dva" });
    }

    let wallet = null;
    if (receiverNumber) {
      wallet = await Wallet.findOne({ "dedicatedAccount.accountNumber": receiverNumber, "dedicatedAccount.active": true });
    }
    // Customer-code fallback is only used when Paystack omits the receiving account number.
    if (!wallet && !receiverNumber && customerCode) {
      wallet = await Wallet.findOne({ paystackCustomerCode: customerCode, "dedicatedAccount.active": true });
    }
    if (!wallet) {
      console.warn("[Wallet][DVA] No wallet matched receiving account", { reference, receiverAccountLast4: receiverNumber ? receiverNumber.slice(-4) : null, customerCode: customerCode || null });
      return res.sendStatus(200);
    }
    if (receiverNumber && String(wallet.dedicatedAccount?.accountNumber) !== receiverNumber) return res.sendStatus(200);
    if (!receiverNumber && customerCode && String(wallet.paystackCustomerCode) !== customerCode) return res.sendStatus(200);

    const amount = naira(amountKobo / 100);
    const payerName = String(auth.sender_name || `${eventData.customer?.first_name || ""} ${eventData.customer?.last_name || ""}`.trim() || "Bank transfer").trim();
    const payerEmail = String(verified.customer?.email || eventData.customer?.email || "").trim().toLowerCase();
    // Credit the balance and write the ledger entry in one MongoDB transaction.
    // The unique transaction reference makes repeated webhook deliveries idempotent.
    const session = await mongoose.startSession();
    let duplicate = false;
    try {
      await session.withTransaction(async () => {
        const existing = await WalletTransaction.findOne({ reference }).session(session);
        if (existing) { duplicate = true; return; }
        const currentWallet = await Wallet.findById(wallet._id).session(session);
        if (!currentWallet || !currentWallet.dedicatedAccount?.active ||
            (receiverNumber && String(currentWallet.dedicatedAccount.accountNumber) !== receiverNumber)) {
          throw new Error("The receiving dedicated account is no longer active or does not match.");
        }
        currentWallet.balance = naira(currentWallet.balance + amount);
        currentWallet.totalFunded = naira(currentWallet.totalFunded + amount);
        currentWallet.dvaReferences.push({ reference, amount, createdAt: new Date(verified.paid_at || Date.now()) });
        await currentWallet.save({ session });
        await WalletTransaction.create([{
          user: currentWallet.user, wallet: currentWallet._id, type: "funding", direction: "credit", amount,
          status: "successful", reference, balanceType: "personal_wallet",
          description: "Paystack dedicated virtual account bank transfer",
          completedAt: new Date(verified.paid_at || Date.now()),
          metadata: {
            source: "paystack_dva", paystackTransactionId: String(verified.id || ""),
            channel: verifiedChannel || "dedicated_nuban", payerName, payerEmail,
            senderBank: String(auth.sender_bank || ""),
            receivingBank: String(auth.receiver_bank || currentWallet.dedicatedAccount?.bankName || ""),
            receivingAccountLast4: receiverNumber.slice(-4), paystackCustomerCode: customerCode || currentWallet.paystackCustomerCode || ""
          }
        }], { session });
      });
    } finally {
      await session.endSession();
    }
    if (duplicate) return res.status(200).json({ received: true, duplicate: true });
    await processPendingReferralReward(wallet.user).catch(err => console.error("[ReferralReward] release after DVA funding failed:", err));
    await notifyWalletUser(wallet.user, {
      title: "Wallet deposit received",
      message: `${formatNaira(amount)} has been credited to your wallet by bank transfer.`,
      type: "wallet_funded", url: "/personal-wallet.html",
      data: { reference, amount, direction: "credit", status: "successful", balanceType: "personal_wallet", transactionType: "funding", source: "paystack_dva" }
    }, "Dedicated-account funding");
    try {
      await sendUserTransactionEmail(wallet.user, "wallet_funded", { amount, reference, description: "Paystack dedicated virtual account bank transfer", direction: "credit", status: "successful", balanceType: "personal_wallet", date: new Date(verified.paid_at || Date.now()) });
    } catch (emailError) {
      console.error("[Wallet][Email] Dedicated-account funding email failed:", emailError);
    }
    console.info("[Wallet][DVA] Student wallet credited", { walletId: String(wallet._id), userId: String(wallet.user), reference, amount, receiverAccountLast4: receiverNumber.slice(-4) });
    return res.status(200).json({ received: true, handled: "student_wallet_dva" });
  } catch (error) {
    console.error("[Wallet] Paystack webhook error:", error);
    return res.sendStatus(500);
  }
});

// POST /api/wallet/points/purchase { amount } — debit personal wallet, credit
// the existing User.creditPoints field. Purchased points are not cash/earnings.
router.post("/points/purchase", authMiddleware, async (req, res) => {
  const amount = naira(req.body.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_FUNDING) {
    return res.status(400).json({ message: "Enter a valid amount to convert to credit points." });
  }
  if (!Number.isFinite(POINT_RATE) || POINT_RATE <= 0) {
    return res.status(500).json({ message: "Wallet point conversion rate is not configured correctly." });
  }

  const userId = getUserId(req);
  const session = await mongoose.startSession();
  try {
    let response;
    await session.withTransaction(async () => {
      const wallet = await getWallet(userId, session);
      const user = await User.findById(userId).session(session);
      if (!user) {
        const error = new Error("User not found.");
        error.status = 404;
        throw error;
      }
      if (wallet.balance < amount) {
        const error = new Error("Insufficient personal wallet balance.");
        error.status = 400;
        throw error;
      }
      const points = Math.floor(amount * POINT_RATE);
      if (points < 1) {
        const error = new Error("This amount is too small to purchase credit points.");
        error.status = 400;
        throw error;
      }

      wallet.balance = naira(wallet.balance - amount);
      wallet.totalSpentOnPoints = naira(wallet.totalSpentOnPoints + amount);
      user.creditPoints = Number(user.creditPoints || 0) + points;
      await wallet.save({ session });
      await user.save({ session });

      const reference = makeReference("POINTS");
      await WalletTransaction.create([{
        user: userId,
        wallet: wallet._id,
        type: "points_purchase",
        direction: "debit",
        amount,
        status: "successful",
        reference,
        balanceType: "personal_wallet",
        description: `Purchased ${points.toLocaleString()} platform credit points`,
        completedAt: new Date(),
        metadata: { points, pointRate: POINT_RATE, source: "wallet_purchase", withdrawable: false }
      }], { session });

      response = { points, creditPoints: user.creditPoints, personalWalletBalance: wallet.balance, reference };
    });
    // The wallet transaction and credit-point balance are committed before any
    // external notification is attempted. A push failure must not undo the purchase.
    try {
      await sendNotificationToUser(userId, {
        title: "Credit points purchased successfully",
        message: `${Number(response.points).toLocaleString("en-NG")} credit points have been added to your ExamGuard account.`,
        type: "wallet_points_purchased",
        url: "/personal-wallet.html",
        data: {
          reference: response.reference,
          points: response.points,
          creditPoints: response.creditPoints,
          amount,
          transactionType: "points_purchase"
        }
      });
    } catch (pushError) {
      console.error("[Wallet][Push] Credit-points purchase notification failed:", pushError);
    }

    try {
      await sendUserTransactionEmail(userId, "points_purchased", { amount, points: response.points, reference: response.reference, description: "Personal wallet credit-points purchase", direction: "debit", status: "successful", balanceType: "personal_wallet", date: new Date() });
    } catch (emailError) {
      console.error("[Wallet][Email] Credit-points purchase email failed:", emailError);
    }
    res.json({ success: true, message: "Credit points purchased successfully.", ...response });
  } catch (error) {
    console.error("[Wallet] points purchase error:", error);
    res.status(error.status || 500).json({ message: error.message || "Unable to purchase credit points." });
  } finally {
    await session.endSession();
  }
});

// GET /api/wallet/dedicated-account — retrieve this student's assigned Paystack DVA.
router.get("/dedicated-account", authMiddleware, async (req, res) => {
  try {
    const wallet = await getWallet(getUserId(req));
    return res.json({ success: true, account: publicDedicatedAccount(wallet.dedicatedAccount), accountReady: Boolean(wallet.dedicatedAccount?.accountNumber && wallet.dedicatedAccount?.active) });
  } catch (error) {
    console.error("[Wallet][DVA] load failed:", error);
    return res.status(500).json({ success: false, message: "Unable to load your dedicated bank account." });
  }
});

// POST /api/wallet/dedicated-account { consent: true }
// Creates/reuses a Paystack customer and permanently assigns one DVA per student wallet.
router.post("/dedicated-account", authMiddleware, async (req, res) => {
  const userId = getUserId(req);
  let lockAcquired = false;
  try {
    if (req.body?.consent !== true) return res.status(400).json({ success: false, message: "Please confirm that you authorize ExamCompass to use your profile details to create your dedicated bank account." });
    if (!userId || !mongoose.isValidObjectId(userId)) return res.status(401).json({ success: false, message: "Your authenticated student account could not be identified." });
    const user = await User.findById(userId).select("email fullname name firstName lastName phone phoneNumber mobile country");
    if (!user) return res.status(404).json({ success: false, message: "User not found." });
    const email = String(user.email || "").trim().toLowerCase();
    const fullName = String(user.fullname || user.name || `${user.firstName || ""} ${user.lastName || ""}`.trim()).trim();
    const phone = normalizePhone(user.phone || user.phoneNumber || user.mobile);
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ success: false, message: "Add a valid email address to your student profile before creating a dedicated account." });
    if (!fullName || fullName.toLowerCase() === "student") return res.status(400).json({ success: false, message: "Add your full name to your student profile before creating a dedicated account." });
    if (!phone) return res.status(400).json({ success: false, message: "Add a valid Nigerian phone number to your student profile before creating a dedicated account." });
    if (user.country && !/^(NG|NIGERIA)$/i.test(String(user.country).trim())) return res.status(400).json({ success: false, message: "Nigerian dedicated virtual accounts are available only for Nigerian profiles." });

    let wallet = await getWallet(userId);
    if (wallet.dedicatedAccount?.accountNumber && wallet.dedicatedAccount.active) return res.json({ success: true, alreadyAssigned: true, account: publicDedicatedAccount(wallet.dedicatedAccount), message: "Your dedicated bank account is already active." });

    const now = new Date();
    const lock = await Wallet.findOneAndUpdate(
      { user: userId, $and: [
        { $or: [{ "dedicatedAccount.accountNumber": { $exists: false } }, { "dedicatedAccount.active": false }, { "dedicatedAccount.accountNumber": null }] },
        { $or: [{ dedicatedAccountCreationLockUntil: { $exists: false } }, { dedicatedAccountCreationLockUntil: null }, { dedicatedAccountCreationLockUntil: { $lt: now } }] }
      ] },
      { $set: { dedicatedAccountCreationLockUntil: new Date(Date.now() + DVA_LOCK_MS) } },
      { new: true }
    ).lean();
    if (!lock) {
      wallet = await Wallet.findOne({ user: userId });
      if (wallet?.dedicatedAccount?.accountNumber && wallet.dedicatedAccount.active) return res.json({ success: true, alreadyAssigned: true, account: publicDedicatedAccount(wallet.dedicatedAccount) });
      return res.status(409).json({ success: false, message: "A dedicated account request is already being processed. Please wait briefly and refresh." });
    }
    lockAcquired = true;

    const { firstName, lastName } = splitName(fullName);
    const metadata = { examcompassUserId: String(userId), examcompassWalletId: String(lock._id), purpose: "student_wallet_funding" };
    let customer = null;
    if (lock.paystackCustomerCode) {
      try { customer = await paystackRequest(`/customer/${encodeURIComponent(lock.paystackCustomerCode)}`); }
      catch (e) { if (e.status !== 404) throw e; }
    }
    if (!customer) {
      try { customer = await paystackRequest(`/customer/${encodeURIComponent(email)}`); }
      catch (e) { if (e.status !== 404) throw e; }
    }
    if (customer?.customer_code) {
      const mappedUser = customer.metadata?.examcompassUserId;
      if (mappedUser && String(mappedUser) !== String(userId)) {
        const conflict = new Error("This email is already linked to another ExamCompass wallet. Contact support to resolve the Paystack customer mapping.");
        conflict.status = 409; throw conflict;
      }
      const updated = await paystackRequest(`/customer/${encodeURIComponent(customer.customer_code)}`, {
        method: "PUT", body: JSON.stringify({ first_name: firstName, last_name: lastName, phone, metadata })
      });
      customer = { ...customer, ...updated };
    } else {
      try {
        customer = await paystackRequest("/customer", { method: "POST", body: JSON.stringify({ email, first_name: firstName, last_name: lastName, phone, metadata }) });
      } catch (createError) {
        if (![400, 409].includes(createError.status)) throw createError;
        customer = await paystackRequest(`/customer/${encodeURIComponent(email)}`);
        if (customer?.customer_code) {
          const updated = await paystackRequest(`/customer/${encodeURIComponent(customer.customer_code)}`, { method: "PUT", body: JSON.stringify({ first_name: firstName, last_name: lastName, phone, metadata }) });
          customer = { ...customer, ...updated };
        }
      }
    }
    if (!customer?.customer_code) throw new Error("Paystack did not return a valid customer code.");

    let dva = customer.dedicated_account;
    if (!(dva?.account_number && dva?.active && dva?.assigned)) {
      const requestBody = { customer: customer.customer_code, first_name: firstName, last_name: lastName, phone };
      if (String(process.env.PAYSTACK_SECRET_KEY || "").startsWith("sk_test_")) requestBody.preferred_bank = "test-bank";
      dva = await paystackRequest("/dedicated_account", { method: "POST", body: JSON.stringify(requestBody) });
    }
    if (!dva?.account_number || !dva?.account_name || !(dva.active === true || Number(dva.active) === 1)) throw new Error("Paystack did not return an active dedicated bank account. Check the Paystack dashboard and try again.");

    const accountRecord = {
      id: Number(dva.id) || undefined,
      accountName: String(dva.account_name), accountNumber: String(dva.account_number),
      bankName: String(dva.bank?.name || ""),
      bankSlug: String(dva.bank?.slug || dva.bank?.name || "").toLowerCase().replace(/\s+/g, "-"),
      currency: String(dva.currency || "NGN").toUpperCase(), active: true, assigned: Boolean(dva.assigned),
      createdAt: dva.created_at ? new Date(dva.created_at) : new Date(), consentAt: new Date(), consentedBy: String(userId)
    };
    await Wallet.updateOne({ _id: lock._id, user: userId }, {
      $set: { paystackCustomerCode: String(customer.customer_code), dedicatedAccount: accountRecord },
      $unset: { dedicatedAccountCreationLockUntil: "" }
    }, { runValidators: true });
    const saved = await Wallet.findOne({ _id: lock._id, user: userId, paystackCustomerCode: String(customer.customer_code), "dedicatedAccount.accountNumber": accountRecord.accountNumber, "dedicatedAccount.active": true }).lean();
    if (!saved?.dedicatedAccount?.accountNumber) throw new Error("Paystack created the account, but ExamCompass could not confirm that it was saved. Do not retry repeatedly; contact support.");
    lockAcquired = false;
    console.info("[Wallet][DVA] Dedicated account assigned", { userId: String(userId), customerCode: customer.customer_code, accountNumberLast4: accountRecord.accountNumber.slice(-4), bankName: accountRecord.bankName, walletId: String(saved._id) });
    return res.status(201).json({ success: true, account: publicDedicatedAccount(saved.dedicatedAccount), message: "Your dedicated bank account is ready. You can now fund your ExamCompass wallet by bank transfer." });
  } catch (error) {
    if (lockAcquired) await Wallet.updateOne({ user: userId }, { $unset: { dedicatedAccountCreationLockUntil: "" } }).catch(() => {});
    console.error("[Wallet][DVA] Account creation failed:", { userId: String(userId || ""), status: error.status, message: error.message, paystackMessage: error.paystack?.message });
    return res.status(error.status || 502).json({ success: false, message: error.message || "Unable to create your dedicated bank account." });
  }
});

// GET /api/wallet/account — saved payout account details (not a Paystack DVA).
router.get("/account", authMiddleware, async (req, res) => {
  try {
    const wallet = await getWallet(getUserId(req));
    res.json({ success: true, account: wallet.payoutAccount || null, virtualAccount: publicDedicatedAccount(wallet.dedicatedAccount), dedicatedAccount: publicDedicatedAccount(wallet.dedicatedAccount) });
  } catch (error) {
    res.status(500).json({ message: "Unable to load wallet account details." });
  }
});

// PUT /api/wallet/account — save bank account for earned-cash withdrawals.
router.put("/account", authMiddleware, async (req, res) => {
  try {
    const { bankCode, bankName, accountNumber, accountName } = req.body;
    if (![bankCode, bankName, accountNumber, accountName].every(v => typeof v === "string" && v.trim())) {
      return res.status(400).json({ message: "Bank name, bank code, account number and account name are required." });
    }
    if (!/^\d{10}$/.test(accountNumber.trim())) return res.status(400).json({ message: "Enter a valid 10-digit Nigerian account number." });
    const resolved = await paystackRequest(`/bank/resolve?account_number=${encodeURIComponent(accountNumber.trim())}&bank_code=${encodeURIComponent(bankCode.trim())}`);
    const verifiedName = String(resolved.account_name || "").trim();
    if (!verifiedName || verifiedName.toLowerCase() !== accountName.trim().toLowerCase()) {
      return res.status(400).json({ message: "The account name could not be verified. Please confirm the bank and account number." });
    }
    const wallet = await getWallet(getUserId(req));
    wallet.payoutAccount = {
      bankCode: bankCode.trim(),
      bankName: bankName.trim(),
      accountNumber: accountNumber.trim(),
      accountName: verifiedName,
      verified: true,
      verifiedAt: new Date(),
      updatedAt: new Date()
    };
    await wallet.save();
    await processPendingReferralReward(getUserId(req)).catch(err => console.error("[ReferralReward] release after bank verification failed:", err));
    res.json({ success: true, message: "Payout account saved and verified.", account: wallet.payoutAccount });
  } catch (error) {
    res.status(500).json({ message: "Unable to save payout account." });
  }
});

// POST /api/wallet/withdraw { amount } — requests withdrawal from earned cash ONLY.
// This endpoint reserves the amount by reducing earnedCashBalance immediately.
router.post("/withdraw", authMiddleware, async (req, res) => {
  const amount = naira(req.body.amount);
  if (!Number.isFinite(amount) || amount < MIN_WITHDRAWAL) {
    return res.status(400).json({ message: `Minimum withdrawal is ₦${MIN_WITHDRAWAL.toLocaleString()}.` });
  }
  const userId = getUserId(req);
  const session = await mongoose.startSession();
  try {
    let withdrawal;
    await session.withTransaction(async () => {
      const wallet = await getWallet(userId, session);
      if (!wallet.payoutAccount?.accountNumber) {
        const error = new Error("Save a payout bank account before requesting a withdrawal.");
        error.status = 400;
        throw error;
      }
      if (wallet.earnedCashBalance < amount) {
        const error = new Error("Insufficient withdrawable earned cash. Deposited wallet funds and purchased credit points cannot be withdrawn.");
        error.status = 400;
        throw error;
      }
      wallet.earnedCashBalance = naira(wallet.earnedCashBalance - amount);
      await wallet.save({ session });

      const reference = makeReference("WITHDRAW");
      [withdrawal] = await WalletWithdrawal.create([{
        user: userId,
        wallet: wallet._id,
        amount,
        reference,
        payoutAccount: wallet.payoutAccount,
        status: "pending"
      }], { session });

      await WalletTransaction.create([{
        user: userId,
        wallet: wallet._id,
        type: "withdrawal",
        direction: "debit",
        amount,
        status: "pending",
        reference,
        balanceType: "earned_cash",
        description: "Earned cash withdrawal request",
        metadata: { withdrawalId: String(withdrawal._id) }
      }], { session });
    });
    await notifyWalletUser(userId, {
      title: "Withdrawal request submitted",
      message: `Your ${formatNaira(amount)} earned-cash withdrawal request is awaiting review.`,
      type: "withdrawal_requested", url: "/personal-wallet.html",
      data: { amount, reference: withdrawal.reference, direction: "debit", status: "pending", balanceType: "earned_cash", transactionType: "withdrawal" }
    }, "Withdrawal request");
    try {
      await sendUserTransactionEmail(userId, "withdrawal_requested", { amount, reference: withdrawal.reference, description: "Earned cash withdrawal request", direction: "debit", status: "pending", balanceType: "earned_cash", date: new Date() });
    } catch (emailError) {
      console.error("[Wallet][Email] Withdrawal-request email failed:", emailError);
    }
    res.status(201).json({ success: true, message: "Withdrawal request submitted for review.", withdrawal });
  } catch (error) {
    res.status(error.status || 500).json({ message: error.message || "Unable to submit withdrawal request." });
  } finally {
    await session.endSession();
  }
});

// GET /api/wallet/withdrawals — the student's own withdrawal requests.
router.get("/withdrawals", authMiddleware, async (req, res) => {
  try {
    const withdrawals = await WalletWithdrawal.find({ user: getUserId(req) }).sort({ createdAt: -1 }).limit(100).lean();
    res.json({ success: true, withdrawals });
  } catch (error) {
    res.status(500).json({ message: "Unable to load withdrawal requests." });
  }
});

/**
 * Internal integration helper for trusted server-side earning/task handlers.
 * Import it from this module and call it only AFTER validating that the
 * underlying earning activity is legitimate and has not already been paid.
 *
 * Example:
 *   import { creditEarnedCash } from "./wallet.js";
 *   await creditEarnedCash(userId, amount, "Approved task reward", uniqueRef);
 *
 * Never expose this helper through a public client-controlled request.
 */
async function findAssignedDepartmentForEarning(userId, metadata = {}) {
  const departmentId = String(metadata?.departmentId || "").trim();
  let department = null;
  if (departmentId && mongoose.isValidObjectId(departmentId)) {
    department = await Department.findOne({ _id: departmentId, "staff.user": userId }).select("_id name staff").lean();
  } else {
    // Resource/chapter earnings may carry only the resource's department name.
    // Use it only when it uniquely identifies a department the uploader belongs to.
    if (metadata?.resourceId && mongoose.isValidObjectId(String(metadata.resourceId))) {
      const resource = await Resources.findById(metadata.resourceId).select("department").lean();
      if (resource?.department) {
        const namedMatches = await Department.find({ name: resource.department, "staff.user": userId }).select("_id name staff").limit(2).lean();
        if (namedMatches.length === 1) department = namedMatches[0];
      }
    }
    if (!department) {
      // Otherwise auto-attribute only when the uploader is assigned to exactly one department.
      const assigned = await Department.find({ "staff.user": userId }).select("_id name staff").limit(2).lean();
      if (assigned.length === 1) department = assigned[0];
    }
  }
  if (!department || !(department.staff || []).some(member => String(member.user) === String(userId))) return null;
  return department;
}

async function redirectAssignedStaffEarningInSession(userId, amount, description, reference, metadata, session) {
  const department = await findAssignedDepartmentForEarning(userId, metadata);
  if (!department) return null;
  const existing = await WalletTransaction.findOne({ reference }).session(session);
  if (existing) return { redirected: true, duplicate: true, department };
  const wallet = await DepartmentWallet.findOneAndUpdate(
    { department: department._id }, { $setOnInsert: { department: department._id } },
    { new: true, upsert: true, setDefaultsOnInsert: true, session }
  );
  wallet.withdrawableBalanceNaira = naira(Number(wallet.withdrawableBalanceNaira || 0) + amount);
  wallet.totalEarningsNaira = naira(Number(wallet.totalEarningsNaira || 0) + amount);
  await wallet.save({ session });
  const departmentReference = `DEPT-EARN-${reference}`.slice(0, 120);
  await DepartmentWalletTransaction.create([{
    department: department._id, wallet: wallet._id, type: "staff_earning", direction: "credit",
    amountNaira: amount, points: 0, reference: departmentReference, status: "successful",
    recipient: userId, description: `${description} — credited to ${department.name} withdrawable wallet`,
    completedAt: new Date(), metadata: { ...metadata, sourceReference: reference, earningOwner: "department", uploaderId: String(userId) }
  }], { session });
  const personalWallet = await getWallet(userId, session);
  await WalletTransaction.create([{
    user: userId, wallet: personalWallet._id, type: "department_earning_redirect", direction: "credit",
    amount, status: "successful", reference, balanceType: "earned_cash",
    description: `${description} — redirected to ${department.name}; not added to your personal withdrawable balance.`,
    completedAt: new Date(), metadata: { ...metadata, redirectedToDepartment: String(department._id), departmentName: department.name, departmentReference, personalBalanceCredited: false }
  }], { session });
  return { redirected: true, department, departmentWallet: wallet };
}

export async function creditEarnedCash(userId, amountInput, description = "Platform earnings", reference = null, metadata = {}) {
  const amount = naira(amountInput);
  if (!mongoose.isValidObjectId(userId) || !Number.isFinite(amount) || amount <= 0) {
    throw new Error("A valid user ID and positive earning amount are required.");
  }
  const session = await mongoose.startSession();
  try {
    let updatedWallet;
    let earningReference = reference || null;
    let newlyCredited = false;
    let redirectedDepartment = null;
    await session.withTransaction(async () => {
      const wallet = await getWallet(userId, session);
      const ref = earningReference || makeReference("EARN");
      earningReference = ref;
      const existing = await WalletTransaction.findOne({ reference: ref }).session(session);
      if (existing) { updatedWallet = wallet; return; }
      const redirected = await redirectAssignedStaffEarningInSession(userId, amount, description, ref, metadata, session);
      if (redirected?.redirected) { redirectedDepartment = redirected.department; updatedWallet = wallet; newlyCredited = true; return; }
      wallet.earnedCashBalance = naira(wallet.earnedCashBalance + amount);
      wallet.totalEarned = naira(wallet.totalEarned + amount);
      await wallet.save({ session });
      newlyCredited = true;
      await WalletTransaction.create([{
        user: userId,
        wallet: wallet._id,
        type: "earned_cash_credit",
        direction: "credit",
        amount,
        status: "successful",
        reference: ref,
        balanceType: "earned_cash",
        description,
        completedAt: new Date(),
        metadata
      }], { session });
      updatedWallet = wallet;
    });
    if (newlyCredited) {
      const redirected = Boolean(redirectedDepartment);
      await notifyWalletUser(userId, {
        title: redirected ? "Department earnings recorded" : "Earnings credited",
        message: redirected ? `${formatNaira(amount)} generated from your activity has been credited to ${redirectedDepartment.name}'s withdrawable wallet, not your personal balance.` : `${formatNaira(amount)} in earned cash has been added to your withdrawable balance.`,
        type: redirected ? "department_earning_redirected" : "earned_cash_credited", url: "/personal-wallet.html",
        data: { amount, reference: earningReference, description, direction: "credit", status: "successful", balanceType: "earned_cash", transactionType: redirected ? "department_earning_redirect" : "earned_cash_credit", redirectedToDepartment: redirected ? String(redirectedDepartment._id) : null }
      }, "Earned-cash credit");
      if (!redirected) {
        try { await sendUserTransactionEmail(userId, "earned_cash_credited", { amount, reference: earningReference, description, direction: "credit", status: "successful", balanceType: "earned_cash", date: new Date() }); }
        catch (emailError) { console.error("[Wallet][Email] Earned-cash email failed:", emailError); }
      }
    }
    return updatedWallet;
  } finally {
    await session.endSession();
  }
}

/**
 * Credit earned cash inside an existing MongoDB transaction. Used when an
 * earning must commit atomically with the activity that generated it.
 */
export async function creditEarnedCashInSession(userId, amountInput, reference, metadata = {}, session) {
  const amount = naira(amountInput);
  if (!mongoose.isValidObjectId(userId) || !Number.isFinite(amount) || amount <= 0 || !reference || !session) {
    throw new Error("A valid user, positive earning, reference and transaction session are required.");
  }

  const existing = await WalletTransaction.findOne({ reference }).session(session);
  if (existing) return await getWallet(userId, session);
  const redirected = await redirectAssignedStaffEarningInSession(userId, amount, "Platform creator earnings", reference, metadata, session);
  if (redirected?.redirected) return await getWallet(userId, session);

  const wallet = await getWallet(userId, session);
  wallet.earnedCashBalance = naira(wallet.earnedCashBalance + amount);
  wallet.totalEarned = naira(wallet.totalEarned + amount);
  await wallet.save({ session });
  await WalletTransaction.create([{
    user: userId,
    wallet: wallet._id,
    type: "earned_cash_credit",
    direction: "credit",
    amount,
    status: "successful",
    reference,
    balanceType: "earned_cash",
    description: "Chapter unlock publisher earnings (15 points)",
    completedAt: new Date(),
    metadata
  }], { session });
  return wallet;
}

/**
 * ADMIN WITHDRAWAL ACTIONS
 * Keep these routes out of the student API unless your admin dashboard needs
 * them. They require a trusted role claim from your existing auth middleware.
 * POST /api/wallet/admin/withdrawals/:id/process { status: "paid"|"rejected"|"failed", adminNote }
 */
router.post("/admin/withdrawals/:id/process", authMiddleware, async (req, res) => {
  try {
    const role = String(req.user?.role || "").toLowerCase();
    if (!["admin", "superadmin"].includes(role)) return res.status(403).json({ message: "Admin access required." });
    const { status, adminNote = "" } = req.body;
    if (!["paid", "rejected", "failed"].includes(status)) return res.status(400).json({ message: "Invalid withdrawal status." });

    const session = await mongoose.startSession();
    let updated;
    try {
      await session.withTransaction(async () => {
        const item = await WalletWithdrawal.findById(req.params.id).session(session);
        if (!item) {
          const error = new Error("Withdrawal request not found.");
          error.status = 404;
          throw error;
        }
        if (item.status !== "pending" && item.status !== "processing") {
          const error = new Error("This withdrawal has already been finalized.");
          error.status = 409;
          throw error;
        }
        item.status = status;
        item.adminNote = String(adminNote).slice(0, 500);
        item.processedAt = new Date();
        await item.save({ session });

        const tx = await WalletTransaction.findOne({ reference: item.reference }).session(session);
        if (tx) {
          tx.status = status === "paid" ? "successful" : "reversed";
          tx.completedAt = new Date();
          await tx.save({ session });
        }
        if (status === "paid") {
          await Wallet.updateOne({ _id: item.wallet }, { $inc: { totalWithdrawn: item.amount } }, { session });
        } else {
          // Return reserved earned cash if payout was rejected or failed.
          await Wallet.updateOne({ _id: item.wallet }, { $inc: { earnedCashBalance: item.amount } }, { session });
          await WalletTransaction.create([{
            user: item.user,
            wallet: item.wallet,
            type: "withdrawal_reversal",
            direction: "credit",
            amount: item.amount,
            status: "successful",
            reference: makeReference("WITHDRAW-REVERSAL"),
            balanceType: "earned_cash",
            description: "Earned cash returned after withdrawal was not paid",
            completedAt: new Date(),
            metadata: { withdrawalId: String(item._id), outcome: status }
          }], { session });
        }
        updated = item;
      });
    } finally {
      await session.endSession();
    }
    const withdrawalResult = status === "paid" ? "paid" : "returned";
    await notifyWalletUser(updated.user, {
      title: status === "paid" ? "Withdrawal paid" : "Withdrawal not paid — funds returned",
      message: status === "paid"
        ? `Your ${formatNaira(updated.amount)} withdrawal has been marked as paid.`
        : `Your ${formatNaira(updated.amount)} withdrawal was ${status}; the funds have been returned to your earned-cash balance.`,
      type: status === "paid" ? "withdrawal_paid" : "withdrawal_rejected", url: "/personal-wallet.html",
      data: { amount: updated.amount, reference: updated.reference, direction: status === "paid" ? "debit" : "credit", status: "successful", balanceType: "earned_cash", transactionType: status === "paid" ? "withdrawal" : "withdrawal_reversal", outcome: withdrawalResult }
    }, "Withdrawal finalization");
    try {
      await sendUserTransactionEmail(updated.user, status === "paid" ? "withdrawal_paid" : "withdrawal_rejected", { amount: updated.amount, reference: updated.reference, description: updated.adminNote || `Withdrawal ${status}`, direction: status === "paid" ? "debit" : "credit", status: "successful", balanceType: "earned_cash", date: updated.processedAt || new Date() });
    } catch (emailError) {
      console.error("[Wallet][Email] Withdrawal-finalization email failed:", emailError);
    }
    res.json({ success: true, message: `Withdrawal marked ${status}.`, withdrawal: updated });
  } catch (error) {
    res.status(error.status || 500).json({ message: error.message || "Unable to process withdrawal." });
  }
});

export default router;
