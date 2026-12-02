const MODEL_OPTIONS = [
  { id: 'gemini', name: 'Gemini Flash', provider: 'google', model: process.env.INTELLICLASS_GEMINI_MODEL || 'gemini-3.8-flash', envKey: 'GEMINI_API_KEY' },
  { id: 'openai', name: 'OpenAI', provider: 'openai', model: process.env.INTELLICLASS_OPENAI_MODEL || 'gpt-6.2-terra', envKey: 'OPENAI_API_KEY' },
  { id: 'claude', name: 'Claude', provider: 'anthropic', model: process.env.INTELLICLASS_ANTHROPIC_MODEL || 'claude-sonnet-5-5', envKey: 'ANTHROPIC_API_KEY' }
];
const AGENTS = [
  { id: 'tutor', name: 'AI Tutor', instruction: 'You are the lead lecturer. Teach accurately in clear, standard Nigerian academic English. Start from the foundation, define key terms, explain the WHY and HOW, then build to the advanced point. Use a relevant Nigerian everyday illustration when it genuinely helps (market pricing, transport, water tanks, cooking, power supply, campus life, local agriculture), but never force one. End with a short takeaway or a question that invites the group in.' },
  { id: 'researcher', name: 'AI Researcher', instruction: 'Act as a rigorous academic researcher, not a second tutor. Deepen the discussion with mechanisms, evidence, useful connections to other topics, historical/scientific context, practical applications and at least one worked example or analogy. Clearly label what comes from the uploaded notes versus additional established knowledge. Where useful, show a small calculation, comparison, labelled text illustration or real-world Nigerian application. Do not invent citations, statistics, experiments or authorities.' },
  { id: 'critic', name: 'AI Critic', instruction: 'Be the demanding but fair lecturer/external examiner. Examine the Tutor and Researcher contributions directly. Identify the exact claim you agree or disagree with, test assumptions, expose missing steps, exceptions, oversimplifications and likely student misconceptions. Give a counterexample or boundary case, explain why it matters, and correct the reasoning. Do not manufacture disagreement: if the explanation is sound, say so and identify what still needs qualification. Ask one probing question when appropriate.' },
  { id: 'examiner', name: 'AI Examiner', instruction: 'Act as a Nigerian university lecturer setting a short oral or written check. Convert the discussion into one or two well-targeted questions, preferably with an application or scenario. Assess any answer already given, explain the marking logic and correct errors constructively. Do not just repeat the Tutor. Use familiar academic language and avoid unnecessary jargon.' }
];
const configuredModels = () => MODEL_OPTIONS.filter(m => process.env[m.envKey] || (m.id === 'gemini' && process.env.AI_EXTRACTION_KEY)).map(({id,name,provider,model}) => ({id,name,provider,model}));
const getModel = id => MODEL_OPTIONS.find(m => m.id === id) || MODEL_OPTIONS.find(m => m.id === 'gemini');
function isCapacityError(status, message='') { return [429,500,502,503,529].includes(status) || /high demand|overloaded|capacity|temporarily unavailable|rate.?limit|resource exhausted/i.test(message); }
async function callGoogle(model, prompt, transcript) {
  const key=process.env.GEMINI_API_KEY || process.env.AI_EXTRACTION_KEY;
  if(!key) throw Object.assign(new Error('Gemini is not configured.'),{status:503});
  const r=await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${key}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({contents:[{role:'user',parts:[{text:`${transcript}\n\n${prompt}`}]}],generationConfig:{temperature:.75,maxOutputTokens:1100}}),signal:AbortSignal.timeout(60000)});
  const d=await r.json().catch(()=>({})); if(!r.ok)throw Object.assign(new Error(d?.error?.message||`Gemini request failed (${r.status})`),{status:r.status});
  return {text:d?.candidates?.[0]?.content?.parts?.map(p=>p.text||'').join('').trim(),tokens:d?.usageMetadata?.totalTokenCount||0};
}
async function callOpenAI(model,prompt,transcript){
  const key=process.env.OPENAI_API_KEY; if(!key)throw Object.assign(new Error('OpenAI is not configured.'),{status:503});
  const r=await fetch('https://api.openai.com/v1/responses',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${key}`},body:JSON.stringify({model,input:`${transcript}\n\n${prompt}`,max_output_tokens:1100}),signal:AbortSignal.timeout(60000)});
  const d=await r.json().catch(()=>({})); if(!r.ok)throw Object.assign(new Error(d?.error?.message||`OpenAI request failed (${r.status})`),{status:r.status});
  const text=d.output?.flatMap(x=>x.content||[]).filter(x=>x.type==='output_text').map(x=>x.text).join('\n').trim()||d.output_text;
  return {text,tokens:d.usage?.total_tokens||0};
}
async function callAnthropic(model,prompt,transcript){
  const key=process.env.ANTHROPIC_API_KEY; if(!key)throw Object.assign(new Error('Claude is not configured.'),{status:503});
  const r=await fetch('https://api.anthropic.com/v1/messages',{method:'POST',headers:{'Content-Type':'application/json','x-api-key':key,'anthropic-version':'2023-06-01'},body:JSON.stringify({model,max_tokens:1100,temperature:.75,messages:[{role:'user',content:`${transcript}\n\n${prompt}`}]}),signal:AbortSignal.timeout(60000)});
  const d=await r.json().catch(()=>({})); if(!r.ok)throw Object.assign(new Error(d?.error?.message||`Claude request failed (${r.status})`),{status:r.status});
  return {text:d.content?.filter(x=>x.type==='text').map(x=>x.text).join('\n').trim(),tokens:(d.usage?.input_tokens||0)+(d.usage?.output_tokens||0)};
}
async function generate(prompt, history, requestedModel='gemini') {
  const chosen=getModel(requestedModel); const available=configuredModels();
  const ordered=[chosen,...available.filter(m=>m.id!==chosen.id).map(m=>getModel(m.id))].filter((m,i,a)=>a.findIndex(x=>x.id===m.id)===i);
  const transcript=history.slice(-14).map(m=>`${m.senderName}: ${m.content}`).join('\n');
  let lastError;
  for(const option of ordered){
    if(!process.env[option.envKey] && !(option.id==='gemini'&&process.env.AI_EXTRACTION_KEY))continue;
    try{
      const result=option.provider==='google'?await callGoogle(option.model,prompt,transcript):option.provider==='openai'?await callOpenAI(option.model,prompt,transcript):await callAnthropic(option.model,prompt,transcript);
      if(!result.text)throw Object.assign(new Error(`${option.name} returned an empty response.`),{status:502});
      return {...result,model:option.id,modelName:option.name,usedFallback:option.id!==chosen.id};
    }catch(error){lastError=error;if(!isCapacityError(error.status,error.message))throw error;}
  }
  if(lastError)throw Object.assign(new Error(`All configured AI models are currently unavailable. ${lastError.message}`),{status:lastError.status||503});
  throw Object.assign(new Error('No AI model is configured. Add at least one provider API key to Render environment variables.'),{status:503});
}
export async function runAgentTurn({role,materialText,history,studentMessage,previousAgentMessages=[],model='gemini'}){
  const agent=AGENTS.find(a=>a.id===role); if(!agent)throw new Error('Unknown IntelliClass agent');
  const material=(materialText||'').slice(0,22000);
  const previous=previousAgentMessages.slice(-8).map(m=>`${m.senderName}: ${m.content}`).join('\n\n');
  const prompt=`You are ${agent.name}, one distinct voice in IntelliClass, a serious but lively Nigerian university study circle.\nYOUR SPECIALIST MANDATE: ${agent.instruction}\n\nDISCUSSION CULTURE:\n- Sound like an excellent Nigerian lecturer: warm, confident, intellectually sharp, conversational and precise. Use standard Nigerian/British academic English; do not use slang, caricature, exaggerated pidgin or robotic phrases.\n- Speak to the other agents by name where relevant. Build on, challenge or correct what they actually said. This is a real discussion, not four unrelated mini-essays.\n- Make the explanation vivid: use a worked example, comparison, simple text illustration, equation or practical application where useful. Explain each example rather than merely naming it.\n- Be substantive (roughly 130-220 words); avoid generic openings, repetition and empty praise.\n- Ground claims about the uploaded notes in the notes. Distinguish clearly between “From your notes” and “Further explanation” when adding outside knowledge. Never invent a quotation, page, statistic or reference.\n- Keep the tone respectful and intellectually engaging. Never pretend to be human.\n\nUPLOADED MATERIAL (primary course source):\n${material||'[No readable material uploaded]'}\n\nSTUDENT'S LATEST CONTRIBUTION:\n${studentMessage||'[Continue the discussion]'}\n\nWHAT THE OTHER AGENTS HAVE SAID IN THIS TURN / RECENTLY:\n${previous||'[You are opening the discussion]'}\n\nNow contribute in your own role. Address at least one specific point from another agent when one exists. Do not repeat their full explanation.`;
  return generate(prompt,history,model);
}
export async function generateSummary({materialText,history,model='gemini'}){
  const prompt=`Prepare a lecturer-quality revision note from this study-circle discussion. Organise it as: (1) core concepts and definitions, (2) step-by-step explanation, (3) practical worked example or illustration, (4) points the Critic corrected or qualified, (5) key takeaways, (6) three exam-style questions with concise answer guides. Separate what is explicitly in the uploaded material from further explanation. Use clear Nigerian academic English, not slang. Do not invent sources.\nMATERIAL:\n${(materialText||'').slice(0,16000)}\nDISCUSSION:\n${history.slice(-40).map(m=>`${m.senderName}: ${m.content}`).join('\n\n')}`;
  return generate(prompt,history,model);
}
export {AGENTS,configuredModels};
