// Captured fixes -> kb.documents (type 'fix') + one chunk, searchable immediately as "unverified".
import type pg from 'pg';
import { pool, type Db } from '../db/client.js';
import { hasGemini } from '../lib/gemini.js';
import { log } from '../lib/log.js';
import { embedTexts, sha, toPgVector } from '../retrieval/embed.js';

export async function indexKnowledgeEntry(c: Db, id: string) {
  const e = (
    await c.query(
      `SELECT k.*, m.model, m.name AS machine_name FROM kb.knowledge_entries k JOIN ops.machines m ON m.id = k.machine_id WHERE k.id = $1`,
      [id],
    )
  ).rows[0];
  if (!e) return;
  const text = `[${e.model}] Captured fix ${id} on ${e.machine_id} ${e.machine_name}\nSymptom: ${e.symptom}\nRoot cause: ${e.root_cause}\nFix: ${e.fix_steps}`;
  await c.query('DELETE FROM kb.documents WHERE id = $1', [id]);
  if (e.status === 'rejected') return;
  await c.query(`INSERT INTO kb.documents (id, type, machine_model, title, language) VALUES ($1,'fix',$2,$3,$4)`, [id, e.model, `Captured fix ${id}`, e.language ?? 'en']);
  const cached = (await c.query('SELECT embedding FROM kb.embedding_cache WHERE content_hash = $1', [sha(text)])).rows[0];
  await c.query(
    `INSERT INTO kb.chunks (document_id, machine_model, machine_id, section, citation, text, content_hash, language, approved, doc_date, embedding)
     VALUES ($1,$2,$3,'Captured fix',$4,$5,$6,'en',$7,current_date,$8) ON CONFLICT (content_hash) DO NOTHING`,
    [id, e.model, e.machine_id, `Fix ${id}${e.status === 'approved' ? '' : ' (unverified)'}`, text, sha(text), e.status === 'approved', cached?.embedding ?? null],
  );
  setImmediate(() => embedMissingChunks().catch((err) => log.warn({ err: err.message }, 'background embed failed')));
}

