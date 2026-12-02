const AGENTS = [
  { id: 'tutor', name: 'AI Tutor', instruction: 'Teach the concept clearly in accessible language. Build understanding step by step.' },
  { id: 'researcher', name: 'AI Researcher', instruction: 'Add deeper context, connections and carefully qualified examples. Distinguish material facts from outside context.' },
  { id: 'critic', name: 'AI Critic', instruction: 'Check reasoning, identify ambiguity or misconceptions, and respectfully challenge previous points.' },
  { id: 'examiner', name: 'AI Examiner', instruction: 'Check learning with a focused question or assess the student response. Do not over-quiz.' }
];
const MODEL = process.env.INTELLICLASS_GEMINI_MODEL || 'gemini-2.5-flash';
const API_KEY = process.env.GEMINI_API_KEY || process.env.AI_EXTRACTION_KEY;

async function generate(prompt, history, model = MODEL) {
  if (!API_KEY) throw Object.assign(new Error('Gemini is not configured. Add GEMINI_API_KEY to the server environment.'), { status: 503 });
  const transcript = history.slice(-12).map(m => `${m.senderName}: ${m.content}`).join('\n');
  const contents = [{ role: 'user', parts: [{ text: `${transcript ? `RECENT ROOM TRANSCRIPT:\n${transcript}\n\n` : ''}${prompt}` }] }];
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${API_KEY}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ contents, generationConfig: { temperature: 0.65, maxOutputTokens: 700 } }), signal: AbortSignal.timeout(45000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data?.error?.message || `Gemini request failed (${response.status})`), { status: 502 });
  const text = data?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('').trim();
  if (!text) throw Object.assign(new Error('The AI returned an empty response. Please try again.'), { status: 502 });
  return { text, model, tokens: data?.usageMetadata?.totalTokenCount || 0 };
}

export async function runAgentTurn({ role, materialText, history, studentMessage, previousAgentMessages = [], model }) {
  const agent = AGENTS.find(a => a.id === role);
  if (!agent) throw new Error('Unknown IntelliClass agent');
  const material = (materialText || '').slice(0, 18000);
  const previous = previousAgentMessages.map(m => `${m.senderName}: ${m.content}`).join('\n');
  const prompt = `You are ${agent.name}, one participant in IntelliClass, a collaborative study group.\nROLE: ${agent.instruction}\n\nGROUNDING RULES:\n- Treat the student's uploaded material as the primary source.\n- Never invent quotations, page numbers or claims about the document.\n- If the material does not support a point, say so clearly.\n- Be concise (about 80-150 words), natural and conversational.\n- Respond to the student and/or the other agents; do not merely repeat them.\n- Do not pretend to be a human.\n\nUPLOADED MATERIAL EXCERPT:\n${material || '[No material text available]'}\n\nLATEST STUDENT CONTRIBUTION:\n${studentMessage || '[Continue the group discussion]'}\n\nRECENT AGENT CONTRIBUTIONS:\n${previous || '[You are opening this discussion]'}\n\nWrite only your message for the group chat.`;
  return generate(prompt, history, model);
}
export async function generateSummary({ materialText, history, model }) {
  const prompt = `Create a useful student-facing study summary from this discussion. Include: concepts covered, accurate takeaways, unresolved questions, and 3 revision questions. Separate claims supported by the uploaded material from additional explanation.\nMATERIAL:\n${(materialText || '').slice(0,12000)}\nDISCUSSION:\n${history.slice(-30).map(m => `${m.senderName}: ${m.content}`).join('\n')}`;
  return generate(prompt, [], model);
}
export { AGENTS };
