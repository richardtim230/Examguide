import express from 'express';
import mongoose from 'mongoose';
import fetch from 'node-fetch';
import crypto from 'crypto';
import User from '../models/User.js';
import authMiddleware from '../middleware/auth.js';

const router = express.Router();
const isAdmin = req => ['admin','superadmin','global_admin','super_admin'].includes(String(req.user?.role || '').toLowerCase().replace(/[ -]+/g, '_'));
router.use(authMiddleware, (req,res,next) => isAdmin(req) ? next() : res.status(403).json({success:false,message:'Admin access required.'}));

const baseProjection = 'fullname username email phone studentId role userType institution faculty department creditPoints meta.accountVerification createdAt updatedAt';
function pack(user) {
  const v = user.meta?.accountVerification || {};
  const e = v.email || {}, a = v.academics || {}, b = v.bank || {}, p = v.activation || {};
  const timeline = [
    e.verifiedAt && {key:'email',label:'Email verified',at:e.verifiedAt,status:'completed',detail:e.method || 'Email verification'},
    a.verifiedAt && {key:'academics',label:'Academic details saved',at:a.verifiedAt,status:'completed',detail:[a.institutionName,a.facultyName,a.departmentName].filter(Boolean).join(' · ')},
    b.verifiedAt && {key:'bank',label:'Bank account verified',at:b.verifiedAt,status:'completed',detail:[b.accountName,b.last4 ? `•••• ${b.last4}` : ''].filter(Boolean).join(' · ')},
    p.initiatedAt && {key:'payment',label:'Activation payment initiated',at:p.initiatedAt,status:p.paymentStatus || 'pending',detail:p.paymentReference || ''},
    p.lastVerificationAttemptAt && {key:'payment_check',label:'Payment verification attempted',at:p.lastVerificationAttemptAt,status:p.lastVerificationError ? 'failed' : 'checked',detail:p.lastVerificationError || 'Paystack verification request'},
    p.activatedAt && {key:'activation',label:'Account activated',at:p.activatedAt,status:'completed',detail:`₦${Number(p.amount || 500).toLocaleString('en-NG')} · ${Number(100).toLocaleString()} bonus points`}
  ].filter(Boolean).sort((x,y)=>new Date(x.at)-new Date(y.at));
  return {
    id:String(user._id), fullname:user.fullname || user.username || 'Unnamed student', username:user.username || '', email:user.email || '', phone:user.phone || '', studentId:user.studentId || '',
    role:user.role || '', userType:user.userType || '', creditPoints:Number(user.creditPoints)||0,
    createdAt:user.createdAt, updatedAt:user.updatedAt,
    email:{verified:!!e.verified,method:e.method || '',verifiedAt:e.verifiedAt || null,lastSentAt:e.lastSentAt || null},
    academics:{verified:!!a.verified,institutionName:a.institutionName || '',facultyName:a.facultyName || '',departmentName:a.departmentName || '',verifiedAt:a.verifiedAt || null},
    bank:{verified:!!b.verified,accountName:b.accountName || '',last4:b.last4 || '',bankCode:b.bankCode || '',verifiedAt:b.verifiedAt || null},
    activation:{activated:!!p.activated,paymentStatus:p.paymentStatus || 'unpaid',reference:p.paymentReference || '',transactionId:p.paystackTransactionId || '',initiatedAt:p.initiatedAt || null,activatedAt:p.activatedAt || null,lastVerificationAttemptAt:p.lastVerificationAttemptAt || null,lastVerificationError:p.lastVerificationError || '',paymentAttempts:(p.paymentAttempts||[]).map(x=>({reference:x.reference,status:x.status,amount:x.amount,initiatedAt:x.initiatedAt,lastCheckedAt:x.lastCheckedAt,lastError:x.lastError||''}))},
    timeline
  };
}

