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
  const role = String(req.user?.role || '').toLowerCase();
  if (!['admin', 'superadmin'].includes(role)) return res.status(403).json({ success: false, message: 'Admin access required.' });
  next();
}
router.use(authMiddleware, requireAdmin);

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



// Paystack verification is read-only. A verified payment is not credited until
// an administrator explicitly chooses the destination in the confirmation modal.
async function verifyPaystackReference(reference) {
  const secret = process.env.PAYSTACK_SECRET_KEY;
  if (!secret) { const e = new Error('Paystack is not configured. Set PAYSTACK_SECRET_KEY.'); e.status = 503; throw e; }
  const response = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' }
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.status || !payload.data) {
    const e = new Error(payload.message || 'Unable to verify this reference with Paystack.'); e.status = response.status || 502; throw e;
  }
  return payload.data;
}

router.post('/transactions/:id/paystack/verify', async (req, res) => {
  try {
    if (!validId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid transaction ID.' });
    const tx = await WalletTransaction.findById(req.params.id).populate('user', 'fullname username email').lean();
    if (!tx) return res.status(404).json({ success: false, message: 'Transaction not found.' });
    if (tx.type !== 'funding' || tx.balanceType !== 'personal_wallet' || tx.status !== 'pending') {
      return res.status(409).json({ success: false, message: 'Only pending personal-wallet funding transactions can be verified.' });
    }
    if (!tx.reference) return res.status(400).json({ success: false, message: 'This transaction has no Paystack reference.' });
    const payment = await verifyPaystackReference(tx.reference);
    const paidAmount = roundMoney(Number(payment.amount) / 100);
    const amountMatches = Number.isFinite(paidAmount) && paidAmount === roundMoney(tx.amount);
    const currencyMatches = String(payment.currency || '').toUpperCase() === 'NGN';
    const referenceMatches = String(payment.reference) === String(tx.reference);
    const verified = String(payment.status || '').toLowerCase() === 'success' && amountMatches && currencyMatches && referenceMatches;
    res.json({ success: true, verified, payment: {
      status: payment.status, reference: payment.reference, amount: paidAmount,
      currency: payment.currency, channel: payment.channel, paidAt: payment.paid_at,
      gatewayResponse: payment.gateway_response, transactionId: payment.id,
      customerEmail: payment.customer?.email || null
    }, checks: { amountMatches, currencyMatches, referenceMatches },
    transaction: { _id: tx._id, reference: tx.reference, amount: tx.amount, user: tx.user } });
  } catch (error) {
    console.error('[AdminFinance] Paystack verification:', error);
    res.status(error.status || 500).json({ success: false, message: error.message || 'Paystack verification failed.' });
  }
});

router.post('/transactions/:id/paystack/disposition', async (req, res) => {
  const { decision, reason } = req.body || {};
  const cleanReason = String(reason || '').trim().slice(0, 500);
  if (!['credit_user', 'retain_platform'].includes(decision)) return res.status(400).json({ success: false, message: 'Choose whether to credit the user or retain the payment for ExamCompass.' });
  if (cleanReason.length < 5) return res.status(400).json({ success: false, message: 'Enter a reason of at least 5 characters.' });
  if (!validId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid transaction ID.' });
  try {
    const snapshot = await WalletTransaction.findById(req.params.id);
    if (!snapshot) return res.status(404).json({ success: false, message: 'Transaction not found.' });
    if (snapshot.type !== 'funding' || snapshot.balanceType !== 'personal_wallet' || snapshot.status !== 'pending') {
      return res.status(409).json({ success: false, message: 'This transaction is no longer eligible for manual Paystack reconciliation.' });
    }
    // Re-query Paystack at commit time; never trust the earlier browser response.
    const payment = await verifyPaystackReference(snapshot.reference);
    const paidAmount = roundMoney(Number(payment.amount) / 100);
    if (String(payment.status || '').toLowerCase() !== 'success' || paidAmount !== roundMoney(snapshot.amount) || String(payment.currency || '').toUpperCase() !== 'NGN' || String(payment.reference) !== String(snapshot.reference)) {
      return res.status(409).json({ success: false, message: 'Paystack does not currently confirm a successful NGN payment matching this reference and amount. No account balance was changed.', paymentStatus: payment.status, verifiedAmount: paidAmount, verifiedCurrency: payment.currency });
    }
    const session = await mongoose.startSession();
    let result;
    try {
      await session.withTransaction(async () => {
        const tx = await WalletTransaction.findOne({ _id: snapshot._id, status: 'pending', type: 'funding' }).session(session);
        if (!tx) { const e = new Error('This payment was already reconciled by another action. Refresh the ledger.'); e.status = 409; throw e; }
        const wallet = await Wallet.findById(tx.wallet).session(session);
        if (!wallet) { const e = new Error('Wallet record not found.'); e.status = 404; throw e; }
        const before = { personalWalletBalance: Number(wallet.balance || 0), totalFunded: Number(wallet.totalFunded || 0) };
        if (decision === 'credit_user') {
          wallet.balance = roundMoney(wallet.balance + paidAmount);
          wallet.totalFunded = roundMoney(wallet.totalFunded + paidAmount);
          await wallet.save({ session });
        }
        tx.status = 'successful';
        tx.completedAt = new Date();
        tx.metadata = { ...(tx.metadata || {}), source: 'paystack_admin_reconciliation', paystackTransactionId: payment.id, channel: payment.channel, paidAt: payment.paid_at, paystackStatus: payment.status, reconciliation: decision, reconciledBy: String(actorId(req)), reconciliationReason: cleanReason, creditedToUser: decision === 'credit_user' };
        await tx.save({ session });
        const after = { personalWalletBalance: Number(wallet.balance || 0), totalFunded: Number(wallet.totalFunded || 0) };
        await WalletAdminAudit.create([{
          ...auditBase(req), targetUser: tx.user, action: 'paystack_payment_reconciled', bucket: decision === 'credit_user' ? 'personal_wallet' : 'platform_retained',
          direction: decision === 'credit_user' ? 'credit' : 'none', amount: paidAmount, currency: 'NGN', reason: cleanReason, reference: tx.reference,
          before, after, metadata: { transactionId: String(tx._id), decision, paystackTransactionId: payment.id, channel: payment.channel }
        }], { session });
        result = { transaction: tx, decision, before, after };
      });
    } finally { await session.endSession(); }
    res.json({ success: true, message: decision === 'credit_user' ? 'Verified payment credited to the user’s personal wallet.' : 'Verified payment recorded as retained by ExamCompass; the user wallet was not credited.', ...result });
  } catch (error) {
    console.error('[AdminFinance] Paystack reconciliation:', error);
    res.status(error.status || 500).json({ success: false, message: error.message || 'Unable to reconcile Paystack payment.' });
  }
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

export default router;
