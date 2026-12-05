import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config.js';
import { pool } from '../db/client.js';
import { emitFor } from '../realtime/events.js';
import { reviewKnowledgeEntry } from '../systems/knowledge.js';
import { minutesToday } from '../usage/liveUsage.js';

export const adminRouter = Router();

adminRouter.get('/machines', async (_req, res) => {
  res.json((await pool.query('SELECT id, name, model, line, criticality FROM ops.machines ORDER BY id')).rows);
});
adminRouter.get('/users', async (_req, res) => {
  res.json((await pool.query('SELECT id, name, role, languages, shift FROM ops.users ORDER BY id')).rows);
});

// Live plant-systems snapshot for the control room.
adminRouter.get('/state', async (_req, res) => {
  const [wos, res_, ncrs, kb, permits, prs, stock] = await Promise.all([
    pool.query(`SELECT w.id, w.machine_id, w.type, w.priority, w.status, left(w.symptom, 90) AS symptom, u.name AS assigned_to, w.opened_at
                FROM cmms.work_orders w LEFT JOIN ops.users u ON u.id = w.assigned_to WHERE w.id LIKE 'WO-%' ORDER BY w.opened_at DESC LIMIT 10`),
    pool.query(`SELECT * FROM inv.reservations ORDER BY at DESC LIMIT 8`),
    pool.query(`SELECT id, part_no, batch_no, defect, qty, status, batch_hold, at FROM qms.ncrs ORDER BY at DESC LIMIT 6`),
    pool.query(`SELECT k.id, k.machine_id, k.symptom, k.root_cause, k.status, u.name AS spoken_by, k.created_at FROM kb.knowledge_entries k LEFT JOIN ops.users u ON u.id = k.spoken_by ORDER BY k.created_at DESC LIMIT 8`),
    pool.query(`SELECT * FROM ehs.permits ORDER BY issued_at DESC LIMIT 5`),
    pool.query(`SELECT * FROM inv.purchase_requests ORDER BY at DESC LIMIT 5`),
    pool.query(`SELECT p.part_no, p.description, s.on_hand, s.reserved, s.on_hand - s.reserved AS available FROM inv.parts p JOIN inv.stock s USING (part_no)
                WHERE p.part_no IN (SELECT part_no FROM inv.reservations UNION SELECT part_no FROM inv.purchase_requests UNION SELECT '6205-2RS' UNION SELECT 'SB-8M-1200')
                ORDER BY p.part_no`),
  ]);
  const audit = (await pool.query(`SELECT count(*)::int AS n FROM ops.audit_log WHERE at::date = current_date`)).rows[0].n;
  res.json({ workOrders: wos.rows, reservations: res_.rows, ncrs: ncrs.rows, knowledge: kb.rows, permits: permits.rows, purchaseRequests: prs.rows, stock: stock.rows, auditToday: audit });
});

adminRouter.post('/metrics/turn', async (req, res) => {
  const p = z.object({
    sessionId: z.string().uuid(), turnNo: z.number().int(), lang: z.string().optional(),
    voiceMs: z.number().int().nullable(), toolMs: z.number().int().nullable(), interrupted: z.boolean(),
  }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: p.error.message });
  const m = p.data;
  await pool.query('INSERT INTO ops.turn_metrics (session_id, turn_no, lang, voice_latency_ms, tool_latency_ms, interrupted) VALUES ($1,$2,$3,$4,$5,$6)',
    [m.sessionId, m.turnNo, m.lang ?? null, m.voiceMs, m.toolMs, m.interrupted]);
  emitFor(m.sessionId)('turn_metric', { sessionId: m.sessionId, voiceMs: m.voiceMs, toolMs: m.toolMs, interrupted: m.interrupted, at: new Date().toISOString() });
  res.json({ ok: true });
});

adminRouter.get('/metrics/summary', async (_req, res) => {
  const v = (await pool.query(`
    SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY voice_latency_ms) AS p50,
           percentile_cont(0.95) WITHIN GROUP (ORDER BY voice_latency_ms) AS p95,
           count(*) FILTER (WHERE interrupted)::int AS interruptions, count(*)::int AS turns,
           (SELECT voice_latency_ms FROM ops.turn_metrics WHERE voice_latency_ms IS NOT NULL ORDER BY at DESC LIMIT 1) AS last
    FROM ops.turn_metrics WHERE at::date = current_date AND voice_latency_ms IS NOT NULL`)).rows[0];
  const t = (await pool.query(`SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms) AS p50 FROM ops.audit_log WHERE at::date = current_date`)).rows[0];
  const intr = (await pool.query(`SELECT count(*)::int AS n FROM ops.turn_metrics WHERE interrupted AND at::date = current_date`)).rows[0].n;
  res.json({
    voice: { last: v.last ?? null, p50: v.p50 ? Math.round(v.p50) : null, p95: v.p95 ? Math.round(v.p95) : null, turns: v.turns },
    toolP50: t.p50 ? Math.round(t.p50) : null,
    interruptions: intr,
    minutesToday: Number((await minutesToday()).toFixed(2)),
    cap: env.DAILY_LIVE_MINUTES_CAP,
  });
});

// Supervisor review of captured fixes + repeat failures.
adminRouter.get('/review', async (_req, res) => {
  const entries = (await pool.query(`SELECT k.*, u.name AS spoken_by_name, m.name AS machine_name FROM kb.knowledge_entries k
    LEFT JOIN ops.users u ON u.id = k.spoken_by LEFT JOIN ops.machines m ON m.id = k.machine_id ORDER BY k.status = 'pending' DESC, k.created_at DESC LIMIT 30`)).rows;
  const repeats = (await pool.query(`SELECT machine_id, alarm_code, count(*)::int AS n, array_agg(replace(id,'T-','#') ORDER BY opened_at) AS tickets
    FROM cmms.work_orders WHERE alarm_code IS NOT NULL AND opened_at > now() - interval '90 days' GROUP BY 1,2 HAVING count(*) >= 3 ORDER BY n DESC`)).rows;
  res.json({ entries, repeats });
});
adminRouter.post('/review/:id', async (req, res) => {
  const p = z.object({ decision: z.enum(['approved', 'rejected']), by: z.string() }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: p.error.message });
  const ok = await reviewKnowledgeEntry(req.params.id, p.data.decision, p.data.by);
  res.status(ok ? 200 : 409).json({ ok });
});
