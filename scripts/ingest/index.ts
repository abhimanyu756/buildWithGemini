// Ingestion: data/ -> kb.documents, kb.chunks (+ embeddings), kb.alarm_codes.
//   npm run ingest -- --dry-run          counts + token/cost estimate, no API calls, no writes
//   npm run ingest -- --only tickets     one source type
//   npm run ingest -- --no-embed         write chunks without embeddings (keyword search only)
//   npm run ingest -- --llm-tables       extract alarm tables with Gemini Flash instead of the markdown parser
import 'dotenv/config';
import pg from 'pg';
import { chats, manuals, opls, quality, sops, tickets, type Chunk, type Doc } from './sources.js';
import { embedTexts, sha, toPgVector } from '../../apps/api/src/retrieval/embed.js';
import { extractAlarmTablesWithFlash } from './extract-tables.js';

const args = process.argv.slice(2);
const flag = (f: string) => args.includes(f);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1].split(',') : null;
const dryRun = flag('--dry-run');
const noEmbed = flag('--no-embed') || !process.env.GEMINI_API_KEY;

const sources = { manuals, tickets, chats, opls, sops, quality } as const;
type SourceName = keyof typeof sources;
const selected = (Object.keys(sources) as SourceName[]).filter((s) => !only || only.includes(s));

const docs: Doc[] = [];
const chunks: Chunk[] = [];
let alarms: ReturnType<typeof manuals>['alarms'] = [];
let pages: ReturnType<typeof manuals>['pages'] = [];
for (const s of selected) {
  const r = sources[s]() as any;
  docs.push(...r.docs);
  chunks.push(...r.chunks);
  if (s === 'manuals') ({ alarms, pages } = r);
}

const estTokens = chunks.reduce((a, c) => a + Math.ceil(c.text.length / 3.5), 0);
console.log(`sources: ${selected.join(', ')}`);
console.log(`documents: ${docs.length}, chunks: ${chunks.length}, alarm codes: ${alarms.length}`);
console.log(`estimated embedding tokens: ~${estTokens.toLocaleString()} (gemini-embedding-001 ≈ $0.15/1M → ~$${((estTokens / 1e6) * 0.15).toFixed(4)})`);
if (dryRun) process.exit(0);

const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();

if (flag('--llm-tables') && pages.length) {
  alarms = await extractAlarmTablesWithFlash(pages);
  console.log(`Flash extracted ${alarms.length} alarm rows`);
}

// Embeddings: reuse cache by content hash, embed only what's missing.
const hashes = chunks.map((c) => sha(c.text));
const cached = new Map<string, string>(
  (await db.query('SELECT content_hash, embedding::text AS e FROM kb.embedding_cache WHERE content_hash = ANY($1)', [hashes])).rows.map((r) => [r.content_hash, r.e]),
);
const missing = chunks.map((c, i) => ({ c, h: hashes[i] })).filter((x) => !cached.has(x.h));
console.log(`embedding cache: ${cached.size} hit, ${missing.length} to embed${noEmbed ? ' (skipped: --no-embed or no GEMINI_API_KEY)' : ''}`);
if (!noEmbed && missing.length) {
  const uniq = [...new Map(missing.map((m) => [m.h, m.c.text])).entries()];
  const vecs = await embedTexts(uniq.map(([, t]) => t), 'RETRIEVAL_DOCUMENT');
  for (let i = 0; i < uniq.length; i++) {
    const v = toPgVector(vecs[i]);
    await db.query('INSERT INTO kb.embedding_cache VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [uniq[i][0], process.env.GEMINI_EMBED_MODEL ?? 'gemini-embedding-001', v]);
    cached.set(uniq[i][0], v);
  }
  console.log(`embedded ${uniq.length} chunks`);
}

await db.query('BEGIN');
try {
  const docIds = docs.map((d) => d.id);
  await db.query('DELETE FROM kb.documents WHERE id = ANY($1)', [docIds]); // cascades to chunks
  for (const d of docs)
    await db.query('INSERT INTO kb.documents (id,type,machine_model,title,language,uri) VALUES ($1,$2,$3,$4,$5,$6)', [d.id, d.type, d.machine_model, d.title, d.language, d.uri]);
  let n = 0;
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    const r = await db.query(
      `INSERT INTO kb.chunks (document_id,machine_model,machine_id,section,page,citation,text,content_hash,language,doc_date,embedding)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::vector) ON CONFLICT (content_hash) DO NOTHING`,
      [c.document_id, c.machine_model, c.machine_id, c.section, c.page, c.citation, c.text, hashes[i], c.language, c.doc_date, cached.get(hashes[i]) ?? null],
    );
    n += r.rowCount ?? 0;
  }
  if (selected.includes('manuals')) {
    await db.query('DELETE FROM kb.alarm_codes');
    for (const a of alarms)
      await db.query('INSERT INTO kb.alarm_codes VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING', [a.machine_model, a.code, a.message, a.cause, a.remedy, a.manual_ref]);
  }
  await db.query('COMMIT');
  console.log(`wrote ${docs.length} documents, ${n} chunks${selected.includes('manuals') ? `, ${alarms.length} alarm codes` : ''}`);
} catch (e) {
  await db.query('ROLLBACK');
  throw e;
} finally {
  await db.end();
}
