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
    ...(p.adminActions || []).map(x => ({key:'admin_payment',label:x.action === 'mark_paid' ? 'Payment manually marked as paid by admin' : 'Admin activation action',at:x.at,status:'completed',detail:[x.reason,x.paymentReference ? `Reference: ${x.paymentReference}` : '',x.adminEmail ? `By ${x.adminEmail}` : ''].filter(Boolean).join(' · ')})),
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
    activation:{activated:!!p.activated,paymentStatus:p.paymentStatus || 'unpaid',reference:p.paymentReference || '',transactionId:p.paystackTransactionId || '',initiatedAt:p.initiatedAt || null,activatedAt:p.activatedAt || null,lastVerificationAttemptAt:p.lastVerificationAttemptAt || null,lastVerificationError:p.lastVerificationError || '',paymentAttempts:(p.paymentAttempts||[]).map(x=>({reference:x.reference,status:x.status,amount:x.amount,initiatedAt:x.initiatedAt,lastCheckedAt:x.lastCheckedAt,lastError:x.lastError||''})),manualPaid:!!p.manualPaid,manualPaidAt:p.manualPaidAt||null,manualPaymentReference:p.manualPaymentReference||'',adminActions:(p.adminActions||[]).map(x=>({action:x.action,reason:x.reason,paymentReference:x.paymentReference,adminEmail:x.adminEmail,at:x.at}))},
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


// Manual payment override: use only after an administrator has independently
// confirmed receipt (e.g. bank transfer/offline evidence). Idempotent bonus credit.
router.post('/students/:id/mark-paid', async (req,res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({success:false,message:'Invalid student ID.'});
    const reason = String(req.body.reason || '').trim().slice(0,500);
    const paymentReference = String(req.body.paymentReference || '').trim().slice(0,120);
    if (reason.length < 8) return res.status(400).json({success:false,message:'Enter a clear reason or evidence note (at least 8 characters).'});
    const user = await User.findById(req.params.id);
    if (!user || !user.meta?.accountVerification) return res.status(404).json({success:false,message:'Activation record not found.'});
    const v = user.meta.accountVerification;
    if (!v.email?.verified || !v.academics?.verified || !v.bank?.verified) return res.status(409).json({success:false,message:'The student must complete email, academic and bank verification before activation.'});
    if (v.activation?.activated) return res.status(409).json({success:false,message:'This account is already activated. No additional credit was issued.'});
    const now = new Date();
    const adminEmail = String(req.user?.email || req.user?.username || req.user?._id || 'admin');
    const update = await User.updateOne(
      {_id:user._id,'meta.accountVerification.activation.activated':{$ne:true}},
      {$inc:{creditPoints:100},$set:{
        'meta.accountVerification.activation.activated':true,
        'meta.accountVerification.activation.paymentStatus':'paid',
        'meta.accountVerification.activation.activatedAt':now,
        'meta.accountVerification.activation.manualPaid':true,
        'meta.accountVerification.activation.manualPaidAt':now,
        'meta.accountVerification.activation.manualPaymentReference':paymentReference,
        'meta.accountVerification.activation.lastVerificationError':''
      },$push:{
        'meta.accountVerification.activation.adminActions':{action:'mark_paid',reason,paymentReference,adminEmail,at:now},
        rewardHistory:{key:`account-activation:${user._id}`,type:'account_activation_bonus',title:'Account Activation Bonus',points:100,date:now,by:'admin',referenceId:paymentReference || `MANUAL-${user._id}-${now.getTime()}`,status:'credited'}
      }}
    );
    if (!update.modifiedCount) return res.status(409).json({success:false,message:'The account was activated by another process. Refresh the record.'});
    const fresh = await User.findById(user._id).select(baseProjection).lean();
    res.json({success:true,message:'Payment manually recorded and account activated. 100 welcome points credited.',student:pack(fresh)});
  } catch (error) {
    console.error('[AdminAccountActivation] mark-paid:',error);
    res.status(500).json({success:false,message:'Unable to mark this payment as paid.'});
  }
});

export default router;
