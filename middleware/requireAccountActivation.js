import jwt from 'jsonwebtoken';
import User from '../models/User.js';
/** Enforces completed account verification for E-Classroom and AI Study Services. */
export default async function requireAccountActivation(req,res,next){
  try{
    const header=req.headers.authorization||'';const token=header.startsWith('Bearer ')?header.slice(7).trim():req.cookies?.token;
    if(!token)return res.status(401).json({success:false,code:'AUTH_REQUIRED',message:'Sign in to continue.'});
    const payload=jwt.verify(token,process.env.JWT_SECRET||'please_set_a_strong_secret');
    const id=payload.id||payload.sub||payload._id;if(!id)return res.status(401).json({success:false,message:'Invalid authentication token.'});
    const user=await User.findById(id).select('meta.accountVerification emailVerified');
    const v=user?.meta?.accountVerification||{};const active=!!(v.activation?.activated&&v.email?.verified&&v.academics?.verified&&v.bank?.verified);
    if(!active)return res.status(403).json({success:false,code:'ACCOUNT_ACTIVATION_REQUIRED',message:'Complete account verification and pay the ₦500 activation fee to access this service.',verificationUrl:'/account-verification.html'});
    req.accountActivationUserId=String(id);next();
  }catch(e){return res.status(401).json({success:false,message:'Please sign in again.'});}
}