/** Embeds chunks that have no vector yet (captured fixes). Outside any request transaction. */
export async function embedMissingChunks() {
  if (!hasGemini()) return;
  const rows = (await pool.query('SELECT id, text, content_hash FROM kb.chunks WHERE embedding IS NULL LIMIT 50')).rows;
  if (!rows.length) return;
  const vecs = await embedTexts(rows.map((r) => r.text), 'RETRIEVAL_DOCUMENT');
  for (let i = 0; i < rows.length; i++) {
    const v = toPgVector(vecs[i]);
    await pool.query('INSERT INTO kb.embedding_cache VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [rows[i].content_hash, 'gemini-embedding-001', v]);
    await pool.query('UPDATE kb.chunks SET embedding = $2 WHERE id = $1', [rows[i].id, v]);
  }
}

export async function reviewKnowledgeEntry(id: string, decision: 'approved' | 'rejected', by: string, c?: pg.PoolClient) {
  const db = c ?? pool;
  const r = await db.query(`UPDATE kb.knowledge_entries SET status = $2, approved_by = $3 WHERE id = $1 AND status = 'pending' RETURNING id`, [id, decision, by]);
  if (!r.rowCount) return false;
  await indexKnowledgeEntry(db, id);
  return true;
}

// ---------------------------------------------------------------- knowledge from live operations
// Work orders (raised by voice or dashboard) become 'ticket' documents; voice sessions become 'chat' documents.
// Both are marked uri 'live:...' so seeding can reset them, and are embedded in the background.

interface LiveChunk { citation: string; section?: string; text: string; machineId?: string | null; approved: boolean; date?: string | null }

async function upsertLiveDoc(c: Db, d: { id: string; type: 'ticket' | 'chat'; model: string | null; title: string; language: string; uri: string; chunks: LiveChunk[] }) {
  await c.query('DELETE FROM kb.documents WHERE id = $1', [d.id]); // cascades to chunks
  if (!d.chunks.length) return 0;
  await c.query('INSERT INTO kb.documents (id, type, machine_model, title, language, uri) VALUES ($1,$2,$3,$4,$5,$6)', [d.id, d.type, d.model, d.title, d.language, d.uri]);
  for (const ch of d.chunks) {
    const h = sha(ch.text);
    const cached = (await c.query('SELECT embedding FROM kb.embedding_cache WHERE content_hash = $1', [h])).rows[0];
    await c.query(
      `INSERT INTO kb.chunks (document_id, machine_model, machine_id, section, citation, text, content_hash, language, approved, doc_date, embedding)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,coalesce($10::date, current_date),$11) ON CONFLICT (content_hash) DO NOTHING`,
      [d.id, d.model, ch.machineId ?? null, ch.section ?? null, ch.citation, ch.text, h, d.language, ch.approved, ch.date ?? null, cached?.embedding ?? null],
    );
  }
  setImmediate(() => embedMissingChunks().catch((err) => log.warn({ err: err.message }, 'background embed failed')));
  return d.chunks.length;
}

/** (Re)index one work order as a searchable ticket: symptom, notes, root cause, resolution, timeline. */
export async function indexWorkOrder(c: Db, woId: string) {
  const w = (
    await c.query(
      `SELECT w.*, m.model, m.name AS machine_name, u.name AS assignee FROM cmms.work_orders w
       LEFT JOIN ops.machines m ON m.id = w.machine_id LEFT JOIN ops.users u ON u.id = w.assigned_to WHERE w.id = $1`,
      [woId],
    )
  ).rows[0];
  if (!w || !w.id.startsWith('WO-')) return 0;
  const events = (await c.query(`SELECT type, text, at::date AS d FROM cmms.work_order_events WHERE work_order_id = $1 ORDER BY at`, [woId])).rows;
  const lines = [
    `[${w.model ?? ''}] Work order ${w.id} on ${w.machine_id} ${w.machine_name ?? ''}: ${w.type}, ${w.priority} priority, status ${w.status}.`,
    w.alarm_code ? `Alarm: ${w.alarm_code}.` : '',
    `Symptom: ${w.symptom ?? ''}`,
    w.notes ? `Notes: ${w.notes}` : '',
    w.root_cause ? `Root cause: ${w.root_cause}` : '',
    w.resolution ? `Resolution: ${w.resolution}` : '',
    events.length ? `Timeline: ${events.map((e) => `${e.d} ${e.type}: ${e.text ?? ''}`).join('; ')}` : '',
  ].filter(Boolean);
  return upsertLiveDoc(c, {
    id: w.id, type: 'ticket', model: w.model ?? null, title: `Work order ${w.id} (${w.status})`, language: 'en', uri: `live:wo:${w.id}`,
    chunks: [{ citation: `Ticket ${w.id}${w.status === 'closed' ? '' : ` (${w.status.replace('_', ' ')})`}`, section: w.alarm_code ?? w.type, text: lines.join('\n'), machineId: w.machine_id, approved: true, date: new Date(w.opened_at).toISOString().slice(0, 10) }],
  });
}

/** Index a voice session as a chat: what the worker said, plus the records it produced. Unverified until reviewed. */
export async function indexSession(sessionId: string) {
  const s = (
    await pool.query(
      `SELECT s.id, s.started_at, s.machine_id, m.model, m.name AS machine_name, u.name AS user_name FROM ops.sessions s
       LEFT JOIN ops.machines m ON m.id = s.machine_id LEFT JOIN ops.users u ON u.id = s.user_id WHERE s.id = $1`,
      [sessionId],
    )
  ).rows[0];
  if (!s) return 0;
  const worker = (await pool.query(`SELECT text, lang FROM ops.transcripts WHERE session_id = $1 AND who = 'worker' ORDER BY at`, [sessionId])).rows;
  const words = worker.map((r) => r.text).join(' ').split(/\s+/).filter(Boolean);
  if (words.length < 8) return 0; // too little said to be useful knowledge
  const actions = (await pool.query(`SELECT tool, result FROM ops.pending_actions WHERE session_id = $1 AND status = 'committed' ORDER BY created_at`, [sessionId])).rows;
  const date = new Date(s.started_at).toISOString().slice(0, 10);
  const docId = `CHAT-${String(sessionId).slice(0, 8).toUpperCase()}`;
  const head = `[${s.model ?? ''}] Voice chat ${date}, ${s.user_name ?? ''} at ${s.machine_id ?? ''} ${s.machine_name ?? ''}.`;
  const tail = actions.length ? `\nRecords created: ${actions.map((a) => `${a.result?.kind ?? a.tool} ${a.result?.id ?? a.result?.work_order_id ?? ''}`).join(', ')}` : '';
  const chunks: LiveChunk[] = [];
  for (let i = 0; i < words.length; i += 220) {
    chunks.push({ citation: `Voice chat ${date} · ${s.user_name ?? ''}`, section: s.machine_id ?? undefined, text: `${head}\nWorker said: ${words.slice(i, i + 240).join(' ')}${i + 220 >= words.length ? tail : ''}`, machineId: s.machine_id, approved: false, date });
  }
  const lang = worker.find((r) => r.lang)?.lang?.toLowerCase() ?? 'en';
  return upsertLiveDoc(pool, { id: docId, type: 'chat', model: s.model ?? null, title: `Voice chat ${date} — ${s.user_name ?? ''} at ${s.machine_id ?? ''}`, language: lang, uri: `live:session:${sessionId}`, chunks });
}

/** Work orders that exist but are not yet in the knowledge base (created before indexing existed, or seeded). */
export async function backfillWorkOrders() {
  const ids = (await pool.query(`SELECT w.id FROM cmms.work_orders w LEFT JOIN kb.documents d ON d.id = w.id WHERE w.id LIKE 'WO-%' AND d.id IS NULL`)).rows.map((r) => r.id);
  for (const id of ids) await indexWorkOrder(pool, id);
  return ids.length;
}
