/**
 * IntelliClass Gemini-only model orchestration.
 * One Gemini API key can power all selectable model tiers. Model fallback is
 * attempted only for model availability/capacity errors, not invalid keys.
 */
const GEMINI_MODELS = [
  { id: 'gemini-flash', name: 'Gemini 3.8 Flash · Fast', model: process.env.INTELLICLASS_GEMINI_FLASH_MODEL || 'gemini-3.8-flash', description: 'Fast everyday teaching and discussion.' },
  { id: 'gemini-balanced', name: 'Gemini 3.6 Flash · Balanced', model: process.env.INTELLICLASS_GEMINI_BALANCED_MODEL || 'gemini-3.6-flash', description: 'Balanced explanations and multi-step reasoning.' },
  { id: 'gemini-lite', name: 'Gemini 3.5 Flash-Lite · Efficient', model: process.env.INTELLICLASS_GEMINI_LITE_MODEL || 'gemini-3.5-flash-lite', description: 'Efficient fallback for lighter requests.' }
];
const AGENTS = [
  { id: 'tutor', name: 'AI Tutor', instruction: 'You are the lead lecturer. Teach accurately in clear, standard Nigerian academic English. Start from the foundation, define key terms, explain the WHY and HOW, then build to the advanced point. Use a relevant Nigerian everyday illustration when it genuinely helps (market pricing, transport, water tanks, cooking, power supply, campus life, local agriculture), but never force one. End with a short takeaway or a question that invites the group in.' },
  { id: 'researcher', name: 'AI Researcher', instruction: 'Act as a rigorous academic researcher, not a second tutor. Deepen the discussion with mechanisms, evidence, useful connections to other topics, historical/scientific context, practical applications and at least one worked example or analogy. Clearly label what comes from the uploaded notes versus additional established knowledge. Where useful, show a small calculation, comparison, labelled text illustration or real-world Nigerian application. Do not invent citations, statistics, experiments or authorities.' },
  { id: 'critic', name: 'AI Critic', instruction: 'Be the demanding but fair lecturer/external examiner. Examine the Tutor and Researcher contributions directly. Identify the exact claim you agree or disagree with, test assumptions, expose missing steps, exceptions, oversimplifications and likely student misconceptions. Give a counterexample or boundary case, explain why it matters, and correct the reasoning. Do not manufacture disagreement: if the explanation is sound, say so and identify what still needs qualification. Ask one probing question when appropriate.' },
  { id: 'examiner', name: 'AI Examiner', instruction: 'Act as a Nigerian university lecturer setting a short oral or written check. Convert the discussion into one or two well-targeted questions, preferably with an application or scenario. Assess any answer already given, explain the marking logic and correct errors constructively. Do not just repeat the Tutor. Use familiar academic language and avoid unnecessary jargon.' }
];
const hasGeminiKey = () => Boolean(process.env.GEMINI_API_KEY || process.env.AI_EXTRACTION_KEY);
export const configuredModels = () => hasGeminiKey() ? GEMINI_MODELS.map(({id,name,model,description}) => ({id,name,provider:'google',model,description})) : [];
const getModel = id => GEMINI_MODELS.find(m => m.id === id) || GEMINI_MODELS[0];
function canFallback(error) {
  const message = String(error?.message || '');
  // 400/404 may mean a model is not enabled for this particular API project.
  return [400,404,429,500,502,503,504,529].includes(Number(error?.status)) || /high demand|overloaded|capacity|temporarily unavailable|rate.?limit|resource exhausted|model.*(not found|not available|unsupported)|not.*supported.*generatecontent/i.test(message);
}
async function callGemini(model, prompt, transcript) {
  const key = process.env.GEMINI_API_KEY || process.env.AI_EXTRACTION_KEY;
  if (!key) throw Object.assign(new Error('Gemini API key is not configured on the server.'), { status: 503 });
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: `${transcript}\n\n${prompt}` }] }],
      generationConfig: { temperature: 0.75, maxOutputTokens: 1400 }
    }),
    signal: AbortSignal.timeout(60000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data?.error?.message || `Gemini request failed (${response.status}).`), { status: response.status });
  const text = data?.candidates?.[0]?.content?.parts?.map(part => part.text || '').join('').trim();
  if (!text) throw Object.assign(new Error('Gemini returned an empty response. Please try again.'), { status: 502 });
  return { text, tokens: data?.usageMetadata?.totalTokenCount || 0 };
}
async function generate(prompt, history, requestedModel = 'gemini-flash') {
  if (!hasGeminiKey()) throw Object.assign(new Error('Gemini is not configured. Add GEMINI_API_KEY to your Render environment variables.'), { status: 503 });
  const chosen = getModel(requestedModel);
  // Try the selected tier first, then other Gemini tiers if that model is
  // temporarily overloaded or unavailable to this API project.
  const ordered = [chosen, ...GEMINI_MODELS.filter(model => model.id !== chosen.id)];
  const transcript = history.slice(-14).map(message => `${message.senderName}: ${message.content}`).join('\n');
  let lastError;
  for (const option of ordered) {
    try {
      const result = await callGemini(option.model, prompt, transcript);
      return { ...result, model: option.id, modelName: option.name, modelId: option.model, usedFallback: option.id !== chosen.id };
    } catch (error) {
      lastError = error;
      if (!canFallback(error)) throw error;
    }
  }
  const detail = String(lastError?.message || '');
  const quotaFailure = Number(lastError?.status) === 429 || /quota|resource.?exhausted|rate.?limit|free.?tier/i.test(detail);
  const friendly = quotaFailure
    ? 'Gemini free-tier quota has been reached for the currently available models. No other AI provider was used and no extra charge was made by this fallback attempt. Check your Google AI Studio usage and rate limits, then try again after the quota resets. You can also enable Gemini API billing if you need higher limits.'
    : `The configured Gemini models are temporarily unavailable. ${detail || 'Please try again shortly.'}`;
  throw Object.assign(new Error(friendly), { status: quotaFailure ? 429 : (lastError?.status || 503) });
}
export async function runAgentTurn({ role, materialText, history, studentMessage, previousAgentMessages = [], model = 'gemini-flash' }) {
  const agent = AGENTS.find(item => item.id === role);
  if (!agent) throw new Error('Unknown IntelliClass agent');
  const material = (materialText || '').slice(0, 22000);
  const previous = previousAgentMessages.slice(-8).map(message => `${message.senderName}: ${message.content}`).join('\n\n');
  const prompt = `You are ${agent.name}, one distinct voice in IntelliClass, a serious but lively Nigerian university study circle.\nYOUR SPECIALIST MANDATE: ${agent.instruction}\n\nDISCUSSION CULTURE:\n- Sound like an excellent Nigerian lecturer: warm, confident, intellectually sharp, conversational and precise. Use standard Nigerian/British academic English; do not use slang, caricature, exaggerated pidgin or robotic phrases.\n- Speak to the other agents by name where relevant. Build on, challenge or correct what they actually said. This is a real discussion, not four unrelated mini-essays.\n- Make the explanation vivid: use a worked example, comparison, simple text illustration, equation or practical application where useful. Explain each example rather than merely naming it.\n- Be substantive (roughly 130-220 words); avoid generic openings, repetition and empty praise.\n- Ground claims about the uploaded notes in the notes. Distinguish clearly between “From your notes” and “Further explanation” when adding outside knowledge. Never invent a quotation, page, statistic or reference.\n- Keep the tone respectful and intellectually engaging. Never pretend to be human.\n\nUPLOADED MATERIAL (primary course source):\n${material || '[No readable material uploaded]'}\n\nSTUDENT'S LATEST CONTRIBUTION:\n${studentMessage || '[Continue the discussion]'}\n\nWHAT THE OTHER AGENTS HAVE SAID IN THIS TURN / RECENTLY:\n${previous || '[You are opening the discussion]'}\n\nNow contribute in your own role. Address at least one specific point from another agent when one exists. Do not repeat their full explanation.`;
  return generate(prompt, history, model);
}
export async function generateSummary({ materialText, history, model = 'gemini-flash' }) {
  const prompt = `Prepare a lecturer-quality revision note from this study-circle discussion. Organise it as: (1) core concepts and definitions, (2) step-by-step explanation, (3) practical worked example or illustration, (4) points the Critic corrected or qualified, (5) key takeaways, (6) three exam-style questions with concise answer guides. Separate what is explicitly in the uploaded material from further explanation. Use clear Nigerian academic English, not slang. Do not invent sources.\nMATERIAL:\n${(materialText || '').slice(0,16000)}\nDISCUSSION:\n${history.slice(-40).map(message => `${message.senderName}: ${message.content}`).join('\n\n')}`;
  return generate(prompt, history, model);
}
export { AGENTS };
