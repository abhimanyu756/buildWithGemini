// Phase 0/1 smoke test of the real Gemini Live path (costs cents):
//   mint ephemeral token (same as the browser) -> connect -> one Hinglish text turn -> run tool calls locally -> print transcript.
//   npm run smoke:live                 (default prompt)
//   npm run smoke:live -- "your text"  (custom prompt)
import 'dotenv/config';
import { GoogleGenAI, type LiveServerMessage } from '@google/genai';
import { env } from '../apps/api/src/config.js';
import { pool } from '../apps/api/src/db/client.js';
import { genaiLive, isVertex } from '../apps/api/src/lib/gemini.js';
import { buildLiveConfig } from '../apps/api/src/session/liveConfig.js';
import { runTool } from '../apps/api/src/tools/run.js';

const text = process.argv[2] ?? 'Machine 4 pe E-217 alarm aa raha hai, spindle garam ho raha hai. Kya karun?';
const sessionId = (await pool.query(`INSERT INTO ops.sessions (user_id, machine_id) VALUES ('U01','M4') RETURNING id`)).rows[0].id;
const config = await buildLiveConfig({ userId: 'U01', role: 'technician', machineId: 'M4' });

console.log(`model: ${env.GEMINI_LIVE_MODEL} · backend: ${isVertex() ? `vertex ${env.GCP_PROJECT_ID}/${env.GCP_LOCATION} (what the /live proxy uses)` : 'gemini api + ephemeral token (what the browser uses)'}`);
let ai: GoogleGenAI;
if (isVertex()) ai = genaiLive();
else {
  const t0 = Date.now();
  const token = await genaiLive().authTokens.create({
    config: {
      uses: 1,
      expireTime: new Date(Date.now() + 5 * 60_000).toISOString(),
      newSessionExpireTime: new Date(Date.now() + 60_000).toISOString(),
      liveConnectConstraints: { model: env.GEMINI_LIVE_MODEL, config },
      lockAdditionalFields: [],
    },
  });
  console.log(`ephemeral token minted in ${Date.now() - t0} ms`);
  ai = new GoogleGenAI({ apiKey: token.name!, httpOptions: { apiVersion: 'v1alpha' } });
}
let audioBytes = 0, firstAudioAt = 0, out = '', sentAt = 0;
let usage: unknown;
let resolveSession!: (s: any) => void;
const sessionP = new Promise<any>((r) => (resolveSession = r));
const done = new Promise<void>((resolve) => {
  const timer = setTimeout(() => { console.log('(timeout after 40 s)'); resolve(); }, 40_000);
  const finish = () => { clearTimeout(timer); resolve(); };
  ai.live.connect({
    model: env.GEMINI_LIVE_MODEL,
    config,
    callbacks: {
      onopen: () => console.log('connected'),
      onerror: (e) => { console.error('error', (e as ErrorEvent).message); finish(); },
      onclose: (e) => { console.log(`closed ${e.code} ${e.reason}`); finish(); },
      onmessage: async (m: LiveServerMessage) => {
        if (m.setupComplete) {
          sentAt = Date.now();
          (await sessionP).sendRealtimeInput({ text });
          console.log(`> ${text}`);
        }
        if (m.usageMetadata) usage = m.usageMetadata;
        for (const p of m.serverContent?.modelTurn?.parts ?? []) {
          if (p.inlineData?.data) {
            if (!firstAudioAt) { firstAudioAt = Date.now(); console.log(`first audio after ${firstAudioAt - sentAt} ms`); }
            audioBytes += Math.floor((p.inlineData.data.length * 3) / 4);
          }
        }
        if (m.serverContent?.outputTranscription?.text) out += m.serverContent.outputTranscription.text;
        for (const fc of m.toolCall?.functionCalls ?? []) {
          const r = await runTool(fc.name!, fc.args ?? {}, { sessionId, userId: 'U01', role: 'technician', emit: () => {} });
          console.log(`  tool ${fc.name}(${JSON.stringify(fc.args)}) -> ${r.ok ? 'ok' : 'fail'} ${r.latencyMs} ms`);
          (await sessionP).sendToolResponse({ functionResponses: [{ id: fc.id, name: fc.name, response: r.result as Record<string, unknown> }] });
        }
        if (m.serverContent?.turnComplete && out) {
          console.log(`< ${out.trim()}`);
          console.log(`audio received: ${(audioBytes / 48000).toFixed(1)} s @24 kHz`);
          if (usage) console.log('usage:', JSON.stringify(usage));
          (await sessionP).close();
        }
      },
    },
  }).then(resolveSession);
});
await done;
await pool.end();
