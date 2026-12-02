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
async function callGemini(model, prompt, transcript, visualParts = []) {
  const key = process.env.GEMINI_API_KEY || process.env.AI_EXTRACTION_KEY;
  if (!key) throw Object.assign(new Error('Gemini API key is not configured on the server.'), { status: 503 });
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: `${transcript}\n\n${prompt}` }, ...visualParts.map(item => ({ inline_data: { mime_type: item.mimeType, data: item.data } }))] }],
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
async function generate(prompt, history, requestedModel = 'gemini-flash', visualParts = []) {
  if (!hasGeminiKey()) throw Object.assign(new Error('Gemini is not configured. Add GEMINI_API_KEY to your Render environment variables.'), { status: 503 });
  const chosen = getModel(requestedModel);
  // Try the selected tier first, then other Gemini tiers if that model is
  // temporarily overloaded or unavailable to this API project.
  const ordered = [chosen, ...GEMINI_MODELS.filter(model => model.id !== chosen.id)];
  const transcript = history.slice(-14).map(message => `${message.senderName}: ${message.content}`).join('\n');
  let lastError;
  for (const option of ordered) {
    try {
      const result = await callGemini(option.model, prompt, transcript, visualParts);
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
export async function runAgentTurn({ role, materialText, history, studentMessage, previousAgentMessages = [], model = 'gemini-flash', visualParts = [] }) {
  const agent = AGENTS.find(item => item.id === role);
  if (!agent) throw new Error('Unknown IntelliClass agent');
  const material = (materialText || '').slice(0, 42000);
  const previous = previousAgentMessages.slice(-8).map(message => `${message.senderName}: ${message.content}`).join('\n\n');
  const prompt = `You are ${agent.name}, one member of a lively Nigerian university study group.
YOUR ROLE: ${agent.instruction}

HOW TO SPEAK:
- Use simple, natural, friendly Nigerian/British English. Sound like a helpful lecturer talking to students, not a textbook.
- Prefer short sentences and familiar words. Explain difficult words the first time. Avoid unnecessary big grammar, long introductions and robotic phrases.
- Be clear, accurate and specific. Give useful detail, not filler. Usually write 90-160 words unless the topic needs more.
- Keep important course keywords and technical terms exactly as they appear in the uploaded material. Do not replace them with vague synonyms. Explain relevant keywords in plain language and connect them to the notes.
- Use examples, small calculations, comparisons, simple text diagrams or Nigerian everyday situations when useful. Explain what the example shows.
- Separate “From your material” from “Extra explanation” when adding facts not stated in the notes. Never invent quotes, page numbers, experiments, statistics or sources.
- Refer to another agent's actual point when relevant. Agree, add to it, question it or correct it. Do not repeat the whole discussion.
- Be warm, respectful and curious. No forced pidgin, slang or caricature.

SPECIAL ROLE INSTRUCTIONS:
${agent.instruction}

UPLOADED COURSE MATERIAL (main source; preserve its key terms):
${material || '[No text extracted. Use the attached visual material if present.]'}

STUDENT'S LATEST MESSAGE:
${studentMessage || '[Continue the discussion]'}

WHAT THE OTHER AGENTS HAVE SAID:
${previous || '[You are opening the discussion]'}

VISUAL MATERIAL:
If images, diagrams, charts, handwritten notes, slide pictures or PDF pages are attached, inspect them carefully. Read visible text and labels. Describe what is actually visible before explaining it. If unclear, say so instead of guessing.

Now make your own useful contribution. Teach or challenge something specific. Include the relevant course keywords and at least one clear example or illustration when appropriate.`;
  return generate(prompt, history, model, visualParts);
}
/** Generate a concise, student-friendly study summary from the uploaded notes and discussion. */
export async function generateSummary({ materialText = '', history = [], model = 'gemini-flash', visualParts = [] } = {}) {
  const prompt = `You are IntelliClass, preparing a useful revision summary for a university student.

Write in clear, friendly, simple English. Keep every important technical keyword and course term from the supplied notes exactly as written, then explain each in plain language. Do not use unnecessary big grammar. Organise the summary with these headings:
1. Main ideas
2. Important keywords and simple meanings
3. Step-by-step explanations
4. Worked examples or practical illustrations
5. Common mistakes or points to watch
6. Quick revision questions

Base the summary mainly on the uploaded material. Clearly label any extra explanation that is not explicitly in the notes. Do not invent facts, page numbers, citations or details that are not supported. If the material does not contain enough information for a section, say so briefly. Make the result rich but easy to revise.

UPLOADED MATERIAL:
${String(materialText).slice(0, 42000)}

RECENT STUDY DISCUSSION:
${history.slice(-30).map(message => `${message.senderName || message.senderType || 'Participant'}: ${message.content || ''}`).join('\n\n').slice(0, 18000)}`;
  return generate(prompt, history, model, visualParts);
}

export { AGENTS };
