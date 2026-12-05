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
