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

function buildMaterialContext(materials, query = '') {
  const fullText = materials.map(m => `${m.originalName}\n${m.extractedText || ''}`).join('\n\n');
  const stop = new Set(['about','above','after','again','along','also','among','because','before','being','below','between','could','during','every','first','from','further','given','having','however','into','other','should','their','there','these','those','through','under','until','using','where','which','while','would','chapter','lecture','material','notes','topic','figure','table']);
  const counts = new Map();
  for (const match of fullText.matchAll(/\b[A-Za-z][A-Za-z0-9-]{4,}\b|\b[A-Z]{2,}[A-Z0-9-]*\b/g)) {
    const term = match[0]; const key = term.toLowerCase();
    if (stop.has(key) || /^\d+$/.test(term)) continue;
    counts.set(term, (counts.get(term) || 0) + 1);
  }
  const headingTerms = fullText.split(/\r?\n/).filter(line => line.length > 3 && line.length < 100 && (/^\s*(?:\d+(?:\.\d+)*[.)]?\s+)?[A-Z][^.!?]{2,}$/.test(line) || /^[A-Z0-9][A-Z0-9 -]{3,}$/.test(line))).map(line => line.trim());
  const terms = [...new Set([...headingTerms, ...[...counts.entries()].filter(([term,count]) => count >= 2 || /^[A-Z]{2,}/.test(term)).sort((a,b)=>b[1]-a[1]).map(([term])=>term)])].slice(0,140);
  const queryWords = String(query).toLowerCase().split(/[^a-z0-9-]+/).filter(w => w.length > 2);
  const perMaterial = Math.max(2500, Math.floor(30000 / Math.max(materials.length, 1)));
  const excerpts = materials.map((m,i) => {
    const chunks = Array.isArray(m.chunks) ? m.chunks : [];
    if (!chunks.length) return `MATERIAL ${i+1}: ${m.originalName}\n${(m.extractedText || '[Visual material; inspect attached image/PDF parts.]').slice(0,perMaterial)}`;
    const scored = chunks.map((chunk,index) => {
      const lower = String(chunk.text || '').toLowerCase();
      const score = queryWords.reduce((sum,word) => sum + (lower.includes(word) ? 1 + (lower.split(word).length-1)*0.15 : 0), 0);
      return {chunk,index,score};
    }).sort((a,b)=>b.score-a.score);
    const chosen = new Map();
    if (chunks[0]) chosen.set(0,chunks[0]);
    for (const item of scored) { if (chosen.size >= Math.max(2,Math.floor(perMaterial/4500))) break; chosen.set(item.index,item.chunk); }
    const selected = [...chosen.entries()].sort((a,b)=>a[0]-b[0]).map(([index,chunk])=>`[${m.originalName} · section ${chunk.page || index+1}]\n${chunk.text}`).join('\n\n');
    return `MATERIAL ${i+1}: ${m.originalName}\n${selected.slice(0,perMaterial)}`;
  }).join('\n\n');
  return `${excerpts}\n\nKEY TERMS FOUND ACROSS ALL UPLOADED MATERIALS (keep these exact terms when relevant and explain them simply):\n${terms.join(', ')}`.slice(0,42000);
}