router.get('/overview', async (req,res) => {
  try {
    const q = String(req.query.q || '').trim();
    const status = String(req.query.status || 'all');
    const page = Math.max(1, parseInt(req.query.page,10) || 1);
    const limit = Math.min(100, Math.max(10, parseInt(req.query.limit,10) || 25));
    const filter = { role: 'student', 'meta.accountVerification': { $exists: true } };
    if (q) {
      const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'i');
      filter.$or = [{fullname:rx},{username:rx},{email:rx},{studentId:rx},{'meta.accountVerification.activation.paymentReference':rx}];
    }
    if (status === 'activated') filter['meta.accountVerification.activation.activated'] = true;
    if (status === 'pending_payment') { filter['meta.accountVerification.activation.initiatedAt'] = {$exists:true}; filter['meta.accountVerification.activation.activated'] = {$ne:true}; }
    if (status === 'in_progress') { filter['meta.accountVerification.activation.initiatedAt'] = {$exists:false}; }
    if (status === 'email') filter['meta.accountVerification.email.verified'] = true;
    if (status === 'bank') filter['meta.accountVerification.bank.verified'] = true;

    const [total, rows, totalTracked, activated, pendingPayment, emailVerified, bankVerified] = await Promise.all([
      User.countDocuments(filter),
      User.find(filter).select(baseProjection).sort({'meta.accountVerification.activation.activatedAt':-1,updatedAt:-1}).skip((page-1)*limit).limit(limit).lean(),
      User.countDocuments({role:'student','meta.accountVerification':{$exists:true}}),
      User.countDocuments({role:'student','meta.accountVerification.activation.activated':true}),
      User.countDocuments({role:'student','meta.accountVerification.activation.initiatedAt':{$exists:true},'meta.accountVerification.activation.activated':{$ne:true}}),
      User.countDocuments({role:'student','meta.accountVerification.email.verified':true}),
      User.countDocuments({role:'student','meta.accountVerification.bank.verified':true})
    ]);
    res.json({success:true,stats:{totalTracked,activated,pendingPayment,emailVerified,bankVerified,notYetActivated:Math.max(0,totalTracked-activated)},pagination:{page,limit,total,pages:Math.ceil(total/limit)},students:rows.map(pack)});
  } catch (error) {
    console.error('[AdminAccountActivation] overview:',error);
    res.status(500).json({success:false,message:'Unable to load account activation records.'});
  }
});

router.get('/students/:id', async (req,res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({success:false,message:'Invalid student ID.'});
    const user = await User.findById(req.params.id).select(baseProjection).lean();
    if (!user || !user.meta?.accountVerification) return res.status(404).json({success:false,message:'Activation record not found.'});
    res.json({success:true,student:pack(user)});
  } catch (error) { res.status(500).json({success:false,message:'Unable to load student activation record.'}); }
});


