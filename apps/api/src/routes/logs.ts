// Logs dashboard: system events, voice sessions (full replay), tool calls, notifications.
import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/client.js';
import { sourcesOf } from '../tools/run.js';

export const logsRouter = Router();

logsRouter.get('/logs/events', async (req, res) => {
  const q = z.object({ category: z.string().optional(), level: z.string().optional(), q: z.string().optional(), limit: z.coerce.number().int().min(1).max(1000).default(300) }).parse(req.query);
  const rows = (await pool.query(
    `SELECT e.id, e.at, e.level, e.category, e.message, e.session_id, e.user_id, u.name AS user_name, e.ref, e.data
     FROM ops.event_log e LEFT JOIN ops.users u ON u.id = e.user_id
     WHERE ($1::text IS NULL OR e.category = $1) AND ($2::text IS NULL OR e.level = $2) AND ($3::text IS NULL OR e.message ILIKE '%'||$3||'%' OR e.ref ILIKE '%'||$3||'%')
     ORDER BY e.at DESC LIMIT $4`,
    [q.category || null, q.level || null, q.q || null, q.limit],
  )).rows;
  res.json(rows);
});

// Control room backfill: the latest transcript lines and tool calls, oldest first.
logsRouter.get('/logs/recent', async (_req, res) => {
  const [t, a] = await Promise.all([
    pool.query(`SELECT who, text, lang, at, session_id FROM ops.transcripts ORDER BY at DESC LIMIT 80`),
    pool.query(`SELECT tool, args, result, ok, latency_ms, at FROM ops.audit_log ORDER BY at DESC LIMIT 60`),
  ]);
  res.json({
    lines: t.rows.reverse().map((r) => ({ who: r.who, text: r.text, lang: r.lang ?? undefined, at: r.at, sessionId: r.session_id })),
    calls: a.rows.reverse().map((r) => ({ name: r.tool, args: r.args, result: r.result, ok: r.ok, latencyMs: r.latency_ms, at: r.at, sources: r.ok ? sourcesOf(r.tool, r.result) : undefined })),
  });
});

logsRouter.get('/logs/sessions', async (_req, res) => {
  const rows = (await pool.query(
    `SELECT s.id, s.started_at, s.ended_at, round(s.minutes, 2) AS minutes, s.machine_id, s.user_id, u.name AS user_name, u.role,
            (SELECT count(*) FROM ops.transcripts t WHERE t.session_id = s.id AND t.who = 'worker')::int AS worker_lines,
            (SELECT count(*) FROM ops.audit_log a WHERE a.session_id = s.id)::int AS tool_calls,
            (SELECT count(*) FROM ops.pending_actions p WHERE p.session_id = s.id AND p.status = 'committed')::int AS actions,
            (SELECT count(*) FROM ops.photos p WHERE p.session_id = s.id)::int AS photos,
            (SELECT round(avg(voice_latency_ms)) FROM ops.turn_metrics m WHERE m.session_id = s.id)::int AS avg_latency_ms,
            (SELECT string_agg(DISTINCT t.lang, ',') FROM ops.transcripts t WHERE t.session_id = s.id AND t.who = 'worker') AS langs
     FROM ops.sessions s LEFT JOIN ops.users u ON u.id = s.user_id ORDER BY s.started_at DESC LIMIT 100`,
  )).rows;
  res.json(rows);
});

/** One session as a single ordered timeline: what was said, which tools ran, what was committed, photos, system events. */
logsRouter.get('/logs/sessions/:id', async (req, res) => {
  const id = req.params.id;
  if (!/^[0-9a-f-]{36}$/.test(id)) return res.status(400).json({ error: 'bad id' });
  const s = (await pool.query(`SELECT s.*, u.name AS user_name, u.role, m.name AS machine_name FROM ops.sessions s LEFT JOIN ops.users u ON u.id = s.user_id LEFT JOIN ops.machines m ON m.id = s.machine_id WHERE s.id = $1`, [id])).rows[0];
  if (!s) return res.status(404).json({ error: 'not found' });
  const [tr, tools, events, photos, metrics] = await Promise.all([
    pool.query(`SELECT 'say' AS kind, who, text, lang, at FROM ops.transcripts WHERE session_id = $1`, [id]),
    pool.query(`SELECT 'tool' AS kind, tool, args, result, ok, latency_ms, at FROM ops.audit_log WHERE session_id = $1`, [id]),
    pool.query(`SELECT 'event' AS kind, level, category, message, ref, at FROM ops.event_log WHERE session_id = $1`, [id]),
    pool.query(`SELECT 'photo' AS kind, id, caption, work_order_id, at FROM ops.photos WHERE session_id = $1`, [id]),
    pool.query(`SELECT 'turn' AS kind, turn_no, lang, voice_latency_ms, tool_latency_ms, interrupted, at FROM ops.turn_metrics WHERE session_id = $1`, [id]),
  ]);
  const timeline = [...tr.rows, ...tools.rows, ...events.rows, ...photos.rows, ...metrics.rows].sort((a, b) => +new Date(a.at) - +new Date(b.at));
  const kbDoc = (await pool.query(`SELECT id FROM kb.documents WHERE uri = $1`, [`live:session:${id}`])).rows[0]?.id ?? null;
  res.json({ session: { ...s, resume_handle: undefined, kb_doc: kbDoc }, timeline });
});

logsRouter.get('/logs/tools', async (req, res) => {
  const q = z.object({ tool: z.string().optional(), ok: z.enum(['true', 'false']).optional(), limit: z.coerce.number().int().min(1).max(500).default(200) }).parse(req.query);
  const rows = (await pool.query(
    `SELECT a.id, a.at, a.session_id, a.user_id, u.name AS user_name, a.tool, a.args, a.result, a.ok, a.latency_ms
     FROM ops.audit_log a LEFT JOIN ops.users u ON u.id = a.user_id
     WHERE ($1::text IS NULL OR a.tool = $1) AND ($2::boolean IS NULL OR a.ok = $2) ORDER BY a.at DESC LIMIT $3`,
    [q.tool || null, q.ok ?? null, q.limit],
  )).rows;
  const stats = (await pool.query(`SELECT tool, count(*)::int AS calls, count(*) FILTER (WHERE NOT ok)::int AS failed,
      round(percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms))::int AS p50 FROM ops.audit_log GROUP BY tool ORDER BY calls DESC`)).rows;
  res.json({ rows, stats });
});

logsRouter.get('/logs/notifications', async (_req, res) => {
  res.json((await pool.query(`SELECT * FROM ops.notifications ORDER BY at DESC LIMIT 200`)).rows);
});
