// Knowledge base browser: what is indexed, full documents for clickable citations, and search.
import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/client.js';
import { search } from '../retrieval/hybrid.js';

export const kbRouter = Router();

kbRouter.get('/kb/stats', async (_req, res) => {
  const byType = (await pool.query(
    `SELECT d.type, count(DISTINCT d.id)::int AS documents, count(c.id)::int AS chunks, count(c.embedding)::int AS embedded,
            count(DISTINCT d.id) FILTER (WHERE d.uri LIKE 'live:%')::int AS learned
     FROM kb.documents d LEFT JOIN kb.chunks c ON c.document_id = d.id GROUP BY d.type ORDER BY chunks DESC`,
  )).rows;
  const langs = (await pool.query(`SELECT coalesce(language,'en') AS language, count(*)::int AS chunks FROM kb.chunks GROUP BY 1 ORDER BY 2 DESC`)).rows;
  const alarms = (await pool.query(`SELECT count(*)::int AS n FROM kb.alarm_codes`)).rows[0].n;
  const idx = (await pool.query(`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'kb' AND tablename = 'chunks' AND indexname IN ('chunks_embedding_hnsw','chunks_tsv')`)).rows;
  res.json({ byType, langs, alarmCodes: alarms, indexes: idx, embedding: { model: process.env.GEMINI_EMBED_MODEL ?? 'gemini-embedding-001', dims: 768 } });
});

kbRouter.get('/kb/docs', async (req, res) => {
  const q = z.object({ type: z.string().optional(), q: z.string().optional() }).parse(req.query);
  const rows = (await pool.query(
    `SELECT d.id, d.type, d.title, d.machine_model, d.language, d.uri LIKE 'live:%' AS learned, d.created_at, count(c.id)::int AS chunks,
            bool_and(c.approved) AS approved
     FROM kb.documents d LEFT JOIN kb.chunks c ON c.document_id = d.id
     WHERE ($1::text IS NULL OR d.type = $1) AND ($2::text IS NULL OR d.title ILIKE '%'||$2||'%' OR d.id ILIKE '%'||$2||'%')
     GROUP BY d.id ORDER BY d.created_at DESC, d.id LIMIT 300`,
    [q.type || null, q.q || null],
  )).rows;
  res.json(rows);
});

kbRouter.get('/kb/doc/:id', async (req, res) => {
  const d = (await pool.query(`SELECT id, type, title, machine_model, language, uri, created_at FROM kb.documents WHERE id = $1`, [req.params.id])).rows[0];
  if (!d) return res.status(404).json({ error: 'not found' });
  // Large documents (the legacy ticket export) are windowed around the requested chunk.
  const focus = Number(req.query.chunk) || null;
  const total = (await pool.query(`SELECT count(*)::int AS n FROM kb.chunks WHERE document_id = $1`, [d.id])).rows[0].n;
  const chunks = (await pool.query(
    total > 40 && focus
      ? `SELECT id, section, page, citation, text, language, approved, doc_date FROM kb.chunks WHERE document_id = $1 AND id BETWEEN $2 - 3 AND $2 + 3 ORDER BY id`
      : `SELECT id, section, page, citation, text, language, approved, doc_date FROM kb.chunks WHERE document_id = $1 ORDER BY id LIMIT 80`,
    total > 40 && focus ? [d.id, focus] : [d.id],
  )).rows;
  res.json({ ...d, learned: String(d.uri ?? '').startsWith('live:'), total_chunks: total, chunks });
});

/** Citation text (as spoken/shown) -> document + chunk, for sources that came without ids (alarm table, ticket list). */
kbRouter.get('/kb/resolve', async (req, res) => {
  const cit = String(req.query.citation ?? '').trim();
  if (!cit) return res.status(400).json({ error: 'citation required' });
  const t = cit.match(/(?:Ticket\s*)?#(\d{3,5})/i);
  const wo = cit.match(/WO-\d+/i);
  const r = (await pool.query(
    `SELECT id, document_id FROM kb.chunks WHERE citation = $1
     UNION ALL SELECT id, document_id FROM kb.chunks WHERE $2::text IS NOT NULL AND citation ILIKE 'Ticket #'||$2||'%'
     UNION ALL SELECT id, document_id FROM kb.chunks WHERE $3::text IS NOT NULL AND document_id = upper($3)
     UNION ALL SELECT id, document_id FROM kb.chunks WHERE citation ILIKE $1||'%'
     UNION ALL SELECT id, document_id FROM kb.chunks WHERE $1 ILIKE citation||'%'
     LIMIT 1`,
    [cit, t?.[1] ?? null, wo?.[0] ?? null],
  )).rows[0];
  // Alarm-table citations look like "Manual HMC-500 §7.3": match the manual's section.
  if (!r) {
    const m = cit.match(/([A-Z]{1,4}-\d{2,4}[A-Z]?)\s*§\s*([\d.]+)/i);
    if (m) {
      const s = (await pool.query(`SELECT id, document_id FROM kb.chunks WHERE machine_model = upper($1) AND (citation ILIKE '%§'||$2||' %' OR citation ILIKE '%§'||$2) ORDER BY id LIMIT 1`, [m[1], m[2]])).rows[0];
      if (s) return res.json({ docId: s.document_id, chunkId: Number(s.id) });
    }
    return res.status(404).json({ error: 'not found' });
  }
  res.json({ docId: r.document_id, chunkId: Number(r.id) });
});

kbRouter.get('/kb/search', async (req, res) => {
  const q = z.object({ q: z.string().min(2), machine: z.string().optional(), type: z.string().optional() }).parse(req.query);
  res.json(await search({ queryEn: q.q, machineId: q.machine || undefined, sourceTypes: q.type ? [q.type] : undefined, k: 10 }));
});