async function ownedRoom(req, res) {
  const room = await Room.findOne({ _id: req.params.roomId, owner: userId(req) });
  if (!room) res.status(404).json({ success: false, message: 'Study room not found.' });
  return room;
}
router.get('/agents', (req,res) => res.json({ success:true, agents: AGENTS.map(({id,name,instruction})=>({id,name,instruction})) }));
router.get('/models', (req,res) => { const models=configuredModels(); const preferred=process.env.INTELLICLASS_DEFAULT_GEMINI_TIER || 'gemini-flash'; res.json({success:true,provider:'Google Gemini',models,defaultModel:models.some(m=>m.id===preferred)?preferred:models[0]?.id||null}); });
router.post('/rooms', async (req,res,next) => { try { const title = String(req.body.title || 'New IntelliClass room').trim().slice(0,180); const room = await Room.create({ owner:userId(req), title }); res.status(201).json({success:true,room}); } catch(e){next(e)} });
router.get('/rooms', async (req,res,next) => { try { const rooms = await Room.find({owner:userId(req),status:'active'}).sort({lastMessageAt:-1}).select('-__v').lean(); res.json({success:true,rooms}); } catch(e){next(e)} });
router.get('/rooms/:roomId', async (req,res,next) => { try { const room=await ownedRoom(req,res); if(!room)return; const [messages,materials]=await Promise.all([Message.find({room:room._id}).sort({createdAt:1}).limit(300).lean(),Material.find({room:room._id,owner:userId(req)}).select('-extractedText -chunks -visuals').lean()]); res.json({success:true,room,messages,materials}); } catch(e){next(e)} });
router.post('/rooms/:roomId/materials', upload.single('file'), async (req,res,next) => { try { const room=await ownedRoom(req,res); if(!room)return; if(!req.file)return res.status(400).json({success:false,message:'Select a file to upload.'}); const parsed=await extractDocument(req.file); const material=await Material.create({owner:userId(req),room:room._id,originalName:req.file.originalname,mimeType:req.file.mimetype,size:req.file.size,kind:parsed.kind,extractedText:parsed.text,chunks:parsed.chunks,visuals:parsed.visuals,slideCount:parsed.slideCount}); room.materials.push(material._id); await room.save(); emit(req,room._id,'intelliclass:material-ready',{material:{_id:material._id,originalName:material.originalName,size:material.size,kind:material.kind}}); res.status(201).json({success:true,material:{_id:material._id,originalName:material.originalName,size:material.size,kind:material.kind,characters:parsed.text.length,chunks:parsed.chunks.length,visualCount:parsed.visuals.length,slideCount:parsed.slideCount||null}}); } catch(e){next(e)} });
router.post('/rooms/:roomId/messages', aiLimiter, async (req,res,next) => { try { const room=await ownedRoom(req,res); if(!room)return; const content=String(req.body.content||'').trim(); if(!content)return res.status(400).json({success:false,message:'Message cannot be empty.'}); if(content.length>6000)return res.status(413).json({success:false,message:'Message is too long.'}); const student=await Message.create({room:room._id,senderType:'student',senderId:String(userId(req)),senderName:req.user.fullname||req.user.username||'Student',content}); emit(req,room._id,'intelliclass:message',student.toObject()); const materials=await Material.find({room:room._id,owner:userId(req)}).sort({createdAt:1}).select('originalName extractedText chunks visuals'); const materialText=buildMaterialContext(materials,content); const visualParts=[]; let visualBytes=0; for(const m of materials){for(const v of (m.visuals||[])){const bytes=Buffer.byteLength(v.data||'','base64');if(visualParts.length>=10||visualBytes+bytes>10*1024*1024)continue;visualParts.push({mimeType:v.mimeType,data:v.data});visualBytes+=bytes;}} const history=await Message.find({room:room._id}).sort({createdAt:1}).limit(40).lean(); const prior=history.filter(m=>m.senderType==='agent').slice(-6); const roles=['tutor','researcher','critic','examiner']; const requested=Array.isArray(req.body.agents)?req.body.agents.filter(x=>roles.includes(x)):roles; const responses=[]; const selectedModel=String(req.body.model||room.settings.model||process.env.INTELLICLASS_DEFAULT_GEMINI_TIER||'gemini-flash');
 for(const role of requested){ emit(req,room._id,'intelliclass:agent-thinking',{role}); const result=await runAgentTurn({role,materialText,history:[...history,...responses],studentMessage:content,previousAgentMessages:[...prior,...responses],model:selectedModel,visualParts}); const agent=AGENTS.find(a=>a.id===role); const saved=await Message.create({room:room._id,senderType:'agent',senderId:role,senderName:agent.name,agentRole:role,content:result.text,tokensUsed:result.tokens,model:result.model,metadata:{modelName:result.modelName,usedFallback:result.usedFallback,visualsConsidered:visualParts.length}}); responses.push(saved.toObject()); emit(req,room._id,'intelliclass:message',saved.toObject()); }
 room.lastMessageAt=new Date(); await room.save(); res.json({success:true,studentMessage:student,agentMessages:responses});
 } catch(e){next(e)} });
router.post('/rooms/:roomId/summary', aiLimiter, async (req,res,next)=>{try{const room=await ownedRoom(req,res);if(!room)return;const [materials,history]=await Promise.all([Material.find({room:room._id,owner:userId(req)}).sort({createdAt:1}).select('originalName extractedText chunks'),Message.find({room:room._id}).sort({createdAt:1}).limit(100).lean()]);const materialText=buildMaterialContext(materials,history.slice(-8).map(m=>m.content).join(' '));const result=await generateSummary({materialText,history,model:String(req.body.model||room.settings.model||process.env.INTELLICLASS_DEFAULT_GEMINI_TIER||'gemini-flash')});const saved=await Message.create({room:room._id,senderType:'agent',senderId:'summary',senderName:'IntelliClass Summary',agentRole:'',content:result.text,model:result.model,tokensUsed:result.tokens,metadata:{type:'summary',modelName:result.modelName,usedFallback:result.usedFallback}});emit(req,room._id,'intelliclass:message',saved.toObject());res.json({success:true,summary:saved});}catch(e){next(e)}});
router.delete('/rooms/:roomId',async(req,res,next)=>{try{const room=await ownedRoom(req,res);if(!room)return;room.status='archived';await room.save();res.json({success:true,message:'Room archived.'})}catch(e){next(e)}});
router.use((err,req,res,next)=>{console.error('[IntelliClass]',err);if(res.headersSent)return next(err);res.status(err.status||500).json({success:false,message:err.message||'IntelliClass request failed.'})});
export default router;
