import express from 'express';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import authMiddleware from '../middleware/auth.js';
import Room from '../models/IntelliClassRoom.js';
import Material from '../models/IntelliClassMaterial.js';
import Message from '../models/IntelliClassMessage.js';
import { extractDocument } from '../services/documentProcessor.js';
import { runAgentTurn, generateSummary, AGENTS, configuredModels } from '../services/agentOrchestrator.js';

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: Number(process.env.INTELLICLASS_MAX_FILE_MB || 20) * 1024 * 1024 } });
const aiLimiter = rateLimit({ windowMs: 60_000, limit: Number(process.env.INTELLICLASS_AI_RATE_LIMIT || 8), standardHeaders: true, legacyHeaders: false, message: { success: false, message: 'Too many AI requests. Please wait a moment.' } });
router.use(authMiddleware);
const userId = req => req.user?._id || req.user?.id;
const emit = (req, roomId, event, payload) => req.app.get('io')?.to(`intelliclass:${roomId}`).emit(event, payload);
async function ownedRoom(req, res) {
  const room = await Room.findOne({ _id: req.params.roomId, owner: userId(req) });
  if (!room) res.status(404).json({ success: false, message: 'Study room not found.' });
  return room;
}
router.get('/agents', (req,res) => res.json({ success:true, agents: AGENTS.map(({id,name,instruction})=>({id,name,instruction})) }));
router.get('/models', (req,res) => { const models=configuredModels(); const preferred=process.env.INTELLICLASS_DEFAULT_GEMINI_TIER || 'gemini-hydrogen'; res.json({success:true,provider:'Google Gemini',models,defaultModel:models.some(m=>m.id===preferred)?preferred:models[0]?.id||null}); });
router.post('/rooms', async (req,res,next) => { try { const title = String(req.body.title || 'New IntelliClass room').trim().slice(0,180); const room = await Room.create({ owner:userId(req), title }); res.status(201).json({success:true,room}); } catch(e){next(e)} });
router.get('/rooms', async (req,res,next) => { try { const rooms = await Room.find({owner:userId(req),status:'active'}).sort({lastMessageAt:-1}).select('-__v').lean(); res.json({success:true,rooms}); } catch(e){next(e)} });
router.get('/rooms/:roomId', async (req,res,next) => { try { const room=await ownedRoom(req,res); if(!room)return; const [messages,materials]=await Promise.all([Message.find({room:room._id}).sort({createdAt:1}).limit(300).lean(),Material.find({room:room._id,owner:userId(req)}).select('-extractedText -chunks').lean()]); res.json({success:true,room,messages,materials}); } catch(e){next(e)} });
router.post('/rooms/:roomId/materials', upload.single('file'), async (req,res,next) => { try { const room=await ownedRoom(req,res); if(!room)return; if(!req.file)return res.status(400).json({success:false,message:'Select a document to upload.'}); const parsed=await extractDocument(req.file); const material=await Material.create({owner:userId(req),room:room._id,originalName:req.file.originalname,mimeType:req.file.mimetype,size:req.file.size,extractedText:parsed.text,chunks:parsed.chunks}); room.materials.push(material._id); await room.save(); emit(req,room._id,'intelliclass:material-ready',{material:{_id:material._id,originalName:material.originalName,size:material.size}}); res.status(201).json({success:true,material:{_id:material._id,originalName:material.originalName,size:material.size,characters:parsed.text.length,chunks:parsed.chunks.length}}); } catch(e){next(e)} });
router.post('/rooms/:roomId/messages', aiLimiter, async (req,res,next) => { try { const room=await ownedRoom(req,res); if(!room)return; const content=String(req.body.content||'').trim(); if(!content)return res.status(400).json({success:false,message:'Message cannot be empty.'}); if(content.length>6000)return res.status(413).json({success:false,message:'Message is too long.'}); const student=await Message.create({room:room._id,senderType:'student',senderId:String(userId(req)),senderName:req.user.fullname||req.user.username||'Student',content}); emit(req,room._id,'intelliclass:message',student.toObject()); const material=await Material.findOne({room:room._id,owner:userId(req)}).sort({createdAt:-1}); const history=await Message.find({room:room._id}).sort({createdAt:1}).limit(40).lean(); const prior=history.filter(m=>m.senderType==='agent').slice(-6); const roles=['tutor','researcher','critic','examiner']; const requested=Array.isArray(req.body.agents)?req.body.agents.filter(x=>roles.includes(x)):roles; const responses=[]; const selectedModel=String(req.body.model||room.settings.model||process.env.INTELLICLASS_DEFAULT_GEMINI_TIER||'gemini-hydrogen');
 for(const role of requested){ emit(req,room._id,'intelliclass:agent-thinking',{role}); const result=await runAgentTurn({role,materialText:material?.extractedText||'',history:[...history,...responses],studentMessage:content,previousAgentMessages:[...prior,...responses],model:selectedModel}); const agent=AGENTS.find(a=>a.id===role); const saved=await Message.create({room:room._id,senderType:'agent',senderId:role,senderName:agent.name,agentRole:role,content:result.text,tokensUsed:result.tokens,model:result.model,metadata:{modelName:result.modelName,usedFallback:result.usedFallback}}); responses.push(saved.toObject()); emit(req,room._id,'intelliclass:message',saved.toObject()); }
 room.lastMessageAt=new Date(); await room.save(); res.json({success:true,studentMessage:student,agentMessages:responses});
 } catch(e){next(e)} });
router.post('/rooms/:roomId/summary', aiLimiter, async (req,res,next)=>{try{const room=await ownedRoom(req,res);if(!room)return;const [material,history]=await Promise.all([Material.findOne({room:room._id,owner:userId(req)}).sort({createdAt:-1}),Message.find({room:room._id}).sort({createdAt:1}).limit(100).lean()]);const result=await generateSummary({materialText:material?.extractedText||'',history,model:String(req.body.model||room.settings.model||process.env.INTELLICLASS_DEFAULT_GEMINI_TIER||'gemini-hydrogen')});const saved=await Message.create({room:room._id,senderType:'agent',senderId:'summary',senderName:'IntelliClass Summary',agentRole:'',content:result.text,model:result.model,tokensUsed:result.tokens,metadata:{type:'summary',modelName:result.modelName,usedFallback:result.usedFallback}});emit(req,room._id,'intelliclass:message',saved.toObject());res.json({success:true,summary:saved});}catch(e){next(e)}});
router.delete('/rooms/:roomId',async(req,res,next)=>{try{const room=await ownedRoom(req,res);if(!room)return;room.status='archived';await room.save();res.json({success:true,message:'Room archived.'})}catch(e){next(e)}});
router.use((err,req,res,next)=>{console.error('[IntelliClass]',err);if(res.headersSent)return next(err);res.status(err.status||500).json({success:false,message:err.message||'IntelliClass request failed.'})});
export default router;
