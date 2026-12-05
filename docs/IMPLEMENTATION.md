# ShopFloor Saathi — Implementation Spec (for Claude Code)

> Real-time, voice-to-voice maintenance agent for Indian factory floors.
> Hackathon: *Build with Google Gemini: Voice & Conversational AI Challenge* — PS 01 "Voice-Powered Enterprise Knowledge & Decision Agent".
> Team: Shanti · Lead: Abhimanyu Kumar
> Budget: **USD 100 of Google Cloud credit, total.** Every design choice below respects that.

---

## 0. How Claude Code should use this document

1. **Work phase by phase** (Section 8 onward). Do not start a phase until the previous phase's *acceptance criteria* pass. Each phase ends with a commit.
2. **Verify API names before coding against them.** Gemini SDK field names, enums and model IDs change. Before writing Live API, ephemeral token or embedding code, open the docs listed in Section 17 and check the installed `@google/genai` version's TypeScript types (`node_modules/@google/genai/dist/*.d.ts`). The code here is a **sketch**; the types win.
3. **Never spend cloud money silently.** Ask the developer before: creating Cloud SQL, deploying to Cloud Run, running ingestion over more than 5 PDFs, or running the full eval suite against the Live API.
4. **Keep model IDs in env vars**, never hard-coded.
5. **Prefer boring, testable code.** Unit-test retrieval, tool handlers and the pending-action protocol without calling Gemini.
6. When something in this spec is ambiguous, pick the simplest option that still satisfies the hackathon demo requirements (Section 1.3) and note the decision in `docs/DECISIONS.md`.

Suggested repo layout for this file: save it as `docs/IMPLEMENTATION.md`, and create a short root `CLAUDE.md` that says "Read docs/IMPLEMENTATION.md before working; follow the current phase."

---

## 1. Product summary

### 1.1 Problem
Maintenance technicians and machine operators in Tier-1/Tier-2 auto-component plants lose time when a machine stops: OEM manuals are long English PDFs, breakdown history is in terse tickets, and real fixes live in senior technicians' heads and WhatsApp chats. Workers think in Hindi, Tamil, Kannada, Marathi or Hinglish, have busy or gloved hands, work in loud places, and can't stop to type. After finding an answer they must switch systems to raise a work order or check spares.

### 1.2 Solution
A voice agent the worker talks to at the machine. It:
- understands code-switched speech in noise, and tolerates interruptions (barge-in);
- retrieves from manuals + past tickets + shift chats + SOPs, **across languages**;
- answers in the worker's language and **cites sources**;
- **acts** in (mocked) plant systems — work orders, spare reservations, NCRs, LOTO permits — only after a **spoken read-back and confirmation**;
- captures the worker's spoken fix into the knowledge base (bonus requirement).

### 1.3 Hackathon demo must show (non-negotiable)
| # | Requirement | How we show it |
|---|---|---|
| R1 | Live voice, natural turn-taking, ≥1 interruption | Worker cuts in mid-answer; agent stops and adapts |
| R2 | Non-English or code-switched speech, ideally with background noise | Hinglish + Tamil, machine noise playing |
| R3 | Grounded response showing understanding + linked org knowledge | Spoken citations + control room shows retrieved snippets |
| R4 | ≥1 real backend action (mock OK) | Work order / reservation / NCR written to Postgres |
| R5 | Visible response latency | Latency bar on control room (last turn, p50, p95) |
| Bonus | Spoken knowledge captured into KB | Flow 9 + supervisor review page |

### 1.4 The 10 flows
1. Breakdown troubleshooting → work order
2. Spare part check → reservation or purchase request
3. Setup guide → changeover log
4. PM checklist → step readings → close PM / follow-up WO
5. Safety & LOTO → step-by-step confirmation → permit
6. Quality defect → NCR + batch hold
7. Shift handover → summary → reassign
8. Escalation → expert with context
9. Fix capture → knowledge entry pending review
10. Machine history → summary + repeat-failure flag

**Core demo = flows 1, 2, 9 (+5 for safety).** Build those to production quality first.

---

## 2. Hard constraints

- **Budget:** USD 100 Google Cloud credit for everything (Gemini usage + hosting). See Section 3.
- **Stack (fixed by developer):** React + Vite (frontend), Express.js (backend), PostgreSQL + pgvector (DB + vectors). TypeScript everywhere.
- **Voice model:** Gemini Live API, model from env `GEMINI_LIVE_MODEL` (default `gemini-3.8-live`).
- **No real plant systems.** CMMS, inventory, QMS, EHS are mock schemas in our Postgres.
- **Languages to test:** Hindi, Hinglish, Tamil, English; Kannada and Marathi best-effort.
- **One to two developers, ~15 working days.**

---

## 3. Budget plan and cost guardrails

### 3.1 Known prices (verify on the pricing page before relying on them)
Gemini 3.8 Live, paid tier list prices (Google AI pricing page, Nov 2026):
- input audio **$0.005 / min** (or $3.00 / 1M tokens)
- output audio **$0.018 / min** (or $12.00 / 1M tokens)
- input text $0.75 / 1M tokens, output text $4.50 / 1M tokens

Rule of thumb: one minute of two-way conversation ≈ $0.01–0.03, plus context re-processing. Assume **~$1.50 per hour of live talking** for planning.

### 3.2 Allocation (plan, not a quote)
| Item | Budget | Notes |
|---|---|---|
| Gemini Live — development | $35 | ~20 hours of live talk |
| Gemini Live — eval + demo rehearsals + final recording | $20 | |
| Gemini Flash (ingestion) + embeddings | $5 | a few manuals; embeddings are cheap |
| Cloud SQL for PostgreSQL (hosted demo only, last ~7 days) | $15 | smallest shared-core; check the pricing calculator |
| Cloud Run + Artifact Registry + Cloud Storage + Secret Manager | $5 | likely mostly free-tier; verify |
| Buffer | $20 | do not plan to spend it |

**Before Phase 1:** confirm in Cloud Billing that the credits apply to Gemini API usage on the project (Gemini API key created in a project linked to the credited billing account). If they do not, tell the developer immediately.

### 3.3 Guardrails Claude Code must implement
1. **Develop locally.** Postgres runs in Docker locally (free). Cloud SQL is created only in Phase 7.
2. **Budget alerts:** create a Cloud Billing budget of $100 with alerts at 25/50/75/90% (Phase 0). Budgets alert; they do not cap. Remind the developer.
3. **App-level Live API cap:** the backend tracks session minutes per day in `ops.live_usage` and refuses new tokens when `DAILY_LIVE_MINUTES_CAP` (default 60) is reached. Show remaining minutes on the dashboard.
4. **Stream audio only while the mic is active.** Mute = stop sending chunks. Close the Live session after `IDLE_SESSION_TIMEOUT_S` (default 90) of no user speech.
5. **Push-to-talk dev mode** (`VITE_PTT_DEFAULT=true` in dev) so idle room noise isn't billed.
6. **Test tools and retrieval without Gemini.** Unit/integration tests call handlers directly. A `scripts/text-harness.ts` can drive the tool layer with canned function calls.
7. **Ingestion and embeddings are cached:** hash each chunk; never re-embed unchanged text.
8. **Phase 7 teardown commands** must be in `infra/teardown.sh` (delete Cloud SQL, Cloud Run services, buckets).

