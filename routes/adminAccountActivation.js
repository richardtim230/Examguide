import express from 'express';
import mongoose from 'mongoose';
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

export default router;
