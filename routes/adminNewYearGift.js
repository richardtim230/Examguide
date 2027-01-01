import express from 'express';
import mongoose from 'mongoose';
import User from '../models/User.js';
import authMiddleware from '../middleware/auth.js';
import { sendBrevoEmail } from '../services/brevoEmailService.js';

const router = express.Router();
const CAMPAIGN = 'EXAMCOMPASS-NEWYEAR-2027';
const GIFT_POINTS = 100;
const roleAllowed = ['admin', 'superadmin', 'global_admin', 'super_admin'];
router.use(authMiddleware, (req, res, next) => {
  const role = String(req.user?.role || '').toLowerCase().replace(/[ -]+/g, '_');
  if (!roleAllowed.includes(role)) return res.status(403).json({ success: false, message: 'Admin access required.' });
  next();
});

const emailHtml = (name, balance) => `<!doctype html><html><body style="margin:0;background:#f3f6fb;font-family:Arial,sans-serif;color:#172033"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 12px"><tr><td align="center"><table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;width:100%;background:#fff;border-radius:18px;overflow:hidden"><tr><td style="background:#102b55;padding:34px;text-align:center;color:#fff"><div style="font-size:13px;letter-spacing:2px;font-weight:bold">EXAMCOMPASS AFRICA</div><h1 style="font-size:30px;margin:16px 0 8px">Happy New Year 2027!</h1><p style="margin:0;color:#d9e7ff">A new year. New opportunities. Bigger achievements.</p></td></tr><tr><td style="padding:32px"><p style="font-size:16px">Hello ${name},</p><p style="line-height:1.8;color:#475467">As we welcome 2027, the entire ExamCompass Africa team sincerely appreciates you for being part of our growing community. Thank you for your trust and for choosing to learn and grow with us.</p><div style="background:#fff8e8;border:1px solid #f4d58b;border-radius:14px;padding:22px;text-align:center;margin:24px 0"><div style="font-size:12px;letter-spacing:1px;color:#8a5a00;font-weight:bold">YOUR NEW YEAR GIFT</div><div style="font-size:48px;font-weight:800;color:#102b55;margin:8px 0">+100</div><div style="font-size:15px;color:#805400;font-weight:bold">FREE CREDIT POINTS</div><p style="font-size:13px;color:#667085;margin-bottom:0">Your updated credit balance: <strong>${balance} points</strong></p></div><p style="line-height:1.8;color:#475467">I also want to personally appreciate you for being part of this journey. May 2027 bring you prosperity, academic excellence, meaningful opportunities and remarkable accomplishments.</p><p style="line-height:1.8;color:#475467">Thank you for growing with us. We look forward to achieving more together.</p><p style="line-height:1.8;margin-top:26px">Warm regards,<br><strong>Richard Ochuko Timothy</strong><br><span style="color:#667085">On behalf of ExamCompass Africa</span></p></td></tr><tr><td style="background:#f8fafc;padding:18px 28px;text-align:center;color:#98a2b3;font-size:11px">© 2027 ExamCompass Africa. This is an account reward notification.</td></tr></table></td></tr></table></body></html>`;