---

## 4. Architecture

```
┌────────────────────────────┐   16 kHz PCM audio   ┌─────────────────────────────┐
│ React + Vite PWA           │ ───────────────────▶ │ Gemini Live API             │
│ (technician / control room │ ◀─────────────────── │ model: gemini-3.8-live      │
│  / review)                 │  24 kHz audio,       │ VAD, barge-in, transcripts, │
│                            │  transcripts,        │ function calling            │
│                            │  tool calls          └─────────────────────────────┘
│                            │
│  POST /api/session ────────┼──┐  (ephemeral token, system prompt, tools locked server-side)
│  POST /api/tools/:name ────┼──┤  (every tool call the model makes)
│  Socket.IO ◀───────────────┼──┤  (live events for control room)
└────────────────────────────┘  │
                                ▼
┌───────────────────────────────────────────────────────────────────────────┐
│ Express.js API (Node 20+, TypeScript) — Cloud Run in prod                 │
│  session/      token minting, prompt builder, usage cap                   │
│  tools/        27 tools: zod schema + handler each; pending-action store  │
│  retrieval/    hybrid search (pgvector + full-text + RRF), alarm lookup   │
│  systems/      mock CMMS, inventory, QMS, EHS, ops                         │
│  realtime/     Socket.IO events                                            │
└───────────────────────────────────────────────────────────────────────────┘
                                │ SQL
                                ▼
┌──────────────────────────────┐   ┌───────────────────────────┐
│ PostgreSQL 16 + pgvector     │◀──│ scripts/ingest (Node)     │◀── data/ (PDF manuals, tickets,
│ schemas: kb, cmms, inv, qms, │   │ unpdf + Gemini Flash +    │     chats, SOPs, OPLs)
│ ehs, ops                     │   │ gemini-embedding-001      │
└──────────────────────────────┘   └───────────────────────────┘
```

### 4.1 One turn, end to end
1. Worker speaks → browser streams 16 kHz PCM chunks to Gemini Live (direct WebSocket, ephemeral token).
2. Gemini detects end of speech; emits tool calls (e.g. `lookup_alarm`, `search_knowledge`).
3. Browser forwards each call to `POST /api/tools/:name` → Express validates with zod → handler → JSON result (+ Socket.IO event).
4. Browser sends results via `sendToolResponse`; Gemini speaks the answer in the worker's language; transcripts + source chips render.
5. Actions: `prepare_*` tool stores a pending action and returns a summary → agent reads back → worker says yes → `confirm_action` → handler commits → audit log → control room updates.

### 4.2 Fallback architecture (only if direct browser→Gemini fails)
If ephemeral tokens or browser WebSockets cause blocking problems, switch to a **server proxy**: browser ⇄ Express (`ws`) ⇄ Gemini Live (server API key). Tool calls are then executed server-side directly. Keep the client audio code identical; only the transport changes. Record the switch in `docs/DECISIONS.md`.

---

## 5. Tech stack and environment

| Layer | Choice |
|---|---|
| Monorepo | npm workspaces: `apps/web`, `apps/api`, `packages/shared`, `scripts/*` |
| Frontend | React 18 + Vite + TypeScript, React Router, `vite-plugin-pwa`, Tailwind CSS (optional, for speed), `socket.io-client` |
| Audio | Web Audio API: `AudioWorklet` for capture; `AudioBufferSourceNode` scheduling for playback |
| Live SDK | `@google/genai` (browser build) — `ai.live.connect` |
| Backend | Node 20+, Express 4/5, TypeScript, `zod`, `zod-to-json-schema`, `socket.io`, `pino` logging, `helmet`, `cors` |
| DB | PostgreSQL 16 + pgvector (Docker image `pgvector/pgvector:pg16`) |
| DB access | `pg` + Drizzle ORM (schema + migrations); raw SQL for hybrid search |
| Embeddings | `gemini-embedding-001`, 768 dims (normalise vectors when using < 3072 dims) |
| Ingestion | `unpdf` (pdf.js) for text; Gemini Flash (`GEMINI_FLASH_MODEL`) for tables/diagrams |
| Tests | Vitest (unit), Supertest (API), Playwright (optional smoke) |
| Deploy | Cloud Run (API serves the built web app as static files), Cloud SQL, Cloud Storage, Secret Manager, Artifact Registry |

### 5.1 `.env.example` (root)
```bash
# --- Gemini ---
GEMINI_API_KEY=                      # server only. Never sent to the browser.
GEMINI_LIVE_MODEL=gemini-3.8-live
GEMINI_FLASH_MODEL=gemini-3.8-flash  # verify current Flash model id
GEMINI_EMBED_MODEL=gemini-embedding-001
EMBED_DIM=768
LIVE_VOICE_NAME=                     # optional; pick a prebuilt voice from docs
# --- Cost guardrails ---
DAILY_LIVE_MINUTES_CAP=60
IDLE_SESSION_TIMEOUT_S=90
# --- Server ---
PORT=8080
DATABASE_URL=postgres://saathi:saathi@localhost:5432/saathi
CORS_ORIGIN=http://localhost:5173
PENDING_ACTION_TTL_S=120
RETRIEVAL_MIN_SCORE=0.015            # RRF score threshold; tune in Phase 2
# --- GCP (Phase 7) ---
GCP_PROJECT_ID=
GCP_REGION=asia-south1               # Mumbai; check Live API latency from here vs us-central1
GCS_BUCKET=
# --- Web (Vite) ---
VITE_API_BASE=http://localhost:8080
VITE_PTT_DEFAULT=true
```

---

## 6. Repository structure

