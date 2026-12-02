# IntelliClass production backend module for ExamCompass

This is an additive module designed against the supplied ExamCompass backend snapshot (ES modules, Express 4, Mongoose 8, JWT `middleware/auth.js`, existing Socket.IO instance, Gemini API configuration).

## Included
- Three isolated Mongoose models: rooms, materials and messages.
- Authenticated REST routes under `/api/intelliclass`.
- PDF, DOCX, TXT and Markdown extraction (PDF/DOCX use dependencies already present in the supplied `package.json`).
- Four role-configured Gemini agents, orchestrated in sequence with shared discussion context.
- Persistent student and agent messages; room ownership checks; file-size and AI request limits.
- Socket.IO event emission for new messages, agent thinking and material readiness.

## 1. Copy files
Copy the included `models/`, `routes/` and `services/` directories into the matching directories in the ExamCompass backend. Do not overwrite existing files.

## 2. Mount the route
In `index.js`, add this import with the other imports:

```js
import intelliClassRoutes from './routes/intelliClass.js';
```

After the existing JSON/urlencoded middleware and before `server.listen(...)`, mount it:

```js
app.use('/api/intelliclass', intelliClassRoutes);
```

The supplied backend already calls `app.set('io', io)` after creating Socket.IO, so the module can emit events through the existing instance. Do not create a second Socket.IO server.

## 3. Environment configuration
Add these to the hosting provider's environment settings (never commit real secrets):

```env
GEMINI_API_KEY=your_gemini_api_key
INTELLICLASS_GEMINI_MODEL=gemini-2.5-flash
INTELLICLASS_MAX_FILE_MB=20
INTELLICLASS_MAX_TEXT_CHARS=500000
INTELLICLASS_AI_RATE_LIMIT=8
```

The module also accepts the existing `AI_EXTRACTION_KEY` as a fallback for Gemini, but `GEMINI_API_KEY` is preferred. The model name is configurable because provider model availability can change.

## 4. Socket.IO client events
After the authenticated Socket.IO connection is established, the client may subscribe to a room channel:

```js
socket.emit('join', { room: `intelliclass:${roomId}` });
socket.on('intelliclass:message', message => { /* append message */ });
socket.on('intelliclass:agent-thinking', event => { /* show agent typing */ });
socket.on('intelliclass:material-ready', event => { /* update material list */ });
```

**Important security hardening before enabling client subscriptions:** the current ExamCompass generic Socket.IO `join` handler accepts arbitrary room strings. Do not expose the IntelliClass channel to clients until that handler has been changed to verify the authenticated socket user owns or has membership in the requested IntelliClass room. REST routes independently enforce room ownership, but Socket.IO subscription authorization must also be enforced. The module emits server-side events; it deliberately does not add an insecure join handler.

## 5. API
All endpoints require the existing ExamCompass JWT authentication middleware. Send `Authorization: Bearer <token>`.

- `GET /api/intelliclass/agents` — agent catalogue
- `POST /api/intelliclass/rooms` — `{ "title": "Organic Chemistry" }`
- `GET /api/intelliclass/rooms` — list current user's active rooms
- `GET /api/intelliclass/rooms/:roomId` — room, messages and material metadata
- `POST /api/intelliclass/rooms/:roomId/materials` — multipart form field `file`
- `POST /api/intelliclass/rooms/:roomId/messages` — `{ "content": "Explain this concept", "agents": ["tutor", "researcher", "critic"] }`; omit `agents` to use room default (3 agents)
- `POST /api/intelliclass/rooms/:roomId/summary` — generate and save a discussion summary
- `DELETE /api/intelliclass/rooms/:roomId` — archive room

Example request order: create room → upload material → post a message. The agents use the latest uploaded material for grounding. If a room has no material, they can still respond but cannot cite document content.

## 6. Production notes / limitations to resolve before public launch
- This first production backend release supports text-based PDF, DOCX, TXT and MD. Scanned PDFs require OCR and currently return a clear extraction error; add OCR as a separately capacity-limited worker if needed.
- PPTX, images, audio, voice conversation and multi-provider routing are not included in this backend package yet.
- The PDF parser's text extraction does not guarantee exact original page mapping. Current chunks are sequential text segments, not authoritative PDF page numbers. Do not display chunk numbers as PDF page citations.
- The API runs agent calls sequentially in the HTTP request. For long discussions or high traffic, move orchestration to a background job/queue and stream incremental updates. Add per-user credit/billing enforcement before offering paid usage.
- Add malware scanning, storage retention/deletion policy, per-school quotas, audit logging and privacy/consent notices before broad student deployment.
- Run tests in staging with a non-production database and a restricted Gemini key before deployment.

## 7. Smoke test
1. Start the existing backend with its normal environment and MongoDB connection.
2. Confirm `GET /api/intelliclass/agents` returns 200 with a valid JWT.
3. Create a room, upload a small text-based PDF or DOCX, and send a message.
4. Confirm the student message and agent messages persist in MongoDB and can be fetched from the room endpoint.
5. Test missing/invalid JWT, another user's room ID, unsupported file type, oversized file and missing Gemini key.