// Recheck a student's existing activation reference directly with Paystack.
// This endpoint never accepts a client-supplied reference and never approves
// based only on a browser callback. The stored reference, metadata, amount,
// currency and transaction status must all match before activation.
router.post('/students/:id/check-payment', async (req,res) => {
  const studentId = req.params.id;
  if (!mongoose.isValidObjectId(studentId)) return res.status(400).json({success:false,message:'Invalid student ID.'});
  if (!process.env.PAYSTACK_SECRET_KEY) return res.status(503).json({success:false,message:'Paystack is not configured on the server.'});
  let reference = '';
  try {
    const user = await User.findById(studentId);
    if (!user || !user.meta?.accountVerification) return res.status(404).json({success:false,message:'Student activation record not found.'});
    const v = user.meta.accountVerification;
    const a = v.activation || {};
    if (a.activated) return res.json({success:true,activated:true,alreadyProcessed:true,message:'This account is already activated.',creditPoints:Number(user.creditPoints)||0});
    reference = String(a.paymentReference || '').trim();
    if (!reference) return res.status(409).json({success:false,message:'No activation payment reference is saved for this student. The student must initiate payment first.'});
    if (!v.email?.verified || !v.academics?.verified || !v.bank?.verified) return res.status(409).json({success:false,message:'The student has not completed all email, academic and bank verification steps.'});

    const response = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
      headers:{Authorization:`Bearer ${process.env.PAYSTACK_SECRET_KEY}`},
      signal:AbortSignal.timeout(20000)
    });
    const payload = await response.json().catch(()=>({}));
    if (!response.ok || payload.status !== true || !payload.data) throw new Error(payload.message || 'Paystack could not verify this reference.');
    const tx = payload.data;
    const metadata = tx.metadata || {};
    const checks = {
      status: tx.status === 'success',
      currency: String(tx.currency || '').toUpperCase() === 'NGN',
      amount: Number(tx.amount) >= 50000,
      reference: String(tx.reference || '') === reference,
      purpose: String(metadata.purpose || '') === 'account_activation',
      owner: String(metadata.userId || '') === String(user._id)
    };
    const checkedAt = new Date();
    if (!Object.values(checks).every(Boolean)) {
      const reasons = Object.entries(checks).filter(([,ok])=>!ok).map(([key])=>key);
      await User.updateOne({_id:user._id,'meta.accountVerification.activation.paymentReference':reference},{$set:{
        'meta.accountVerification.activation.lastVerificationAttemptAt':checkedAt,
        'meta.accountVerification.activation.lastVerificationError':`Paystack check did not pass: ${reasons.join(', ')}.`,
        'meta.accountVerification.activation.paymentStatus':tx.status || 'pending'
      }});
      return res.status(409).json({success:false,verified:false,checks,message:`Payment not approved. Paystack check failed: ${reasons.join(', ')}. No account activation or credit was applied.`,paystackStatus:tx.status||'unknown'});
    }

    // Atomic guard prevents duplicate activation credits if callback/webhook/admin
    // verification happen concurrently.
    const result = await User.updateOne({
      _id:user._id,
      'meta.accountVerification.activation.paymentReference':reference,
      'meta.accountVerification.activation.activated':{$ne:true}
    },{
      $inc:{creditPoints:100},
      $set:{
        'meta.accountVerification.activation.activated':true,
        'meta.accountVerification.activation.paymentStatus':'paid',
        'meta.accountVerification.activation.activatedAt':checkedAt,
        'meta.accountVerification.activation.paystackTransactionId':String(tx.id || ''),
        'meta.accountVerification.activation.lastVerificationAttemptAt':checkedAt,
        'meta.accountVerification.activation.lastVerificationError':''
      },
      $push:{rewardHistory:{key:`account-activation:${user._id}`,type:'account_activation_bonus',title:'Account Activation Bonus',points:100,date:checkedAt,by:'admin_paystack_verification',referenceId:reference,status:'credited'}}
    });
    const fresh = await User.findById(user._id).select('creditPoints').lean();
    const activated = result.modifiedCount === 1;
    return res.json({success:true,verified:true,activated:true,alreadyProcessed:!activated,creditPoints:Number(fresh?.creditPoints)||0,bonusPoints:activated?100:0,transactionId:String(tx.id||''),message:activated?'Paystack confirmed the successful ₦500 payment. The student account has been activated and 100 welcome points credited.':'Payment was already processed; no duplicate credit was added.'});
  } catch (error) {
    if (reference) await User.updateOne({_id:studentId,'meta.accountVerification.activation.paymentReference':reference},{$set:{'meta.accountVerification.activation.lastVerificationAttemptAt':new Date(),'meta.accountVerification.activation.lastVerificationError':String(error.message||'Paystack verification failed.').slice(0,300)}}).catch(()=>{});
    console.error('[AdminAccountActivation] Paystack check:',error.message);
    return res.status(502).json({success:false,verified:false,message:error.message||'Unable to verify this payment with Paystack.'});
  }
});

export default router;