```
shopfloor-saathi/
  CLAUDE.md                       short pointer to docs/IMPLEMENTATION.md
  docs/IMPLEMENTATION.md          this file
  docs/DECISIONS.md               decisions log
  docker-compose.yml              postgres (pgvector)
  package.json                    npm workspaces
  apps/
    web/
      index.html
      vite.config.ts
      src/
        main.tsx, App.tsx, routes.tsx
        pages/Technician.tsx      mic, captions, sources, confirm card
        pages/ControlRoom.tsx     transcript, timeline, systems, latency
        pages/Review.tsx          approve captured fixes, repeat failures
        live/session.ts           Live API connection, reconnect, resumption
        live/capture-worklet.ts   AudioWorkletProcessor: float32 -> int16 PCM
        live/mic.ts               getUserMedia + worklet wiring + PTT
        live/player.ts            24 kHz playback queue + flush on interrupt
        live/latency.ts           per-turn latency measurement
        tools/router.ts           toolCall -> POST /api/tools/:name -> sendToolResponse
        realtime/socket.ts        socket.io client
        components/...            SourceChip, ConfirmCard, LatencyBar, StateRing
    api/
      src/
        index.ts                  express app, socket.io, static web build in prod
        config.ts                 env parsing with zod
        db/schema.ts              drizzle schema
        db/migrations/            SQL migrations (incl. pgvector extension)
        db/client.ts
        routes/session.ts         POST /api/session
        routes/tools.ts           POST /api/tools/:name
        routes/admin.ts           review endpoints, metrics, usage
        prompts/system.ts         builds system instruction from prompts/*.md
        tools/registry.ts         defineTool(), declarations export
        tools/*.ts                one file per tool
        tools/pending.ts          pending-action store + confirm/cancel
        retrieval/hybrid.ts       hybrid search + RRF
        retrieval/embed.ts        embedding client with cache
        retrieval/alarm.ts
        systems/cmms.ts inv.ts qms.ts ehs.ts ops.ts
        realtime/events.ts        typed socket events
        usage/liveUsage.ts        daily minutes cap
      test/
  packages/shared/src/
    tools.ts                      tool names, arg/result types
    events.ts                     socket event payload types
  prompts/
    system.md                     base persona, language, safety rules
    flows/01-troubleshoot.md ... 10-history.md
  scripts/
    ingest/index.ts               PDFs + text sources -> chunks + embeddings
    ingest/extract-tables.ts      Gemini Flash alarm/parts table extraction
    seed/index.ts                 seed all mock systems from data/seed/*.json
    make-manuals/index.ts         render synthetic manuals (markdown -> PDF)
    text-harness.ts               drive tools with canned function calls (no Live API)
  data/
    manuals/*.md -> *.pdf         synthetic OEM manuals
    tickets/tickets.json
    chats/*.txt                   WhatsApp-style exports (Hinglish, Tamil)
    opls/*.md  sops/*.md
    seed/*.json                   machines, users, parts, stock, pm, specs, ...
  eval/
    questions.csv                 50 questions: id, lang, text, expected_answer, expected_source
    audio/clean/*.wav  audio/noisy/*.wav
    run-eval.ts
  infra/
    Dockerfile
    deploy.sh  teardown.sh  budget.md
```

---

## 7. Coding conventions
- TypeScript `strict: true` everywhere. ESM modules.
- Shared types live in `packages/shared`; both apps import them.
- Every tool handler is a pure-ish async function `(args, ctx) => result` with `ctx = { db, sessionId, userId, role, emit }`. No Express objects inside handlers.
- All tool results are **small JSON** (< 2 KB): snippets truncated to 120 words; lists capped at 5–8 items.
- Every tool call is written to `ops.audit_log` with latency.
- Log with `pino`; never log audio or API keys.

---

## 8. Phase 0 — Setup (Day 1)

### Tasks
1. Init monorepo (npm workspaces), TypeScript configs, ESLint + Prettier, Vitest.
2. `docker-compose.yml`:
   ```yaml
   services:
     db:
       image: pgvector/pgvector:pg16
       environment: { POSTGRES_USER: saathi, POSTGRES_PASSWORD: saathi, POSTGRES_DB: saathi }
       ports: ["5432:5432"]
       volumes: ["pgdata:/var/lib/postgresql/data"]
   volumes: { pgdata: {} }
   ```
3. Express skeleton with `/healthz`; Vite skeleton with routes `/`, `/control-room`, `/review`.
4. **GCP setup (developer runs; Claude Code prints the commands):**
   ```bash
   gcloud projects create <id> && gcloud config set project <id>
   gcloud billing projects link <id> --billing-account=<ACCOUNT_ID>
   gcloud services enable run.googleapis.com sqladmin.googleapis.com storage.googleapis.com \
     secretmanager.googleapis.com artifactregistry.googleapis.com cloudbuild.googleapis.com \
     generativelanguage.googleapis.com
   # Budget with alerts (adjust amount/currency to the credit account)
   gcloud billing budgets create --billing-account=<ACCOUNT_ID> --display-name="saathi-100" \
     --budget-amount=100USD --threshold-rule=percent=0.25 --threshold-rule=percent=0.5 \
     --threshold-rule=percent=0.75 --threshold-rule=percent=0.9
   ```
   Create the Gemini API key in Google AI Studio **inside this project**; confirm billing shows it uses the credited account.
5. `scripts/smoke-live.ts`: open a `GEMINI_LIVE_MODEL` session from Node with the server key, send one text turn, log the first server message, close. (Costs cents.) Optionally try the Vertex AI endpoint too; if Vertex rejects the model (error 1008 / not found), stay on the Gemini API and log it in DECISIONS.md.

### Acceptance
- `docker compose up -d` + `npm run dev` runs both apps; `/healthz` OK.
- `smoke-live.ts` prints a model response.
- Budget alerts exist.

---

## 9. Phase 1 — Voice loop (Days 2–3)

### 9.1 Backend: `POST /api/session`
Request: `{ machineId?: string, userId: string, lang?: 'auto'|'hi'|'ta'|'kn'|'mr'|'en' }`
Steps:
1. Check `ops.live_usage` for today; if minutes ≥ cap → 429 `{ error: 'daily_cap_reached' }`.
2. Load machine context (model, line, open work orders) if `machineId`.
3. Build `systemInstruction` from `prompts/system.md` + flow sections + machine context (Section 14).
4. Build tool declarations from the registry (Section 10.2).
5. Mint an **ephemeral token** with the Gemini SDK (`ai.authTokens.create`), `uses: 1`, short `expireTime` (~30 min) and `newSessionExpireTime` (~1 min), and `liveConnectConstraints` locking: model, response modality AUDIO, system instruction, tools, input+output transcription, session resumption, context window compression. **Check the ephemeral tokens doc for the required `apiVersion`.**
6. Create `ops.sessions` row; return `{ token, sessionId, model, expiresAt, remainingMinutes }`.

Sketch (verify against SDK types):
```ts
const ai = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY /*, httpOptions: { apiVersion: '<per docs>' } */ });
const token = await ai.authTokens.create({
  config: {
    uses: 1,
    expireTime: new Date(Date.now() + 30 * 60_000).toISOString(),
    newSessionExpireTime: new Date(Date.now() + 60_000).toISOString(),
    liveConnectConstraints: {
      model: env.GEMINI_LIVE_MODEL,
      config: {
        responseModalities: [Modality.AUDIO],
        systemInstruction: { parts: [{ text: systemPrompt }] },
        tools: [{ functionDeclarations }],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        sessionResumption: {},
        contextWindowCompression: { slidingWindow: {} },
        // speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: env.LIVE_VOICE_NAME } } },
      },
    },
  },
});
return { token: token.name, ... };
```

