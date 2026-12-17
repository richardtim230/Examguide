/**
 * ExamCompass Admin Finance API
 * Mount AFTER your existing JSON/body parser and authentication infrastructure:
 *   import adminWalletRoutes from './routes/adminWallet.js';
 *   app.use('/api/admin/wallet', adminWalletRoutes);
 *
 * Reuses the Wallet / WalletTransaction / WalletWithdrawal collections created
 * by routes/wallet.js. Do not register a second wallet store.
 */
import express from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import User from '../models/User.js';
import Department from '../models/Department.js';
import { DepartmentWallet, DepartmentWalletTransaction, DepartmentWalletWithdrawal } from '../models/DepartmentWallet.js';
import authMiddleware from '../middleware/auth.js';

const router = express.Router();
const roundMoney = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const makeReference = prefix => `${prefix}-${Date.now()}-${crypto.randomBytes(7).toString('hex').toUpperCase()}`;
const validId = value => mongoose.isValidObjectId(value);

// These definitions intentionally mirror routes/wallet.js. mongoose.models
// reuses the already-registered models and collections at runtime.
const walletSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true, index: true },
  currency: { type: String, default: 'NGN' }, balance: { type: Number, default: 0, min: 0 },
  earnedCashBalance: { type: Number, default: 0, min: 0 }, legacyTaskPointsMigratedAt: Date,
  totalFunded: { type: Number, default: 0, min: 0 }, totalEarned: { type: Number, default: 0, min: 0 },
  totalSpentOnPoints: { type: Number, default: 0, min: 0 }, totalWithdrawn: { type: Number, default: 0, min: 0 },
  payoutAccount: mongoose.Schema.Types.Mixed, paystackCustomerCode: String,
  dedicatedAccount: mongoose.Schema.Types.Mixed, dedicatedAccountCreationLockUntil: Date,
  dvaReferences: [mongoose.Schema.Types.Mixed]
}, { timestamps: true, strict: false });
const transactionSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  wallet: { type: mongoose.Schema.Types.ObjectId, ref: 'Wallet', required: true, index: true },
  type: { type: String, required: true }, direction: { type: String, enum: ['credit', 'debit'], required: true },
  amount: { type: Number, required: true, min: 0 }, currency: { type: String, default: 'NGN' },
  status: { type: String, default: 'pending', index: true }, reference: { type: String, unique: true, sparse: true, index: true },
  description: { type: String, default: '' }, balanceType: { type: String, default: 'personal_wallet' },
  metadata: { type: mongoose.Schema.Types.Mixed, default: {} }, completedAt: Date
}, { timestamps: true, strict: false });
const withdrawalSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  wallet: { type: mongoose.Schema.Types.ObjectId, ref: 'Wallet', required: true },
  amount: { type: Number, required: true, min: 1 }, status: { type: String, default: 'pending', index: true },
  reference: { type: String, required: true, unique: true }, payoutAccount: mongoose.Schema.Types.Mixed,
  adminNote: String, processedAt: Date
}, { timestamps: true, strict: false });
const auditSchema = new mongoose.Schema({
  actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  targetUser: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  action: { type: String, required: true, index: true }, bucket: String, direction: String,
  amount: Number, currency: String, reason: { type: String, required: true }, reference: { type: String, index: true },
  before: mongoose.Schema.Types.Mixed, after: mongoose.Schema.Types.Mixed,
  ip: String, userAgent: String, metadata: mongoose.Schema.Types.Mixed
}, { timestamps: true, strict: true });

const Wallet = mongoose.models.Wallet || mongoose.model('Wallet', walletSchema);
const WalletTransaction = mongoose.models.WalletTransaction || mongoose.model('WalletTransaction', transactionSchema);
const WalletWithdrawal = mongoose.models.WalletWithdrawal || mongoose.model('WalletWithdrawal', withdrawalSchema);
const WalletAdminAudit = mongoose.models.WalletAdminAudit || mongoose.model('WalletAdminAudit', auditSchema);

function requireAdmin(req, res, next) {
  const role = String(req.user?.role || '').toLowerCase().replace(/[ -]+/g, '_');
  if (!['admin', 'superadmin', 'global_admin', 'super_admin'].includes(role)) return res.status(403).json({ success: false, message: 'Admin access required.' });
  next();
}
function requireGlobalAdmin(req, res, next) {
  // Department finance controls are available to every authenticated admin,
  // matching the access policy used by the rest of this finance control centre.
  const role = String(req.user?.role || '').toLowerCase().replace(/[ -]+/g, '_');
  if (!['admin', 'superadmin', 'global_admin', 'super_admin'].includes(role)) return res.status(403).json({ success: false, message: 'Admin access required.' });
  next();
}
router.use(authMiddleware, requireAdmin);