router.get('/preview', async (_req, res) => {
  try {
    const eligible = await User.countDocuments({ 'meta.accountVerification.activation.activated': true, 'meta.accountVerification.activation.paymentStatus': 'paid', 'newYearGift2027.awardedAt': { $exists: false } });
    const awarded = await User.countDocuments({ 'newYearGift2027.awardedAt': { $exists: true } });
    const emailPending = await User.countDocuments({ 'newYearGift2027.awardedAt': { $exists: true }, 'newYearGift2027.emailStatus': { $in: ['pending', 'failed'] } });
    res.json({ success: true, campaign: CAMPAIGN, giftPoints: GIFT_POINTS, eligible, awarded, totalPoints: eligible * GIFT_POINTS, emailPending });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
});

router.post('/run', async (req, res) => {
  const confirmation = String(req.body?.confirmation || '');
  if (confirmation !== CAMPAIGN) return res.status(400).json({ success: false, message: `Confirmation must equal ${CAMPAIGN}.` });
  const batchSize = 50;
  let credited = 0, emailsSent = 0, emailsFailed = 0;
  try {
    // Atomic per-user award prevents duplicate credits, including concurrent campaign requests.
    while (true) {
      const candidates = await User.find({ 'meta.accountVerification.activation.activated': true, 'meta.accountVerification.activation.paymentStatus': 'paid', 'newYearGift2027.awardedAt': { $exists: false } })
        .select('_id fullname username email creditPoints').limit(batchSize).lean();
      if (!candidates.length) break;
      for (const user of candidates) {
        const reference = `${CAMPAIGN}-${user._id}`;
        const result = await User.updateOne(
          { _id: user._id, 'meta.accountVerification.activation.activated': true, 'meta.accountVerification.activation.paymentStatus': 'paid', 'newYearGift2027.awardedAt': { $exists: false } },
          { $inc: { creditPoints: GIFT_POINTS }, $set: { 'newYearGift2027.awardedAt': new Date(), 'newYearGift2027.reference': reference, 'newYearGift2027.emailStatus': 'pending' } }
        );
        if (!result.modifiedCount) continue;
        credited++;
        const fresh = await User.findById(user._id).select('creditPoints').lean();
        if (!String(user.email || '').trim()) {
          await User.updateOne({ _id: user._id, 'newYearGift2027.reference': reference }, { $set: { 'newYearGift2027.emailStatus': 'failed', 'newYearGift2027.emailError': 'No email address is available for this account.' } });
          emailsFailed++;
          continue;
        }
        try {
          const safeName = String(user.fullname || user.username || 'there').replace(/[<>]/g, '');
          await sendBrevoEmail({ to: user.email, subject: 'A New Year gift from ExamCompass Africa — 100 FREE points!', html: emailHtml(safeName, Number(fresh?.creditPoints || 0)), text: `Hello ${safeName},\n\nHappy New Year 2027! ExamCompass Africa has credited your account with 100 FREE credit points. Your updated balance is ${fresh?.creditPoints || 0} points.\n\nI personally wish you a prosperous year filled with academic success and remarkable achievements.\n\nRichard Ochuko Timothy\nOn behalf of ExamCompass Africa` });
          await User.updateOne({ _id: user._id, 'newYearGift2027.reference': reference }, { $set: { 'newYearGift2027.emailStatus': 'sent' }, $unset: { 'newYearGift2027.emailError': 1 } });
          emailsSent++;
        } catch (emailError) {
          await User.updateOne({ _id: user._id, 'newYearGift2027.reference': reference }, { $set: { 'newYearGift2027.emailStatus': 'failed', 'newYearGift2027.emailError': String(emailError.message).slice(0, 500) } });
          emailsFailed++;
        }
      }
    }
    res.json({ success: true, campaign: CAMPAIGN, giftPoints: GIFT_POINTS, credited, emailsSent, emailsFailed, message: 'Campaign processing completed.' });
  } catch (e) { res.status(500).json({ success: false, message: e.message, credited, emailsSent, emailsFailed }); }
});

router.post('/retry-emails', async (_req, res) => {
  let sent = 0, failed = 0;
  try {
    const cursor = User.find({ 'newYearGift2027.awardedAt': { $exists: true }, 'newYearGift2027.emailStatus': { $in: ['pending', 'failed'] }, email: { $type: 'string', $ne: '' } }).select('_id fullname username email creditPoints newYearGift2027').lean().cursor();
    for await (const user of cursor) {
      try {
        const name = String(user.fullname || user.username || 'there').replace(/[<>]/g, '');
        await sendBrevoEmail({ to: user.email, subject: 'A New Year gift from ExamCompass Africa — 100 FREE points!', html: emailHtml(name, Number(user.creditPoints || 0)), text: `Hello ${name},\n\nHappy New Year 2027! Your account has received 100 free ExamCompass credit points.\n\nRichard Ochuko Timothy\nOn behalf of ExamCompass Africa` });
        await User.updateOne({ _id: user._id, 'newYearGift2027.reference': user.newYearGift2027.reference }, { $set: { 'newYearGift2027.emailStatus': 'sent' }, $unset: { 'newYearGift2027.emailError': 1 } }); sent++;
      } catch (e) {
        await User.updateOne({ _id: user._id }, { $set: { 'newYearGift2027.emailStatus': 'failed', 'newYearGift2027.emailError': String(e.message).slice(0, 500) } }); failed++;
      }
    }
    res.json({ success: true, sent, failed, message: 'Email retry completed. No credit balances were changed.' });
  } catch (e) { res.status(500).json({ success: false, message: e.message, sent, failed }); }
});
export default router;