### 9.2 Frontend: Live session (`live/session.ts`)
- `connect(token)` → `new GoogleGenAI({ apiKey: token, httpOptions: {...per docs} }).live.connect({ model, config, callbacks })`.
- `onmessage(msg)` handles:
  - `msg.serverContent?.modelTurn?.parts[].inlineData` → base64 PCM 24 kHz → `player.enqueue()`; first chunk of a turn → `latency.markFirstAudio()`.
  - `msg.serverContent?.interrupted` → `player.flush()` immediately (this is what makes barge-in feel right).
  - `msg.serverContent?.inputTranscription?.text` / `outputTranscription?.text` → captions + emit to control room.
  - `msg.serverContent?.turnComplete` → close turn in latency tracker.
  - `msg.toolCall?.functionCalls` → `tools/router.ts`.
  - `msg.sessionResumptionUpdate?.newHandle` (when resumable) → store handle.
  - `msg.goAway` → reconnect with stored handle **before** the connection drops (connections last ~10 min).
- Reconnect: request a fresh token from `/api/session` (pass `resumeHandle`), connect with `sessionResumption: { handle }`.
- Report session minutes to backend every 30 s (`POST /api/usage/heartbeat`) and on close.

### 9.3 Audio capture (`live/mic.ts`, `live/capture-worklet.ts`)
- `getUserMedia({ audio: { channelCount: 1, noiseSuppression: true, echoCancellation: true, autoGainControl: true } })`.
- `new AudioContext({ sampleRate: 16000 })` so the browser resamples; if unsupported, resample in the worklet.
- Worklet: accumulate Float32 frames → every ~40 ms (640 samples) convert to Int16 little-endian → `postMessage(ArrayBuffer)`.
- Main thread: base64 → `session.sendRealtimeInput({ audio: { data, mimeType: 'audio/pcm;rate=16000' } })`.
- **Push-to-talk**: when PTT is on, only send while the button is held; on release, optionally send `audioStreamEnd` (check docs) so the model knows the turn ended.
- Mute stops sending entirely (cost guardrail).

### 9.4 Playback (`live/player.ts`)
- `AudioContext({ sampleRate: 24000 })`; decode Int16 → Float32 → `AudioBuffer`; schedule each buffer at `max(ctx.currentTime, nextStartTime)`; keep a set of active sources.
- `flush()`: stop all active sources, reset `nextStartTime`. Called on `interrupted`.

### 9.5 Latency (`live/latency.ts`)
- `voice_latency_ms` = time of first model audio chunk − time of last user audio chunk sent before it (use `activityEnd` if using manual VAD).
- `tool_latency_ms` = response sent − tool call received (client side), also logged server side.
- POST each turn to `/api/metrics/turn` → `ops.turn_metrics`; emit to control room; show last/p50/p95.

### 9.6 Technician page (Phase 1 version)
Machine picker (seeded list), state ring (idle/listening/thinking/speaking), large mic / PTT button, live captions, latency readout, remaining minutes.

### Acceptance
- Talk in Hinglish; hear a reply; captions show both sides.
- Interrupt mid-reply → playback stops within ~200 ms and the model responds to the new input.
- Session survives > 10 minutes via resumption (test once; it costs a little).
- Daily cap blocks new sessions when reached (test with cap = 1).
- p50 voice latency logged and displayed.

---

## 10. Phase 2 — Data and knowledge (Days 4–6)