// Department administration audit is deliberately separate from personal-wallet audit.
const departmentAuditSchema = new mongoose.Schema({
  actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  department: { type: mongoose.Schema.Types.ObjectId, ref: 'Department', required: true, index: true },
  action: { type: String, required: true, index: true },
  reason: { type: String, required: true },
  before: mongoose.Schema.Types.Mixed,
  after: mongoose.Schema.Types.Mixed,
  reference: { type: String, index: true },
  ip: String,
  userAgent: String
}, { timestamps: true, strict: true });
const DepartmentAdminAudit = mongoose.models.DepartmentAdminAudit || mongoose.model('DepartmentAdminAudit', departmentAuditSchema);
const departmentReference = prefix => `${prefix}-${Date.now()}-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
async function getOrCreateDepartmentWallet(departmentId, session) {
  let wallet = await DepartmentWallet.findOne({ department: departmentId }).session(session);
  if (!wallet) [wallet] = await DepartmentWallet.create([{ department: departmentId }], { session });
  return wallet;
}
async function logDepartmentAction(req, departmentId, action, reason, before, after, reference, session) {
  const doc = new DepartmentAdminAudit({
    actor: actorId(req), department: departmentId, action, reason,
    before, after, reference, ip: req.ip,
    userAgent: String(req.get('user-agent') || '').slice(0, 300)
  });
  await doc.save(session ? { session } : undefined);
  return doc;
}

function pageParams(query) {
  return { page: Math.max(1, parseInt(query.page, 10) || 1), limit: Math.min(100, Math.max(1, parseInt(query.limit, 10) || 25)) };
}
function dateFilter(query) {
  const filter = {};
  if (query.from || query.to) {
    filter.createdAt = {};
    if (query.from && !Number.isNaN(Date.parse(query.from))) filter.createdAt.$gte = new Date(query.from);
    if (query.to && !Number.isNaN(Date.parse(query.to))) {
      const to = new Date(query.to); to.setHours(23, 59, 59, 999); filter.createdAt.$lte = to;
    }
    if (!Object.keys(filter.createdAt).length) delete filter.createdAt;
  }
  return filter;
}
function escapeRegex(value) { return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
async function ensureWallet(userId, session) {
  let q = Wallet.findOneAndUpdate({ user: userId }, { $setOnInsert: { user: userId } }, { new: true, upsert: true, setDefaultsOnInsert: true });
  if (session) q = q.session(session);
  return q;
}
function actorId(req) { return req.user?.id || req.user?._id || req.user?.userId; }
function auditBase(req) {
  return { actor: actorId(req), ip: req.ip, userAgent: String(req.get('user-agent') || '').slice(0, 300) };
}

// GET /overview — totals are explicitly separated by balance bucket.
router.get('/overview', async (req, res) => {
  try {
    const [wallets, users, txAgg, withdrawalAgg, pendingWithdrawals, recentTransactions, recentAudit] = await Promise.all([
      Wallet.aggregate([{ $group: { _id: null, personalWallet: { $sum: '$balance' }, earnedCash: { $sum: '$earnedCashBalance' }, totalFunded: { $sum: '$totalFunded' }, totalEarned: { $sum: '$totalEarned' }, totalWithdrawn: { $sum: '$totalWithdrawn' }, walletCount: { $sum: 1 } } }]),
      User.countDocuments({}),
      WalletTransaction.aggregate([{ $match: { status: 'successful' } }, { $group: { _id: '$type', count: { $sum: 1 }, volume: { $sum: '$amount' } } }]),
      WalletWithdrawal.aggregate([{ $group: { _id: '$status', count: { $sum: 1 }, amount: { $sum: '$amount' } } }]),
      WalletWithdrawal.find({ status: { $in: ['pending', 'processing'] } }).sort({ createdAt: -1 }).limit(8).populate('user', 'fullname username email').lean(),
      WalletTransaction.find({}).sort({ createdAt: -1 }).limit(8).populate('user', 'fullname username email').lean(),
      WalletAdminAudit.find({}).sort({ createdAt: -1 }).limit(5).populate('actor', 'fullname username email').populate('targetUser', 'fullname username email').lean()
    ]);
    const transactionSummary = Object.fromEntries(txAgg.map(x => [x._id, { count: x.count, volume: roundMoney(x.volume) }]));
    const withdrawalSummary = Object.fromEntries(withdrawalAgg.map(x => [x._id, { count: x.count, amount: roundMoney(x.amount) }]));
    res.json({ success: true, overview: { users, wallets: wallets[0] || { personalWallet: 0, earnedCash: 0, totalFunded: 0, totalEarned: 0, totalWithdrawn: 0, walletCount: 0 }, transactions: transactionSummary, withdrawals: withdrawalSummary, pendingWithdrawals, recentTransactions, recentAudit } });
  } catch (error) { console.error('[AdminFinance] overview:', error); res.status(500).json({ success: false, message: 'Unable to load finance overview.' }); }
});

// GET /users — directory with separate balance buckets and server-side search.
router.get('/users', async (req, res) => {
  try {
    const { page, limit } = pageParams(req.query);
    const filter = {};
    if (req.query.q) {
      const re = new RegExp(escapeRegex(req.query.q.trim().slice(0, 100)), 'i');
      filter.$or = [{ fullname: re }, { username: re }, { email: re }];
    }
    const [rows, total] = await Promise.all([
      User.find(filter).select('fullname username email role creditPoints points createdAt').sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      User.countDocuments(filter)
    ]);
    const ids = rows.map(x => x._id);
    const wallets = await Wallet.find({ user: { $in: ids } }).select('user balance earnedCashBalance totalFunded totalEarned totalSpentOnPoints totalWithdrawn currency payoutAccount dedicatedAccount').lean();
    const map = new Map(wallets.map(w => [String(w.user), w]));
    res.json({ success: true, users: rows.map(u => ({ ...u, wallet: map.get(String(u._id)) || null })), pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
  } catch (error) { console.error('[AdminFinance] users:', error); res.status(500).json({ success: false, message: 'Unable to load users.' }); }
});

// GET /users/:id — account, balances, transaction and withdrawal history.
router.get('/users/:id', async (req, res) => {
  try {
    if (!validId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid user ID.' });
    const user = await User.findById(req.params.id).select('fullname username email role creditPoints points createdAt phone').lean();
    if (!user) return res.status(404).json({ success: false, message: 'User not found.' });
    const wallet = await Wallet.findOne({ user: user._id }).lean();
    const [transactions, withdrawals, audit] = await Promise.all([
      WalletTransaction.find({ user: user._id }).sort({ createdAt: -1 }).limit(50).lean(),
      WalletWithdrawal.find({ user: user._id }).sort({ createdAt: -1 }).limit(30).lean(),
      WalletAdminAudit.find({ targetUser: user._id }).sort({ createdAt: -1 }).limit(30).populate('actor', 'fullname username email').lean()
    ]);
    res.json({ success: true, user, wallet, transactions, withdrawals, audit });
  } catch (error) { console.error('[AdminFinance] user detail:', error); res.status(500).json({ success: false, message: 'Unable to load user finance details.' }); }
});

// GET /transactions — filterable global ledger.
router.get('/transactions', async (req, res) => {
  try {
    const { page, limit } = pageParams(req.query); const filter = { ...dateFilter(req.query) };
    if (req.query.type) filter.type = req.query.type;
    if (req.query.status) filter.status = req.query.status;
    if (req.query.balanceType) filter.balanceType = req.query.balanceType;
    if (req.query.userId && validId(req.query.userId)) filter.user = req.query.userId;
    if (req.query.q) { const re = new RegExp(escapeRegex(req.query.q.trim().slice(0, 100)), 'i'); filter.$or = [{ reference: re }, { description: re }]; }
    const [transactions, total] = await Promise.all([
      WalletTransaction.find(filter).populate('user', 'fullname username email').sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      WalletTransaction.countDocuments(filter)
    ]);
    res.json({ success: true, transactions, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
  } catch (error) { console.error('[AdminFinance] transactions:', error); res.status(500).json({ success: false, message: 'Unable to load transactions.' }); }
});

// GET /withdrawals — filterable queue. Payout is never initiated automatically.
router.get('/withdrawals', async (req, res) => {
  try {
    const { page, limit } = pageParams(req.query); const filter = { ...dateFilter(req.query) };
    if (req.query.status) filter.status = req.query.status;
    if (req.query.userId && validId(req.query.userId)) filter.user = req.query.userId;
    const [withdrawals, total] = await Promise.all([
      WalletWithdrawal.find(filter).populate('user', 'fullname username email').sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      WalletWithdrawal.countDocuments(filter)
    ]);
    res.json({ success: true, withdrawals, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
  } catch (error) { console.error('[AdminFinance] withdrawals:', error); res.status(500).json({ success: false, message: 'Unable to load withdrawals.' }); }
});

// POST /adjust — auditable manual adjustment. amount is positive; direction controls sign.
// bucket: personal_wallet | earned_cash | credit_points
router.post('/adjust', async (req, res) => {
  const { userId, bucket, direction, amount: rawAmount, reason, idempotencyKey } = req.body || {};
  if (!validId(userId)) return res.status(400).json({ success: false, message: 'A valid userId is required.' });
  if (!['personal_wallet', 'earned_cash', 'credit_points'].includes(bucket)) return res.status(400).json({ success: false, message: 'Invalid balance bucket.' });
  if (!['credit', 'debit'].includes(direction)) return res.status(400).json({ success: false, message: 'Direction must be credit or debit.' });
  const amount = bucket === 'credit_points' ? Math.floor(Number(rawAmount)) : roundMoney(rawAmount);
  const max = bucket === 'credit_points' ? 100000000 : 100000000;
  if (!Number.isFinite(amount) || amount <= 0 || amount > max || (bucket === 'credit_points' && !Number.isInteger(amount))) return res.status(400).json({ success: false, message: 'Enter a valid positive amount.' });
  const cleanReason = String(reason || '').trim().slice(0, 500);
  if (cleanReason.length < 5) return res.status(400).json({ success: false, message: 'A clear reason of at least 5 characters is required.' });
  const key = String(idempotencyKey || '').trim().slice(0, 100);
  if (!key) return res.status(400).json({ success: false, message: 'An idempotency key is required. Refresh the form before retrying.' });
  const reference = `ADMIN-ADJ-${crypto.createHash('sha256').update(`${actorId(req)}:${key}`).digest('hex').slice(0, 32).toUpperCase()}`;
  const session = await mongoose.startSession();
  try {
    let payload;
    await session.withTransaction(async () => {
      const duplicate = await WalletTransaction.findOne({ reference }).session(session);
      if (duplicate) { payload = { duplicate: true, transaction: duplicate }; return; }
      const user = await User.findById(userId).session(session);
      if (!user) { const e = new Error('User not found.'); e.status = 404; throw e; }
      const wallet = await ensureWallet(userId, session);
      const field = bucket === 'personal_wallet' ? 'balance' : bucket === 'earned_cash' ? 'earnedCashBalance' : 'creditPoints';
      const owner = bucket === 'credit_points' ? user : wallet;
      const before = Number(owner[field] || 0);
      const after = direction === 'credit' ? before + amount : before - amount;
      if (after < 0) { const e = new Error(`Insufficient ${bucket.replace('_', ' ')} balance.`); e.status = 400; throw e; }
      owner[field] = bucket === 'credit_points' ? after : roundMoney(after);
      await owner.save({ session });
      const currency = bucket === 'credit_points' ? 'PTS' : 'NGN';
      const [tx] = await WalletTransaction.create([{
        user: userId, wallet: wallet._id, type: 'adjustment', direction, amount, currency,
        status: 'successful', reference, balanceType: bucket, description: `Admin ${direction}: ${cleanReason}`,
        completedAt: new Date(), metadata: { source: 'admin_finance', reason: cleanReason, adminId: String(actorId(req)), before, after, idempotencyKey: key }
      }], { session });
      await WalletAdminAudit.create([{
        ...auditBase(req), targetUser: userId, action: 'balance_adjustment', bucket, direction, amount, currency,
        reason: cleanReason, reference, before: { [field]: before }, after: { [field]: after }, metadata: { transactionId: String(tx._id), idempotencyKey: key }
      }], { session });
      payload = { duplicate: false, transaction: tx, bucket, before, after, currency };
    });
    res.status(payload?.duplicate ? 200 : 201).json({ success: true, ...payload, message: payload?.duplicate ? 'This adjustment was already processed.' : 'Balance adjustment recorded successfully.' });
  } catch (error) {
    console.error('[AdminFinance] adjustment:', error);
    res.status(error.status || 500).json({ success: false, message: error.message || 'Unable to process adjustment.' });
  } finally { await session.endSession(); }
});

// POST /withdrawals/:id/process — same state machine as the legacy wallet admin
// endpoint, with an immutable audit event. This is a manual confirmation only;
// it does not send funds to a bank or call Paystack.
router.post('/withdrawals/:id/process', async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid withdrawal ID.' });
  const { status, adminNote = '' } = req.body || {};
  if (!['paid', 'rejected', 'failed'].includes(status)) return res.status(400).json({ success: false, message: 'Status must be paid, rejected or failed.' });
  const note = String(adminNote).trim().slice(0, 500);
  if (status !== 'paid' && note.length < 5) return res.status(400).json({ success: false, message: 'Provide a reason when rejecting or marking a withdrawal failed.' });
  const session = await mongoose.startSession();
  try {
    let updated;
    await session.withTransaction(async () => {
      const item = await WalletWithdrawal.findById(req.params.id).session(session);
      if (!item) { const e = new Error('Withdrawal request not found.'); e.status = 404; throw e; }
      if (!['pending', 'processing'].includes(item.status)) { const e = new Error('This withdrawal has already been finalized.'); e.status = 409; throw e; }
      const wallet = await Wallet.findById(item.wallet).session(session);
      if (!wallet) throw new Error('Wallet record not found.');
      const previousStatus = item.status;
      item.status = status; item.adminNote = note; item.processedAt = new Date(); await item.save({ session });
      const tx = await WalletTransaction.findOne({ reference: item.reference, type: 'withdrawal' }).session(session);
      if (tx) { tx.status = status === 'paid' ? 'successful' : 'reversed'; tx.completedAt = new Date(); tx.metadata = { ...(tx.metadata || {}), processedBy: String(actorId(req)), adminNote: note }; await tx.save({ session }); }
      const before = { earnedCashBalance: Number(wallet.earnedCashBalance || 0), totalWithdrawn: Number(wallet.totalWithdrawn || 0) };
      if (status === 'paid') wallet.totalWithdrawn = roundMoney(wallet.totalWithdrawn + item.amount);
      else {
        wallet.earnedCashBalance = roundMoney(wallet.earnedCashBalance + item.amount);
        await WalletTransaction.create([{
          user: item.user, wallet: item.wallet, type: 'withdrawal_reversal', direction: 'credit', amount: item.amount,
          currency: 'NGN', status: 'successful', reference: makeReference('WITHDRAW-REVERSAL'), balanceType: 'earned_cash',
          description: 'Earned cash returned after withdrawal was not paid', completedAt: new Date(),
          metadata: { withdrawalId: String(item._id), outcome: status, processedBy: String(actorId(req)) }
        }], { session });
      }
      await wallet.save({ session });
      await WalletAdminAudit.create([{
        ...auditBase(req), targetUser: item.user, action: 'withdrawal_processed', bucket: 'earned_cash', direction: status === 'paid' ? 'debit' : 'credit',
        amount: item.amount, currency: 'NGN', reason: note || 'Payout manually confirmed by administrator.', reference: item.reference,
        before, after: { earnedCashBalance: Number(wallet.earnedCashBalance || 0), totalWithdrawn: Number(wallet.totalWithdrawn || 0) },
        metadata: { withdrawalId: String(item._id), previousStatus, finalStatus: status }
      }], { session });
      updated = item;
    });
    res.json({ success: true, message: `Withdrawal marked ${status}. Remember this action records the payout decision; it does not transfer money.`, withdrawal: updated });
  } catch (error) {
    console.error('[AdminFinance] withdrawal process:', error);
    res.status(error.status || 500).json({ success: false, message: error.message || 'Unable to process withdrawal.' });
  } finally { await session.endSession(); }
});

// GET /audit-logs — immutable admin-action history.
router.get('/audit-logs', async (req, res) => {
  try {
    const { page, limit } = pageParams(req.query); const filter = { ...dateFilter(req.query) };
    if (req.query.action) filter.action = req.query.action;
    if (req.query.targetUser && validId(req.query.targetUser)) filter.targetUser = req.query.targetUser;
    const [logs, total] = await Promise.all([
      WalletAdminAudit.find(filter).populate('actor', 'fullname username email').populate('targetUser', 'fullname username email').sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      WalletAdminAudit.countDocuments(filter)
    ]);
    res.json({ success: true, logs, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
  } catch (error) { console.error('[AdminFinance] audit:', error); res.status(500).json({ success: false, message: 'Unable to load audit logs.' }); }
});


// POST /transactions/:id/paystack/verify — verify and safely settle a pending wallet funding.
router.post('/transactions/:id/paystack/verify', async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid transaction ID.' });
  const secret = process.env.PAYSTACK_SECRET_KEY;
  if (!secret) return res.status(500).json({ success: false, message: 'Paystack is not configured.' });
  try {
    const tx = await WalletTransaction.findById(req.params.id);
    if (!tx || tx.type !== 'funding' || tx.direction !== 'credit') {
      return res.status(404).json({ success: false, message: 'Wallet funding transaction not found.' });
    }
    if (tx.status === 'successful') {
      return res.json({ success: true, verified: true, alreadyProcessed: true, transaction: tx });
    }
    if (tx.status !== 'pending') {
      return res.status(409).json({ success: false, verified: false, message: 'This funding transaction is not pending.' });
    }

    const response = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(tx.reference)}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' }
    });
    const payload = await response.json();
    if (!response.ok || !payload.status || !payload.data) {
      return res.status(502).json({ success: false, verified: false, message: payload.message || 'Unable to verify payment with Paystack.' });
    }
    const payment = payload.data;
    if (payment.reference !== tx.reference || payment.status !== 'success') {
      return res.status(409).json({ success: true, verified: false, payment: { status: payment.status, reference: payment.reference } });
    }
    if (payment.currency && payment.currency !== 'NGN') {
      return res.status(409).json({ success: true, verified: false, message: 'Only NGN payments are accepted.' });
    }

    const requestedAmount = roundMoney(tx.amount);
    const actualAmountCharged = roundMoney(Number(payment.amount) / 100);
    if (!Number.isFinite(actualAmountCharged) || actualAmountCharged < requestedAmount) {
      return res.status(409).json({ success: true, verified: false, message: 'Verified payment amount is less than the requested wallet funding amount.' });
    }
    const gatewayFee = roundMoney(actualAmountCharged - requestedAmount);
    const maxFeePercent = Math.max(0, Number(process.env.WALLET_MAX_GATEWAY_FEE_PERCENT || 5));
    const maxAllowedFee = roundMoney(requestedAmount * maxFeePercent / 100 + 1);
    if (gatewayFee > maxAllowedFee) {
      return res.status(409).json({
        success: true, verified: false,
        message: 'Verified payment exceeds the permitted gateway-fee allowance. Manual review is required.',
        checks: { amountMatches: false, currencyMatches: true, referenceMatches: true },
        payment: { status: payment.status, reference: payment.reference, amount: payment.amount, currency: payment.currency },
        transaction: { _id: tx._id, amount: requestedAmount, reference: tx.reference }
      });
    }

    const session = await mongoose.startSession();
    let settled;
    try {
      await session.withTransaction(async () => {
        const currentTx = await WalletTransaction.findOne({ _id: tx._id, status: 'pending' }).session(session);
        if (!currentTx) {
          const latest = await WalletTransaction.findById(tx._id).session(session);
          settled = { alreadyProcessed: true, transaction: latest };
          return;
        }
        const wallet = await Wallet.findById(currentTx.wallet).session(session);
        if (!wallet) { const e = new Error('Wallet record not found.'); e.status = 404; throw e; }

        wallet.balance = roundMoney(Number(wallet.balance || 0) + requestedAmount);
        wallet.totalFunded = roundMoney(Number(wallet.totalFunded || 0) + requestedAmount);
        await wallet.save({ session });

        currentTx.status = 'successful';
        currentTx.completedAt = new Date();
        currentTx.metadata = {
          ...(currentTx.metadata || {}),
          paystackTransactionId: payment.id,
          channel: payment.channel,
          paidAt: payment.paid_at,
          requestedAmount,
          actualAmountCharged,
          gatewayFee,
          walletCredit: requestedAmount,
          verifiedByAdmin: String(actorId(req))
        };
        await currentTx.save({ session });
        settled = { alreadyProcessed: false, transaction: currentTx, balance: wallet.balance };
      });
    } finally {
      await session.endSession();
    }
    return res.json({
      success: true, verified: true, ...settled,
      payment: { status: payment.status, reference: payment.reference, amount: payment.amount, currency: payment.currency, channel: payment.channel, paidAt: payment.paid_at },
      accounting: { requestedAmount, actualAmountCharged, gatewayFee, walletCredit: requestedAmount }
    });
  } catch (error) {
    console.error('[AdminFinance] Paystack verification:', error);
    return res.status(error.status || 500).json({ success: false, verified: false, message: error.message || 'Unable to verify wallet funding.' });
  }
});


// Department finance directory and global-admin controls.
router.get('/departments', requireGlobalAdmin, async (req, res) => {
  try {
    const { page, limit } = pageParams(req.query);
    const q = String(req.query.q || '').trim();
    const filter = q ? { $or: [
      { name: { $regex: escapeRegex(q), $options: 'i' } },
      { slug: { $regex: escapeRegex(q), $options: 'i' } }
    ] } : {};
    const [departments, total] = await Promise.all([
      Department.find(filter).populate('institution', 'name abbreviation').populate('faculty', 'name')
        .sort({ name: 1 }).skip((page - 1) * limit).limit(limit).lean(),
      Department.countDocuments(filter)
    ]);
    const ids = departments.map(d => d._id);
    const wallets = await DepartmentWallet.find({ department: { $in: ids } }).lean();
    const walletMap = new Map(wallets.map(w => [String(w.department), w]));
    res.json({
      success: true,
      departments: departments.map(d => {
        const w = walletMap.get(String(d._id)) || {};
        return {
          _id: d._id, name: d.name, slug: d.slug,
          institution: d.institution, faculty: d.faculty,
          published: d.published !== false,
          accountStatus: d.accountStatus || 'active',
          activationFeePaid: Boolean(d.activationFeePaid || d.activationFeePaidAt),
          activationFeeWaived: Boolean(d.activationFeeWaived),
          activationFeePaymentStatus: d.activationFeeWaived ? 'waived' : (d.activationFeePaymentStatus || 'unpaid'),
          activationFeeAmountNaira: Number(d.activationFeeAmountNaira || 10000),
          activationFeePaidAt: d.activationFeePaidAt,
          balancePoints: Number(w.balancePoints || 0),
          withdrawableBalanceNaira: Number(w.withdrawableBalanceNaira || 0),
          totalFundedNaira: Number(w.totalFundedNaira || 0),
          totalEarningsNaira: Number(w.totalEarningsNaira || 0),
          totalWithdrawnNaira: Number(w.totalWithdrawnNaira || 0)
        };
      }),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) }
    });
  } catch (error) {
    console.error('[AdminFinance] departments:', error);
    res.status(500).json({ success: false, message: 'Unable to load department finance directory.' });
  }
});

router.get('/departments/:id', requireGlobalAdmin, async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid department ID.' });
  try {
    const department = await Department.findById(req.params.id)
      .populate('institution', 'name abbreviation').populate('faculty', 'name').lean();
    if (!department) return res.status(404).json({ success: false, message: 'Department not found.' });
    const [wallet, recentTransactions, recentWithdrawals, audit] = await Promise.all([
      DepartmentWallet.findOne({ department: department._id }).lean(),
      DepartmentWalletTransaction.find({ department: department._id }).sort({ createdAt: -1 }).limit(12).lean(),
      DepartmentWalletWithdrawal.find({ department: department._id }).sort({ createdAt: -1 }).limit(8).lean(),
      DepartmentAdminAudit.find({ department: department._id }).populate('actor', 'fullname username email').sort({ createdAt: -1 }).limit(12).lean()
    ]);
    res.json({ success: true, department: {
      ...department,
      accountStatus: department.accountStatus || 'active',
      activationFeeWaived: Boolean(department.activationFeeWaived),
      wallet: wallet || { balancePoints: 0, withdrawableBalanceNaira: 0, totalFundedNaira: 0, totalEarningsNaira: 0, totalWithdrawnNaira: 0 },
      recentTransactions, recentWithdrawals, audit
    } });
  } catch (error) {
    console.error('[AdminFinance] department detail:', error);
    res.status(500).json({ success: false, message: 'Unable to load department finance profile.' });
  }
});

router.get('/departments/:id/activities', requireGlobalAdmin, async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid department ID.' });
  try {
    const department = await Department.findById(req.params.id).select('_id');
    if (!department) return res.status(404).json({ success: false, message: 'Department not found.' });
    const { page, limit } = pageParams(req.query);
    const [transactions, withdrawals, totalTx, totalWd] = await Promise.all([
      DepartmentWalletTransaction.find({ department: department._id }).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      DepartmentWalletWithdrawal.find({ department: department._id }).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      DepartmentWalletTransaction.countDocuments({ department: department._id }),
      DepartmentWalletWithdrawal.countDocuments({ department: department._id })
    ]);
    res.json({ success: true, transactions, withdrawals, pagination: { page, limit, total: totalTx + totalWd, pages: Math.ceil((totalTx + totalWd) / limit) } });
  } catch (error) {
    console.error('[AdminFinance] department activities:', error);
    res.status(500).json({ success: false, message: 'Unable to load department activities.' });
  }
});

router.patch('/departments/:id/account-status', requireGlobalAdmin, async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid department ID.' });
  const status = String(req.body.status || '').toLowerCase();
  const reason = String(req.body.reason || '').trim();
  if (!['active', 'suspended'].includes(status)) return res.status(400).json({ success: false, message: 'Choose active or suspended.' });
  if (reason.length < 5) return res.status(400).json({ success: false, message: 'A reason of at least 5 characters is required.' });
  const session = await mongoose.startSession();
  try {
    let after;
    await session.withTransaction(async () => {
      const department = await Department.findById(req.params.id).session(session);
      if (!department) { const e = new Error('Department not found.'); e.status = 404; throw e; }
      const before = { accountStatus: department.accountStatus || 'active', accountStatusReason: department.accountStatusReason || '' };
      department.accountStatus = status;
      department.accountStatusReason = reason;
      department.accountStatusChangedAt = new Date();
      department.accountStatusChangedBy = actorId(req);
      await department.save({ session });
      after = { accountStatus: department.accountStatus, accountStatusReason: department.accountStatusReason };
      const wallet = await getOrCreateDepartmentWallet(department._id, session);
      const reference = departmentReference('DPT-ACCOUNT');
      await DepartmentWalletTransaction.create([{
        department: department._id, wallet: wallet._id, type: 'admin_event', direction: 'credit',
        amountNaira: 0, points: 0, reference, status: 'successful', initiatedBy: actorId(req),
        completedAt: new Date(),
        description: status === 'active' ? 'Department account activated by administrator' : 'Department account suspended by administrator',
        metadata: { source: 'admin_department_finance', event: status === 'active' ? 'account_activated' : 'account_suspended', reason, before, after, balanceImpact: false }
      }], { session });
      await logDepartmentAction(req, department._id, status === 'active' ? 'department_activated' : 'department_deactivated', reason, before, after, reference, session);
    });
    res.json({ success: true, message: `Department account ${status === 'active' ? 'activated' : 'deactivated'}.`, accountStatus: status });
  } catch (error) {
    console.error('[AdminFinance] department status:', error);
    res.status(error.status || 500).json({ success: false, message: error.message || 'Unable to update department account status.' });
  } finally { await session.endSession(); }
});

router.post('/departments/:id/activation-fee', requireGlobalAdmin, async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid department ID.' });
  const action = String(req.body.action || '').toLowerCase();
  const reason = String(req.body.reason || '').trim();
  if (!['mark_paid', 'waive', 'reinstate'].includes(action)) return res.status(400).json({ success: false, message: 'Invalid activation-fee action.' });
  if (reason.length < 5) return res.status(400).json({ success: false, message: 'A reason of at least 5 characters is required.' });
  const session = await mongoose.startSession();
  try {
    let after;
    await session.withTransaction(async () => {
      const department = await Department.findById(req.params.id).session(session);
      if (!department) { const e = new Error('Department not found.'); e.status = 404; throw e; }
      const before = {
        activationFeePaid: Boolean(department.activationFeePaid || department.activationFeePaidAt),
        activationFeePaymentStatus: department.activationFeePaymentStatus || 'unpaid',
        activationFeeWaived: Boolean(department.activationFeeWaived),
        activationFeeAmountNaira: Number(department.activationFeeAmountNaira || 10000),
        activationFeePaymentReference: department.activationFeePaymentReference || '',
        activationFeePaidAt: department.activationFeePaidAt || null,
        activationFeeWaiverReason: department.activationFeeWaiverReason || ''
      };
      if (action === 'mark_paid') {
        department.activationFeePaid = true;
        department.activationFeePaymentStatus = 'paid';
        department.activationFeePaidAt = new Date();
        department.activationFeePaidBy = actorId(req);
        department.activationFeeAuthorizationUrl = '';
        department.activationFeeWaived = false;
        department.activationFeeWaiverReason = '';
        department.activationFeeWaivedAt = null;
        department.activationFeeWaivedBy = null;
        department.activationFeePaymentReference = `ADMIN-MANUAL-${departmentReference('FEE')}`;
      } else if (action === 'waive') {
        department.activationFeeWaived = true;
        department.activationFeePaymentStatus = 'waived';
        department.activationFeeWaiverReason = reason;
        department.activationFeeWaivedAt = new Date();
        department.activationFeeWaivedBy = actorId(req);
      } else {
        department.activationFeeWaived = false;
        department.activationFeeWaiverReason = '';
        department.activationFeeWaivedAt = null;
        department.activationFeeWaivedBy = null;
        department.activationFeePaid = false;
        department.activationFeePaymentStatus = 'unpaid';
        department.activationFeePaidAt = null;
        department.activationFeePaidBy = null;
        department.activationFeePaymentReference = '';
        department.activationFeeAuthorizationUrl = '';
      }
      await department.save({ session });
      after = {
        activationFeePaid: Boolean(department.activationFeePaid || department.activationFeePaidAt),
        activationFeePaymentStatus: department.activationFeeWaived ? 'waived' : department.activationFeePaymentStatus,
        activationFeeWaived: Boolean(department.activationFeeWaived),
        activationFeeAmountNaira: Number(department.activationFeeAmountNaira || 10000),
        activationFeePaymentReference: department.activationFeePaymentReference || '',
        activationFeePaidAt: department.activationFeePaidAt || null,
        activationFeeWaiverReason: department.activationFeeWaiverReason || ''
      };
      const wallet = await getOrCreateDepartmentWallet(department._id, session);
      const reference = departmentReference(`DPT-FEE-${action.toUpperCase()}`);
      const feeEventLabel = action === 'mark_paid' ? 'Activation fee manually recorded as paid' : action === 'waive' ? 'Department activation fee waived' : 'Department activation fee reinstated';
      await DepartmentWalletTransaction.create([{
        department: department._id, wallet: wallet._id, type: 'admin_event', direction: 'credit',
        amountNaira: 0, points: 0, reference, status: 'successful', initiatedBy: actorId(req),
        completedAt: new Date(), description: feeEventLabel,
        metadata: {
          source: 'admin_department_finance', event: `activation_fee_${action}`,
          feeAmountNaira: Number(department.activationFeeAmountNaira || 10000),
          reason, before, after, balanceImpact: false,
          paymentReference: action === 'mark_paid' ? department.activationFeePaymentReference : undefined
        }
      }], { session });
      await logDepartmentAction(req, department._id, `activation_fee_${action}`, reason, before, after, reference, session);
    });
    res.json({ success: true, message: action === 'mark_paid' ? 'Fee recorded as manually verified and paid.' : action === 'waive' ? 'Department activation fee waived.' : 'Activation fee reinstated.', activationFee: after });
  } catch (error) {
    console.error('[AdminFinance] department activation fee:', error);
    res.status(error.status || 500).json({ success: false, message: error.message || 'Unable to update department activation fee.' });
  } finally { await session.endSession(); }
});

router.post('/departments/:id/points-adjustment', requireGlobalAdmin, async (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid department ID.' });
  const direction = String(req.body.direction || '').toLowerCase();
  const points = Number(req.body.points);
  const reason = String(req.body.reason || '').trim();
  if (!['credit', 'debit'].includes(direction) || !Number.isSafeInteger(points) || points <= 0) return res.status(400).json({ success: false, message: 'Enter a valid whole-number points amount and direction.' });
  if (reason.length < 5) return res.status(400).json({ success: false, message: 'A reason of at least 5 characters is required.' });
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      const department = await Department.findById(req.params.id).session(session);
      if (!department) { const e = new Error('Department not found.'); e.status = 404; throw e; }
      let wallet = await DepartmentWallet.findOne({ department: department._id }).session(session);
      if (!wallet) {
        [wallet] = await DepartmentWallet.create([{ department: department._id }], { session });
      }
      const before = Number(wallet.balancePoints || 0);
      if (direction === 'debit' && before < points) { const e = new Error('Insufficient department credit points.'); e.status = 409; throw e; }
      const after = direction === 'credit' ? before + points : before - points;
      wallet.balancePoints = after;
      await wallet.save({ session });
      const reference = departmentReference('DPT-PTS');
      const tx = new DepartmentWalletTransaction({
        department: department._id, wallet: wallet._id, type: 'adjustment',
        direction, amountNaira: 0, points, reference, status: 'successful',
        initiatedBy: actorId(req), description: `Global admin ${direction} of ${points} department credit points`,
        metadata: { source: 'global_admin_finance', reason, before, after }
      });
      await tx.save({ session });
      await logDepartmentAction(req, department._id, `department_points_${direction}`, reason, { balancePoints: before }, { balancePoints: after }, reference, session);
      result = { balancePoints: after, reference };
    });
    res.json({ success: true, message: `Department points ${direction}ed successfully.`, ...result });
  } catch (error) {
    console.error('[AdminFinance] department points adjustment:', error);
    res.status(error.status || 500).json({ success: false, message: error.message || 'Unable to adjust department credit points.' });
  } finally {
    await session.endSession();
  }
});

router.get('/department-audit-logs', requireGlobalAdmin, async (req, res) => {
  try {
    const { page, limit } = pageParams(req.query);
    const filter = {};
    if (req.query.departmentId && validId(req.query.departmentId)) filter.department = req.query.departmentId;
    if (req.query.action) filter.action = req.query.action;
    const [logs, total] = await Promise.all([
      DepartmentAdminAudit.find(filter).populate('actor', 'fullname username email').populate('department', 'name slug')
        .sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      DepartmentAdminAudit.countDocuments(filter)
    ]);
    res.json({ success: true, logs, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
  } catch (error) {
    console.error('[AdminFinance] department audit:', error);
    res.status(500).json({ success: false, message: 'Unable to load department audit logs.' });
  }
});

export default router;
