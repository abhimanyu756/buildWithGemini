# Decisions log

| Date | Decision | Why |
|---|---|---|
| 2026-12-05 | Local Postgres on host port **5433** | 5432 is taken by a Homebrew Postgres on the dev machine. |
| 2026-12-05 | `pg` + plain SQL migrations instead of Drizzle | The schema is fixed by the spec; raw SQL is needed for hybrid search anyway. Fewer moving parts. Can add Drizzle later if typed queries pay off. |
| 2026-12-05 | Verified `@google/genai` 3.7.0 types: `ai.authTokens.create` + `liveConnectConstraints`, `apiVersion: 'v1alpha'` for ephemeral tokens, `FunctionDeclaration.parametersJsonSchema`, `Behavior.BLOCKING`, `FunctionResponseScheduling.WHEN_IDLE`, `LiveServerContent.interrupted / inputTranscription / outputTranscription`, `sendRealtimeInput({ audio, audioStreamEnd, text })`. | Spec §0.2. |
| 2026-12-05 | `lockAdditionalFields: []` on tokens | Locks exactly the fields we set (model, tools, prompt, VAD, resumption handle) and nothing else. On reconnect the server mints a new token with the resumption handle inside the constraints. |
| 2026-12-05 | Mic captured at the device rate and downsampled to 16 kHz inside the AudioWorklet | `new AudioContext({sampleRate:16000})` + a mic source fails in Firefox; doing it in the worklet works everywhere. |
| 2026-12-05 | Voice latency = last loud mic chunk (or PTT release) → first model audio chunk | Measured client-side, includes VAD end-of-speech wait, so it's what the worker actually feels. |
| 2026-12-05 | Manuals are authored as Markdown with `<!-- Page N -->` markers and ingested directly; alarm tables parsed deterministically. `--llm-tables` runs Gemini Flash extraction (cached) | Synthetic manuals; PDF rendering adds no retrieval value for the demo. The Flash extractor exists for real OEM PDFs. |
| 2026-12-05 | Legacy tickets stored as closed work orders with ids `T-<n>` and cited as `Ticket #<n>`; new work orders are `WO-1043…` | Matches the deck (ticket #4521 vs WO-1043) and lets history/alarm lookup query one table. |
| 2026-12-05 | Ticket #4388 dated 2026-09-08 (inside 90 days) | So the demo's repeat-failure flag (E-217 ×3 on M4 in 90 days) fires. |
| 2026-12-05 | Keyword leg ORs query terms (`to_tsquery` with `|`) rather than `websearch_to_tsquery` | Spoken queries are long; AND-ing every word almost never matches terse tickets. RRF handles the ranking. |
| 2026-12-05 | `prepare_escalation` accepts `machine_id` without a work order (creates one on commit) | Escalation often happens before any WO exists. |
| 2026-12-05 | `get_quality_spec` takes optional `measured_value` | Lets the tool, not the model, do the tolerance arithmetic. |
| 2026-12-05 | Captured fixes are indexed immediately as unapproved `fix` chunks (×0.8, "unverified"); embedded in the background after commit | Bonus flow is visible at once; no API call inside the commit transaction. |
| 2026-12-05 | No auth on the API | Hackathon demo; the tool gateway takes user/role from the session row, never from the client. Add auth before any real pilot. |
| 2026-12-05 | **Backend = Vertex AI** (`GOOGLE_GENAI_USE_VERTEXAI=true`, ADC auth, project `buildwithgemini-516813`, location `us-central1`) | The AI Studio project is on prepay billing with a $0 balance (402), and the hackathon credits sit on the Cloud billing account. Vertex bills there. Vertex express-mode API keys failed (embeddings 404, Live 1007), so we use Application Default Credentials (gcloud locally, the service account on Cloud Run). |
| 2026-12-05 | `us-central1`, not `global` / `asia-south1` | Probed (`npm run probe:vertex <location>`): `gemini-3.8-live` and `gemini-embedding-001` are both served in us-central1; `global` has neither. |
| 2026-12-05 | **Live via server proxy** (spec §4.2) when on Vertex: browser ⇄ `/live` WebSocket ⇄ Vertex Live | Vertex has no ephemeral tokens and the browser must never hold Cloud credentials. `POST /api/session` returns a one-time 60 s ticket instead. Tool calls run server-side (no browser round trip) and are mirrored to the browser for captions, source chips and the confirm card. The proxy resumes upstream on `goAway` using the session-resumption handle (stored on `ops.sessions`). The direct ephemeral-token path is kept for the Gemini API (`GEMINI_API_KEY`, Vertex off). |
| 2026-12-05 | Measured: Vertex Live, us-central1, text turn with one tool call → first audio 1.7–1.9 s | Baseline before VAD/region tuning; the browser's latency bar measures the spoken path. |

## 2026-12-06 — Phase 7 deploy (Cloud Run + Cloud SQL, asia-south1)
- Cloud Run `saathi` and Cloud SQL `saathi-db` (db-f1-micro, PG16 + pgvector) in asia-south1; Vertex Live stays in us-central1 (only region serving gemini-3.8-live). One cross-region hop either way.
- `--max-instances 1`: Socket.IO rooms and /live tickets are in-process memory; a second instance would split the control room and 401 the WebSocket. `--timeout 3600` so Cloud Run doesn't cut WebSocket voice sessions at 300 s.
- Dedicated service account `saathi-run` (aiplatform.user, cloudsql.client, secretmanager.secretAccessor). DB password only in Secret Manager.
- Data: fresh migrate + seed, embedding cache copied from local, ingest: 157/157 cache hits, zero re-embedding.
- `.gcloudignore` added: `--source` uploads honour .gitignore, which excludes the temporary root Dockerfile.
- Cloud Run's front end reserves `/healthz`; `/api/health` is the alias used in production.
- Verified remotely: text turn over wss /live → lookup_alarm 9 ms → Hinglish answer citing §7.3 + #4521, first audio 1.9 s.
- Budget: INR 9000 (~USD 100), alerts 25/50/75/90 %. Billing account currency is INR, so a USD amount is rejected.

## 2026-12-06: Dashboards, camera, live knowledge growth
- Knowledge grows from operations: every WO-* work order is indexed as a `ticket` document on create/update/close (closed ones carry root cause + resolution); a voice session is indexed as a `chat` on end (worker lines only, never the agent's own words, to avoid the model citing itself), marked unverified (score ×0.8). Generated docs have `uri 'live:…'` so seeding resets them. Startup backfills any WO without a document.
- Photos: `request_photo` tool opens the camera; image goes to Gemini Live via `sendRealtimeInput({video})` plus a text note (an image alone does not start a turn); stored as JPEG bytea (≤1024 px), attached to the next WO of the session. Prompt forbids describing what is not visible (first test hallucinated from the caption).
- Inventory: `prepare_stock_update` (receive/issue/adjust; technicians may only issue) and an `inv.stock_movements` ledger for every change, including reservations.
- Dashboard actions are a mock back office (CMMS, stores/ERP, QMS, EHS, vendor portal) in `systems/actions.ts`: transactional, timeline + event log + live socket update. Notifications go to an outbox table (nothing is sent).
- Citations: search results carry docId/chunkId; spoken citations ("ticket 4521", "section 7.3", WO-…) are linkified and resolved via `/api/kb/resolve`; the document opens in a modal so a live voice session is not interrupted.