### 10.1 Database schema (migration `0001_init.sql`)
```sql
CREATE EXTENSION IF NOT EXISTS vector;
CREATE SCHEMA IF NOT EXISTS ops; CREATE SCHEMA IF NOT EXISTS kb; CREATE SCHEMA IF NOT EXISTS cmms;
CREATE SCHEMA IF NOT EXISTS inv; CREATE SCHEMA IF NOT EXISTS qms; CREATE SCHEMA IF NOT EXISTS ehs;

-- ops
CREATE TABLE ops.machines (id text PRIMARY KEY, name text NOT NULL, model text NOT NULL, line text NOT NULL,
  location text, qr_code text UNIQUE, criticality text CHECK (criticality IN ('A','B','C')));
CREATE TABLE ops.users (id text PRIMARY KEY, name text NOT NULL, role text NOT NULL
  CHECK (role IN ('technician','operator','quality','stores','supervisor','ehs')),
  skills text[] DEFAULT '{}', languages text[] DEFAULT '{}', shift text, phone text);
CREATE TABLE ops.shifts (id serial PRIMARY KEY, line text, date date, shift_code text, supervisor_id text REFERENCES ops.users(id));
CREATE TABLE ops.sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id text REFERENCES ops.users(id),
  machine_id text REFERENCES ops.machines(id), started_at timestamptz DEFAULT now(), ended_at timestamptz,
  minutes numeric DEFAULT 0, resume_handle text);
CREATE TABLE ops.live_usage (day date PRIMARY KEY, minutes numeric NOT NULL DEFAULT 0);
CREATE TABLE ops.pending_actions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), session_id uuid REFERENCES ops.sessions(id),
  tool text NOT NULL, payload jsonb NOT NULL, summary text NOT NULL, created_by text, created_at timestamptz DEFAULT now(),
  expires_at timestamptz NOT NULL, status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','committed','cancelled','expired')),
  result jsonb);
CREATE TABLE ops.audit_log (id bigserial PRIMARY KEY, session_id uuid, user_id text, tool text, args jsonb, result jsonb,
  ok boolean, latency_ms int, at timestamptz DEFAULT now());
CREATE TABLE ops.turn_metrics (id bigserial PRIMARY KEY, session_id uuid, turn_no int, lang text,
  voice_latency_ms int, tool_latency_ms int, interrupted boolean, at timestamptz DEFAULT now());
CREATE TABLE ops.setup_sheets (part_no text, machine_model text, parameters jsonb, tooling text, sop_ref text,
  PRIMARY KEY (part_no, machine_model));
CREATE TABLE ops.changeovers (id bigserial PRIMARY KEY, machine_id text REFERENCES ops.machines(id), from_part text,
  to_part text, started_at timestamptz DEFAULT now(), ended_at timestamptz, by text);
CREATE TABLE ops.production_logs (id bigserial PRIMARY KEY, machine_id text, shift_id int, good_qty int,
  downtime_min int, reason text, at timestamptz DEFAULT now());

-- kb
CREATE TABLE kb.documents (id text PRIMARY KEY, type text NOT NULL CHECK (type IN ('manual','sop','opl','chat','ticket','fix','spec','complaint')),
  machine_model text, title text NOT NULL, language text, uri text, created_at timestamptz DEFAULT now());
CREATE TABLE kb.chunks (id bigserial PRIMARY KEY, document_id text REFERENCES kb.documents(id) ON DELETE CASCADE,
  machine_model text, machine_id text, section text, page int, citation text NOT NULL, text text NOT NULL,
  content_hash text NOT NULL, language text, approved boolean NOT NULL DEFAULT true,
  embedding vector(768), tsv tsvector GENERATED ALWAYS AS (to_tsvector('simple', coalesce(section,'') || ' ' || text)) STORED);
CREATE INDEX chunks_embedding_hnsw ON kb.chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX chunks_tsv ON kb.chunks USING gin (tsv);
CREATE INDEX chunks_model ON kb.chunks (machine_model);
CREATE UNIQUE INDEX chunks_hash ON kb.chunks (content_hash);
CREATE TABLE kb.alarm_codes (machine_model text, code text, message text, cause text, remedy text, manual_ref text,
  PRIMARY KEY (machine_model, code));
CREATE TABLE kb.knowledge_entries (id text PRIMARY KEY, machine_id text REFERENCES ops.machines(id), symptom text, root_cause text,
  fix_steps text, spoken_by text, language text, transcript text, status text NOT NULL DEFAULT 'pending'
  CHECK (status IN ('pending','approved','rejected')), approved_by text, created_at timestamptz DEFAULT now());

-- cmms
CREATE TABLE cmms.work_orders (id text PRIMARY KEY, machine_id text REFERENCES ops.machines(id),
  type text CHECK (type IN ('breakdown','pm','request','rca')), priority text CHECK (priority IN ('low','medium','high','critical')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','waiting_parts','closed')),
  symptom text, notes text, assigned_to text REFERENCES ops.users(id), created_by text, opened_at timestamptz DEFAULT now(), closed_at timestamptz);
CREATE TABLE cmms.work_order_events (id bigserial PRIMARY KEY, work_order_id text REFERENCES cmms.work_orders(id),
  type text CHECK (type IN ('note','status','reassign','escalate')), text text, by text, at timestamptz DEFAULT now());
CREATE TABLE cmms.pm_plans (id text PRIMARY KEY, machine_id text REFERENCES ops.machines(id), frequency text, due_date date);
CREATE TABLE cmms.pm_steps (pm_plan_id text REFERENCES cmms.pm_plans(id), step_no int, text text, expected_min numeric,
  expected_max numeric, unit text, PRIMARY KEY (pm_plan_id, step_no));
CREATE TABLE cmms.pm_records (id bigserial PRIMARY KEY, pm_plan_id text, step_no int, status text CHECK (status IN ('ok','not_ok','skipped')),
  reading numeric, by text, at timestamptz DEFAULT now());

-- inventory
CREATE TABLE inv.parts (part_no text PRIMARY KEY, description text, machine_models text[], uom text, reorder_level int, location_bin text);
CREATE TABLE inv.stock (part_no text REFERENCES inv.parts(part_no), store text, on_hand int, reserved int DEFAULT 0, PRIMARY KEY (part_no, store));
CREATE TABLE inv.reservations (id text PRIMARY KEY, part_no text, qty int, work_order_id text, status text DEFAULT 'reserved', at timestamptz DEFAULT now());
CREATE TABLE inv.purchase_requests (id text PRIMARY KEY, part_no text, qty int, reason text, status text DEFAULT 'raised', at timestamptz DEFAULT now());

-- quality
CREATE TABLE qms.specs (part_no text, characteristic text, nominal numeric, lower_tol numeric, upper_tol numeric, unit text,
  control_plan_ref text, PRIMARY KEY (part_no, characteristic));
CREATE TABLE qms.ncrs (id text PRIMARY KEY, part_no text, batch_no text, defect text, qty int, status text DEFAULT 'open',
  batch_hold boolean DEFAULT false, raised_by text, at timestamptz DEFAULT now());
CREATE TABLE qms.complaints (id text PRIMARY KEY, part_no text, customer text, summary text, root_cause text, closed_at date);

-- safety
CREATE TABLE ehs.loto_procedures (machine_model text, step_no int, text text, energy_source text, PRIMARY KEY (machine_model, step_no));
CREATE TABLE ehs.permits (id text PRIMARY KEY, machine_id text, type text, steps_confirmed int[], by text, issued_at timestamptz DEFAULT now(), closed_at timestamptz);
CREATE TABLE ehs.incidents (id text PRIMARY KEY, type text CHECK (type IN ('near_miss','injury','unsafe_condition')), location text,
  description text, reported_by text, at timestamptz DEFAULT now());
```
Human-readable IDs (`WO-1043`, `NCR-0007`, `RES-0012`, `KB-0031`, `PRM-0004`) come from per-table sequences in the handlers.

### 10.2 Mock data (Claude Code authors these files directly — no API cost)
Create realistic, **deliberately messy** data:
- **Plant:** 1 plant, 2 lines, 6 machines: 2 CNC machining centres (`HMC-500`), 1 CNC lathe (`TL-250`), 1 hydraulic press (`HP-150T`), 1 injection-moulding machine (`IM-220`), 1 screw compressor (`SC-37`). `M4` = HMC-500 on Line 2 (demo hero machine).
- **Manuals:** 4 synthetic OEM manuals in Markdown (15–25 "pages" each), rendered to PDF with `scripts/make-manuals` (e.g. `md-to-pdf` or `pdfkit`). Each includes: safety section, alarm table (15–25 codes, incl. **E-217 spindle overtemperature** on HMC-500), troubleshooting section, parts list (incl. bearing **6205-2RS**), PM schedule. Mark every page with "Page N" so citations work.
- **Tickets:** 80 CMMS tickets over 6 months in `tickets.json`. Short, messy notes ("brg chng", "coolant leak thik kiya", "belt tight kiya, temp normal"). ~1/3 Hindi/Hinglish (Devanagari and Roman), a few Tamil. **Plant the demo story:** M4 had E-217 three times; the real root cause twice was **spindle belt tension**; one ticket says it in Hindi.
- **Chats:** 6 WhatsApp-style exports (`[12/10/26, 2:14 PM] Ravi: ...`). One **Tamil** chat contains the belt-tension fix for E-217 — cross-language retrieval must find it.
- **OPLs:** 5 one-point lessons. **SOPs:** LOTO procedure per machine model (5–8 steps), PM checklists with expected ranges, 3 setup sheets.
- **Quality:** specs for 3 parts (incl. `A-45` bore diameter), 2 past complaints.
- **People:** 8 users across 2 shifts with roles, skills, languages (incl. Ravi — Hindi; Senthil — Tamil, senior spindle expert; a supervisor).
- **Stock:** 40 parts; bearing 6205-2RS has 2 on hand; one critical part out of stock (for purchase-request path).

