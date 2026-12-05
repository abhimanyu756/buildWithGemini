# ShopFloor Saathi

Real-time voice agent for Indian factory floors (Gemini Live API). A technician speaks Hinglish, Tamil, Hindi, Kannada or Marathi at the machine. Saathi finds the answer across English manuals, multilingual tickets and shift chats, cites the source, and acts in mock plant systems (CMMS, inventory, QMS, EHS) after a spoken read-back.

Spec: [docs/IMPLEMENTATION.md](docs/IMPLEMENTATION.md) · Decisions: [docs/DECISIONS.md](docs/DECISIONS.md)

## Run locally

```bash
npm install
cp .env.example .env          # Vertex AI by default (GOOGLE_GENAI_USE_VERTEXAI=true)
gcloud auth application-default login   # Vertex auth (ADC); usage bills to buildwithgemini-516813
npm run db:up                 # pgvector on localhost:5433
npm run db:migrate && npm run seed
npm run ingest -- --dry-run   # chunk counts + cost estimate (≈ $0.002 for embeddings)
npm run ingest                # embeds (cached by content hash); --no-embed for keyword-only
npm run dev                   # api :8080, web :5173
```

Open http://localhost:5173 (technician), /control-room (projector), /review (supervisor).

| Command | What it does | Cost |
|---|---|---|
| `npm test` | Pending-action protocol + unit tests (local DB) | free |
| `npm run harness` | Drives the demo flow through the tool layer with canned function calls | free |
| `npm run eval:retrieval` | 20 cross-language retrieval cases, top-5 hit rate | ~free (query embeddings) |
| `npm run smoke:live` | Real Live session (Vertex, or Gemini API + ephemeral token), one Hinglish turn with tool calls | cents |
| `npm run probe:vertex -- us-central1` | Checks embeddings, lists Live/embedding models, opens a Live session in a region | < 1 cent |

## Architecture

**Vertex AI (default):** browser ⇄ `/live` WebSocket proxy on our API (one-time ticket) ⇄ Gemini Live on Vertex (16 kHz PCM in / 24 kHz out); tool calls execute server-side. **Gemini Developer API:** browser ⇄ Gemini Live directly with an ephemeral token; the browser forwards function calls to `POST /api/tools/:name`. Either way tools are zod-validated, audited, broadcast over Socket.IO to the control room. Retrieval is hybrid: pgvector (gemini-embedding-001, 768-d) + Postgres full-text, fused with RRF. Actions use a prepare → read-back → confirm protocol enforced server-side.

## Cost guardrails
Daily Live-minutes cap (`DAILY_LIVE_MINUTES_CAP`), push-to-talk default in dev, idle session close (`IDLE_SESSION_TIMEOUT_S`), audio only sent while the mic is enabled, cached embeddings, budget alerts (`infra/gcp-setup.sh`), teardown script (`infra/teardown.sh`).
