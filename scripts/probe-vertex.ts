// One-off probe of Vertex AI with Application Default Credentials (fractions of a cent).
//   npx tsx scripts/probe-vertex.ts [location]
import 'dotenv/config';
import { GoogleGenAI, Modality } from '@google/genai';

const location = process.argv[2] ?? 'global';
const project = process.env.GCP_PROJECT_ID ?? 'buildwithgemini-516813';
const ai = new GoogleGenAI({ vertexai: true, project, location });
const live = process.env.GEMINI_LIVE_MODEL ?? 'gemini-3.8-live';
console.log(`project ${project}, location ${location}`);

try {
  const r = await ai.models.embedContent({ model: process.env.GEMINI_EMBED_MODEL ?? 'gemini-embedding-001', contents: ['spindle overtemperature'], config: { taskType: 'RETRIEVAL_DOCUMENT', outputDimensionality: 768 } });
  console.log('embed OK, dims', r.embeddings?.[0]?.values?.length);
} catch (e: any) { console.log('embed FAIL', e.status, String(e.message).slice(0, 250)); }

try {
  const names: string[] = [];
  const pager = await ai.models.list({ config: { pageSize: 200, queryBase: true } });
  for await (const m of pager) names.push(m.name ?? '');
  console.log(`base models listed: ${names.length}`);
  console.log(names.filter((n) => /live|native-audio|embedding|flash/i.test(n)).map((n) => n.replace(/^.*models\//, '  ')).join('\n'));
} catch (e: any) { console.log('list FAIL', e.status, String(e.message).slice(0, 250)); }

await new Promise<void>(async (resolve) => {
  const t = setTimeout(() => { console.log('live: timeout'); resolve(); }, 25000);
  try {
    let out = '';
    const s = await ai.live.connect({
      model: live,
      config: { responseModalities: [Modality.AUDIO], outputAudioTranscription: {} },
      callbacks: {
        onmessage: (m) => {
          if (m.serverContent?.outputTranscription?.text) out += m.serverContent.outputTranscription.text;
          if (m.serverContent?.turnComplete) { console.log('live OK:', out.trim().slice(0, 200)); clearTimeout(t); s.close(); resolve(); }
        },
        onerror: (e: any) => console.log('live error', e?.message),
        onclose: (e: any) => { if (e.code !== 1000) console.log('live closed', e.code, e.reason); clearTimeout(t); resolve(); },
      },
    });
    console.log(`live connected (${live})`);
    s.sendRealtimeInput({ text: 'Say namaste in one short sentence.' });
  } catch (e: any) { console.log('live FAIL', String(e.message).slice(0, 250)); clearTimeout(t); resolve(); }
});