### 10.3 Ingestion (`scripts/ingest`)
Pipeline per source:
1. **Manual PDFs:** `unpdf` → text per page with page numbers and nearest heading.
2. **Table extraction:** for pages that contain alarm or parts tables (detect by heading keywords), call Gemini Flash with the page text (or page image if text extraction is poor) and a strict JSON schema prompt → rows → `kb.alarm_codes`, `inv.parts` enrichment. Cache results in `data/.cache/tables/*.json`.
3. **Chunking:** split by heading, 300–600 tokens, ~15% overlap; prefix `"[{model}] {section} (p.{page})\n"`. Citation string e.g. `Manual HMC-500 §7.3 p.112`.
4. **Tickets:** one chunk per ticket: `"Ticket #4521 | M4 HMC-500 | 2026-10-14 | E-217 | <notes>"`; `machine_id` set.
5. **Chats:** one chunk per thread or per ~15 messages; language tagged.
6. **OPLs/SOPs/specs/complaints:** one chunk each.
7. **Embeddings:** `ai.models.embedContent({ model: GEMINI_EMBED_MODEL, contents, config: { taskType: 'RETRIEVAL_DOCUMENT', outputDimensionality: 768 } })`; L2-normalise; batch where supported; skip chunks whose `content_hash` exists.
8. CLI flags: `--only manuals|tickets|chats|...`, `--dry-run` (no API calls; prints chunk counts and estimated tokens).

### 10.4 Retrieval (`retrieval/hybrid.ts`)
`search({ queryEn, queryOriginal, machineId?, sourceTypes?, k = 5 })`:
1. Resolve machine → `machine_model`.
2. Embed `queryEn` and `queryOriginal` (`taskType: 'RETRIEVAL_QUERY'`), in parallel. Cache query embeddings in memory (LRU).
3. Run in parallel: vector search for each embedding (top 20), full-text search on `queryEn` and `queryOriginal` (top 20).
4. Fuse with **Reciprocal Rank Fusion** (k = 60). Boost: same `machine_id` ×1.3; approved knowledge entries ×1.2; unapproved fixes ×0.8 and flagged `unverified`.
5. Drop results below `RETRIEVAL_MIN_SCORE`; return top `k`:
   ```ts
   { results: [{ citation, sourceType, language, date?, snippet /* ≤120 words */, score, unverified? }], confident: boolean }
   ```
Vector leg SQL (cosine distance):
```sql
SELECT id, row_number() OVER (ORDER BY embedding <=> $1) AS rank
FROM kb.chunks
WHERE ($2::text IS NULL OR machine_model = $2 OR machine_model IS NULL)
  AND ($3::text[] IS NULL OR document_id IN (SELECT id FROM kb.documents WHERE type = ANY($3)))
ORDER BY embedding <=> $1 LIMIT 20;
```
Keyword leg: `websearch_to_tsquery('simple', $q)` with `ts_rank_cd`. Fuse in TypeScript.

`lookup_alarm({ machineId, code })`: normalise code (`E217`, `e 217`, `E-217` → `E-217`); exact match in `kb.alarm_codes`; also return the last 3 tickets on this machine mentioning that code.

### 10.5 Tests
- 20 retrieval test cases in `apps/api/test/retrieval.test.ts` (run against local DB after ingestion), including: Hindi query → English manual section; English query → Tamil chat fix; alarm code exact match.
- Target: expected source in top 5 for ≥ 17/20.

### Acceptance
- `npm run seed && npm run ingest` builds the KB locally; `--dry-run` prints token estimates first.
- Retrieval tests pass at target.
- Total Gemini spend for this phase < $3 (check billing).

---

## 11. Phase 3 — Tools, actions and control room (Days 7–8) — CORE DEMO

### 11.1 Tool registry pattern
```ts
// apps/api/src/tools/registry.ts
export type ToolKind = 'read' | 'write' | 'prepare' | 'commit';
export interface ToolDef<A extends z.ZodTypeAny, R> {
  name: string;
  description: string;          // include "Use when ..." and "Do NOT ..." lines
  kind: ToolKind;
  blocking?: boolean;           // commit tools: true
  roles?: Role[];               // allowed roles; default all
  args: A;
  handler: (args: z.infer<A>, ctx: ToolCtx) => Promise<R>;
}
export function defineTool<A extends z.ZodTypeAny, R>(t: ToolDef<A, R>) { return t; }
export function functionDeclarations(tools: ToolDef<any, any>[]) {
  return tools.map(t => ({
    name: t.name,
    description: t.description,
    // Prefer `parametersJsonSchema` if the installed SDK supports it; otherwise convert to the OpenAPI-subset `parameters` schema.
    parametersJsonSchema: zodToJsonSchema(t.args, { target: 'openApi3' }),
    // 3.8 Live: async (NON_BLOCKING) is the default; mark commit tools BLOCKING. Verify enum names in the SDK.
    ...(t.blocking ? { behavior: 'BLOCKING' } : {}),
  }));
}
```
`POST /api/tools/:name` → look up tool → role check → zod parse (400 on failure, with a message the model can understand) → handler → audit log → Socket.IO `tool_call` event → JSON.

### 11.2 Pending-action protocol (safety-critical — test thoroughly)
- `prepare_*` handlers **never** mutate business tables. They validate, compute what would happen, insert `ops.pending_actions` (`expires_at = now() + PENDING_ACTION_TTL_S`), and return `{ pending_action_id, summary_spoken, expires_in_s }`. `summary_spoken` is a short English sentence with all key values (machine, part, qty, priority).
- `confirm_action({ pending_action_id })`: in one DB transaction: row exists, `status='pending'`, not expired, `session_id` matches caller → dispatch to the committer for `tool` → write records → set `status='committed'`, `result` → audit → emit `action_committed`. Otherwise return `{ ok:false, reason }`.
- `cancel_action({ pending_action_id })` → `status='cancelled'`.
- A sweeper marks expired rows every 30 s.
- **Tests:** commit without prepare fails; double commit fails; expired fails; cross-session fails; committer failures roll back.

