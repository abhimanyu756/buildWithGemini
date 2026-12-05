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