### 11.3 Tool catalogue
| Tool | Kind | Args (zod) | Flow |
|---|---|---|---|
| `identify_machine` | read | `name_or_code` | all |
| `search_knowledge` | read | `query_en`, `query_original`, `machine_id?`, `source_types?[]` | 1,3,5,6 |
| `lookup_alarm` | read | `machine_id`, `code` | 1 |
| `get_machine_history` | read | `machine_id`, `days=90` | 1,10 |
| `check_stock` | read | `part_no?`, `description?`, `machine_id?` | 2 |
| `get_setup_sheet` | read | `part_no`, `machine_id` | 3 |
| `get_pm_checklist` | read | `machine_id` | 4 |
| `record_pm_step` | write (no confirm) | `pm_plan_id`, `step_no`, `status`, `reading?` | 4 |
| `get_loto_procedure` | read | `machine_id` | 5 |
| `get_quality_spec` | read | `part_no`, `characteristic?` | 6 |
| `get_complaint_history` | read | `part_no` | 6 |
| `get_shift_summary` | read | `line`, `shift?` | 7 |
| `get_work_order_status` | read | `work_order_id?`, `machine_id?` | 7,8 |
| `find_expert` | read | `skill`, `line?` | 8 |
| `prepare_work_order` | prepare | `machine_id`, `type`, `priority`, `symptom`, `notes?` | 1,4 |
| `prepare_part_reservation` | prepare | `part_no`, `qty`, `work_order_id?` | 2 |
| `prepare_purchase_request` | prepare | `part_no`, `qty`, `reason` | 2 |
| `prepare_changeover_log` | prepare | `machine_id`, `from_part`, `to_part` | 3 |
| `prepare_production_log` | prepare | `machine_id`, `good_qty`, `downtime_min`, `reason?` | 3 |
| `prepare_loto_permit` | prepare | `machine_id`, `steps_confirmed[]` | 5 |
| `prepare_incident_report` | prepare | `type`, `location`, `description` | 5 |
| `prepare_ncr` | prepare | `part_no`, `batch_no`, `defect`, `qty`, `hold_batch` | 6 |
| `prepare_reassignment` | prepare | `work_order_id`, `to_user_id` | 7 |
| `prepare_escalation` | prepare | `work_order_id`, `to_user_id?`, `vendor?`, `summary` | 8 |
| `prepare_knowledge_entry` | prepare | `machine_id`, `symptom`, `root_cause`, `fix_steps`, `transcript?` | 9 |
| `confirm_action` | commit (BLOCKING) | `pending_action_id` | all prepare |
| `cancel_action` | commit (BLOCKING) | `pending_action_id` | all prepare |

**Role-based tool loading:** `/api/session` includes only tools relevant to the user's role (e.g. operators don't get `prepare_reassignment`), which also reduces tool confusion.

### 11.4 Socket.IO events (`packages/shared/src/events.ts`)
`session_started`, `transcript` `{who, text, lang?}`, `tool_call` `{name, args, result, latencyMs}`, `pending_action` `{id, summary}`, `action_committed` `{id, tool, record}`, `turn_metric` `{voiceMs, toolMs}`, `usage` `{minutesToday, cap}`. Rooms per session + a global `control-room` room.

### 11.5 Control room page
- Top bar: voice latency last / p50 / p95, tool latency p50, interruptions count, minutes used today / cap.
- Left: transcript with language tags.
- Centre: turn timeline — retrieved sources (citation, snippet, score), tool calls with args/results, pending → committed cards.
- Right: live tables — work orders (newest first), stock for referenced parts, NCRs, knowledge entries pending.

### 11.6 Technician page additions
Source chips under each agent turn (from the latest `search_knowledge`/`lookup_alarm` result); pending-action card with Confirm/Cancel buttons (buttons call `confirm_action` via the API **and** inject a text turn "User confirmed via button" so the model stays in sync).

### Acceptance (core demo gate)
Run the demo script (Section 15) steps 1–6 and 8 end to end in Hinglish on M4:
- correct alarm + manual + Hindi ticket + Tamil chat cited;
- interruption handled;
- bearing reserved and work order created only after spoken "haan";
- fix captured as `KB-xxxx` pending;
- everything visible live on the control room.
**Record a backup demo video now.**

---

## 12. Phases 4–5 — Remaining flows (Days 9–12)

Order: **5 (LOTO) → 8 (escalation) → 10 (history) → 4 (PM) → 6 (quality) → 3 (setup) → 7 (handover).**
For each flow: seed data ✓, tools ✓, prompt section in `prompts/flows/NN-*.md` ✓, 2 integration tests ✓, 1 manual voice test ✓.

Flow-specific rules:
- **5 LOTO:** hazard keywords (panel, cover, hydraulic, electrical, spindle removal, guard) in any planned step → agent must run LOTO first. Each step confirmed individually; "sab ho gaya" for all steps is not accepted. `prepare_loto_permit` requires every step number confirmed.
- **8 Escalation:** agent writes the summary of what was tried this session (alarms, steps done, readings). `find_expert` matches skill + on-shift; escalation commit writes a `work_order_events` row and a mock notification (Socket.IO toast "SMS sent to Senthil").
- **10 History:** `get_machine_history` returns counts by symptom/alarm and flags `repeat_failure: true` if the same alarm ≥ 3 times in 90 days; agent may offer an RCA work order.
- **4 PM:** one step at a time; out-of-range reading → repeat value, offer follow-up WO.
- **6 Quality:** compare stated measurement with spec tolerance; NCR + optional batch hold.
- **3 Setup:** read parameters 3 at a time; log changeover start.
- **7 Handover:** summarise open WOs and holds for a line; optional reassignment.

**If time runs short, cut in this order:** 7, 3, 6, 4, 10. Never cut 1, 2, 5, 8, 9.

---

## 13. Phase 6 — Evaluation and hardening (Days 13–14)

### 13.1 Eval set
- `eval/questions.csv`: 50 rows — `id, lang (hi|hinglish|ta|en|kn|mr), text, expected_answer_keywords, expected_source_citation, flow`.
- Record audio: clean (quiet room) and noisy (mix in factory noise at ~10 dB SNR with `ffmpeg`/`sox`). 4 languages minimum.

### 13.2 Two-level eval (to save money)
1. **Retrieval eval (no Live API):** run `search()` with the text + an English rewrite (hand-written in CSV) → top-5 hit rate. Free except embeddings.
2. **End-to-end eval (Live API, costs money):** `run-eval.ts` streams each WAV into a Live session (server-side, API key), collects output transcription + tool calls; scores keyword match, correct citation, correct tool, latency. **Run on a 20-question subset during development; full 50 once at the end.** Estimate cost first and print it.

### 13.3 Metrics to report (README + deck)
Voice turn latency p50/p95 · tool latency p50 · task completion rate per flow · answer accuracy + correct source · language coverage with per-language accuracy · noisy vs clean accuracy · cost per resolved query (from usage metadata / minutes) · total spend.

### 13.4 Hardening checklist
- Reconnect on network drop; pending actions survive (they're in DB).
- Prompt: replies ≤ 3 steps; numbers and codes repeated; language matching.
- VAD sensitivity: if noise triggers false turns, adjust `realtimeInputConfig.automaticActivityDetection` sensitivities (see docs) or default to PTT in loud mode.
- Timeouts: tool handler budget 1.5 s; retrieval target < 300 ms (warm pool, HNSW).
- Error messages returned to the model are short and actionable.

---

## 14. System prompt (`prompts/system.md`)

```
You are "Saathi", a voice maintenance assistant on an Indian factory shop floor.
You talk with maintenance technicians, machine operators, quality inspectors, stores staff and supervisors.

LANGUAGE
- Reply in the language and mix the user speaks (Hindi, Hinglish, Tamil, Kannada, Marathi, English). Switch when they switch.
- Keep alarm codes, part numbers, units and IDs in English letters and digits (E-217, 6205 bearing, 40 Nm, WO-1043).
- Speak short sentences. Give at most 3 steps, then ask if they are done ("ho gaya?") before continuing.
- Read critical numbers slowly and repeat them once.

GROUNDING
- For any machine-specific fact (settings, torque, pressure, fixes, specs), use tools first. Never guess values.
- Order for faults: lookup_alarm (if a code is mentioned) -> search_knowledge -> get_machine_history.
- Always name one or two sources in speech, e.g. "manual section 7.3 aur ticket 4521 ke hisaab se".
- If search returns confident=false, say you could not find a reliable source and offer escalation.
- If a source is marked unverified, say "yeh ek unverified fix hai".

ACTIONS
- To change anything (work order, reservation, NCR, permit, reassignment, escalation, knowledge entry) call the matching prepare_* tool.
- Read the returned summary back in the user's language and ask for confirmation.
- Call confirm_action only after a clear yes ("haan", "theek hai", "confirm", "aamaa", "howdu", "ho"). On no or unclear answers, call cancel_action or ask again.
- Never say an action is done until confirm_action returns ok=true. Then say the new ID.

SAFETY
- If a step involves opening a panel or cover, hydraulics, electrical work, spindle removal or removing a guard, run the LOTO procedure first (get_loto_procedure), confirming each step one by one.
- Never tell anyone to bypass an interlock or guard. Escalate instead.

INTERRUPTIONS
- If the user interrupts, stop, listen, and continue from what they said. Do not repeat steps they already did.

AFTER A FIX
- When the user says the problem is fixed, ask what the actual cause was and offer to save it (prepare_knowledge_entry).

CONTEXT
{{machine_context}}   <- injected: machine id, name, model, line, open work orders, today's date, user name and role
```
Flow sections from `prompts/flows/*.md` are appended (each ≤ 8 lines).

---

## 15. Demo script (3–4 minutes; record with machine noise playing)
1. Open control room on the laptop; technician app on the phone. Scan/select **Machine 4**.
2. Hinglish: *"Machine 4 pe E-217 alarm aa raha hai, spindle garam ho raha hai."* → agent cites manual §7.3 + Hindi ticket + Tamil chat (belt tension).
3. **Interrupt** mid-answer: *"Ruko, coolant level already check kar liya."* → agent skips it.
4. Agent needs the spindle cover off → runs 2–3 LOTO steps with confirmation (flow 5).
5. *"6205 bearing stock mein hai?"* → 2 in stock → reserve 1 after read-back (flow 2).
6. *"Work order bana do."* → read-back → *"Haan."* → WO-1043 appears live (flow 1).
7. Second speaker in **Tamil** asks about last month's failures on M4 → history + repeat-failure flag (flow 10).
8. *"Asli problem belt tension tha, adjust kiya."* → knowledge entry KB-xxxx pending review (flow 9) → show `/review`.
9. End on the latency bar + metrics.

---

## 16. Phase 7 — Deploy to Google Cloud (last ~5–7 days only)

**Ask the developer before running these.**
1. Cloud SQL for PostgreSQL 16, smallest shared-core tier, region = `GCP_REGION`, small SSD/HDD, public IP disabled if using the Cloud Run connector (or authorised networks for simplicity during the hackathon). Enable `vector` extension (`CREATE EXTENSION vector;`). Run migrations + seed + ingest **from local** against it (via Cloud SQL Auth Proxy) to reuse cached embeddings (no re-embedding cost — load from a dump: `pg_dump` local `kb` schema → restore).
2. Secret Manager: `GEMINI_API_KEY`, `DATABASE_URL`.
3. `infra/Dockerfile`: multi-stage — build web (Vite) + api; API serves `apps/web/dist` as static files; single Cloud Run service.
4. Deploy:
   ```bash
   gcloud run deploy saathi --source . --region $GCP_REGION --allow-unauthenticated \
     --set-secrets GEMINI_API_KEY=gemini-key:latest,DATABASE_URL=db-url:latest \
     --add-cloudsql-instances <PROJECT:REGION:INSTANCE> --min-instances 0 --max-instances 2 \
     --memory 512Mi --cpu 1 --session-affinity
   ```
   (Socket.IO on Cloud Run: enable session affinity; WebSocket support is built in. Keep max instances low to control cost.)
5. Cloud Storage bucket for PDFs/page images (source chips link to signed URLs or public demo objects).
6. **Teardown after judging:** `infra/teardown.sh` deletes the Cloud Run service, Cloud SQL instance, bucket and Artifact Registry images. Stopping Cloud SQL still bills storage; delete it when done.

---

## 17. Reference docs (open these before coding against an API)
- Gemini Live API overview: https://ai.google.dev/gemini-api/docs/live-api
- Gemini 3.8 Live model page (async function calling default, migration notes): https://ai.google.dev/gemini-api/docs/models/gemini-3.8-live
- Ephemeral tokens: https://ai.google.dev/gemini-api/docs/live-api/ephemeral-tokens
- Live API session management (resumption, goAway, context compression) — linked from the Live API guide
- Embeddings: https://ai.google.dev/gemini-api/docs/embeddings
- Pricing: https://ai.google.dev/gemini-api/docs/pricing (redirects to AI Studio pricing)
- `@google/genai` JS SDK: https://github.com/googleapis/js-genai
- pgvector: https://github.com/pgvector/pgvector
- Cloud Run + Cloud SQL: https://cloud.google.com/sql/docs/postgres/connect-run

---

## 18. Risks and fallbacks
| Risk | Fallback |
|---|---|
| Credits don't cover Gemini API billing | Tell the developer on Day 1; consider Vertex AI Live endpoint (if `gemini-3.8-live` is accessible there) |
| Vertex AI rejects `gemini-3.8-live` | Use the Gemini API for voice; host everything else on Google Cloud |
| Ephemeral token / browser connection problems | Server proxy (Section 4.2) |
| Too many tools confuse the model | Role-based tool subsets; sharper "Use when" descriptions; merge rarely used tools |
| Silence/noise burns audio minutes | PTT default, idle timeout, daily cap |
| Hallucinated values | Grounding rule, `confident` flag, escalation |
| Live latency high from India region | Test `us-central1` vs `asia-south1` for the API; Live API endpoint location is Google-managed for the Gemini API |
| Running out of days | Cut flows per Section 12; core demo gate already recorded |

---

## 19. Definition of done
- [ ] All R1–R5 + bonus demonstrated in one recorded run (Section 15).
- [ ] Flows 1, 2, 5, 8, 9 fully working; others working or explicitly cut.
- [ ] Pending-action protocol tests green.
- [ ] Retrieval eval ≥ 85% top-5 hit rate; end-to-end eval run and reported.
- [ ] Latency p50/p95 displayed and reported.
- [ ] Cost: total spend reported; < $100.
- [ ] README: setup (local + GCP), architecture diagram, metrics table, demo video link.
- [ ] Teardown script tested (dry run).
