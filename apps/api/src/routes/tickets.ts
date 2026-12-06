// Ticket dashboard: work orders and every other record the agent can raise, plus mock actions on them.
import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/client.js';
import { actionCatalog, runAction } from '../systems/actions.js';
import { ToolError } from '../tools/registry.js';

export const ticketsRouter = Router();

ticketsRouter.get('/tickets/summary', async (_req, res) => {
  const r = (await pool.query(`
    SELECT count(*) FILTER (WHERE status <> 'closed')::int AS open,
           count(*) FILTER (WHERE status <> 'closed' AND priority IN ('high','critical'))::int AS urgent,
           count(*) FILTER (WHERE status = 'waiting_parts')::int AS waiting_parts,
           count(*) FILTER (WHERE status = 'in_progress')::int AS in_progress,
           count(*) FILTER (WHERE session_id IS NOT NULL)::int AS by_voice,
           count(*) FILTER (WHERE closed_at::date = current_date)::int AS closed_today,
           round(avg(EXTRACT(EPOCH FROM (closed_at - opened_at))/60) FILTER (WHERE closed_at IS NOT NULL AND opened_at > now() - interval '90 days'))::int AS mttr_min
    FROM cmms.work_orders WHERE id LIKE 'WO-%' OR opened_at > now() - interval '90 days'`)).rows[0];
  const other = (await pool.query(`SELECT
      (SELECT count(*) FROM inv.reservations WHERE status = 'reserved')::int AS reservations,
      (SELECT count(*) FROM inv.purchase_requests WHERE status NOT IN ('received','rejected'))::int AS purchase_requests,
      (SELECT count(*) FROM qms.ncrs WHERE status <> 'closed')::int AS ncrs,
      (SELECT count(*) FROM ehs.permits WHERE closed_at IS NULL)::int AS permits,
      (SELECT count(*) FROM ehs.incidents WHERE status <> 'closed')::int AS incidents,
      (SELECT count(*) FROM kb.knowledge_entries WHERE status = 'pending')::int AS fixes_pending,
      (SELECT count(*) FROM inv.stock s JOIN inv.parts p USING (part_no) WHERE s.on_hand - s.reserved <= p.reorder_level)::int AS low_stock`)).rows[0];
  res.json({ ...r, ...other, actions: actionCatalog });
});

ticketsRouter.get('/tickets/work-orders', async (req, res) => {
  const q = z.object({
    status: z.string().optional(), priority: z.string().optional(), machine: z.string().optional(),
    source: z.enum(['voice', 'all', 'live']).default('live'), q: z.string().optional(),
  }).parse(req.query);
  const rows = (await pool.query(
    `SELECT w.id, w.machine_id, m.name AS machine_name, m.model, w.type, w.priority, w.status, w.symptom, w.alarm_code,
            w.assigned_to, u.name AS assignee, cu.name AS created_by_name, w.opened_at, w.closed_at, w.session_id IS NOT NULL AS by_voice, w.vendor_ref,
            (SELECT count(*) FROM ops.photos p WHERE p.work_order_id = w.id)::int AS photos,
            (SELECT max(at) FROM cmms.work_order_events e WHERE e.work_order_id = w.id) AS last_event
     FROM cmms.work_orders w LEFT JOIN ops.machines m ON m.id = w.machine_id LEFT JOIN ops.users u ON u.id = w.assigned_to LEFT JOIN ops.users cu ON cu.id = w.created_by
     WHERE ($1::text IS NULL OR w.status = $1) AND ($2::text IS NULL OR w.priority = $2) AND ($3::text IS NULL OR w.machine_id = $3)
       AND ($4 = 'all' OR ($4 = 'voice' AND w.session_id IS NOT NULL) OR ($4 = 'live' AND w.id LIKE 'WO-%'))
       AND ($5::text IS NULL OR w.id ILIKE '%'||$5||'%' OR w.symptom ILIKE '%'||$5||'%' OR w.alarm_code ILIKE '%'||$5||'%')
     ORDER BY (w.status = 'closed'), array_position(ARRAY['critical','high','medium','low'], w.priority), w.opened_at DESC LIMIT 200`,
    [q.status || null, q.priority || null, q.machine || null, q.source, q.q || null],
  )).rows;
  res.json(rows);
});

ticketsRouter.get('/tickets/work-orders/:id', async (req, res) => {
  const id = req.params.id;
  const w = (await pool.query(
    `SELECT w.*, m.name AS machine_name, m.model, m.line, m.criticality, u.name AS assignee, u.phone AS assignee_phone, cu.name AS created_by_name
     FROM cmms.work_orders w LEFT JOIN ops.machines m ON m.id = w.machine_id LEFT JOIN ops.users u ON u.id = w.assigned_to LEFT JOIN ops.users cu ON cu.id = w.created_by WHERE w.id = $1`, [id])).rows[0];
  if (!w) return res.status(404).json({ error: 'not found' });
  const [events, reservations, photos, transcript, similar, notifications, alarm] = await Promise.all([
    pool.query(`SELECT e.*, u.name AS by_name FROM cmms.work_order_events e LEFT JOIN ops.users u ON u.id = e.by WHERE work_order_id = $1 ORDER BY at`, [id]),
    pool.query(`SELECT * FROM inv.reservations WHERE work_order_id = $1 ORDER BY at`, [id]),
    pool.query(`SELECT id, caption, at, user_id FROM ops.photos WHERE work_order_id = $1 OR (session_id = $2 AND work_order_id IS NULL) ORDER BY at`, [id, w.session_id]),
    w.session_id ? pool.query(`SELECT who, text, lang, at FROM ops.transcripts WHERE session_id = $1 ORDER BY at`, [w.session_id]) : Promise.resolve({ rows: [] }),
    pool.query(`SELECT id, replace(id,'T-','#') AS ticket, opened_at::date AS date, status, left(coalesce(resolution, notes, symptom), 160) AS summary
                FROM cmms.work_orders WHERE machine_id = $1 AND id <> $2 AND (($3::text IS NOT NULL AND alarm_code = $3) OR ($3::text IS NULL AND type = $4))
                ORDER BY opened_at DESC LIMIT 5`, [w.machine_id, id, w.alarm_code, w.type]),
    pool.query(`SELECT channel, recipient, text, at FROM ops.notifications WHERE ref = $1 ORDER BY at`, [id]),
    w.alarm_code ? pool.query(`SELECT code, message, cause, remedy, manual_ref FROM kb.alarm_codes WHERE machine_model = $1 AND code = $2`, [w.model, w.alarm_code]) : Promise.resolve({ rows: [] }),
  ]);
  res.json({ ...w, events: events.rows, reservations: reservations.rows, photos: photos.rows, transcript: transcript.rows, similar: similar.rows, notifications: notifications.rows, alarm: alarm.rows[0] ?? null });
});

ticketsRouter.get('/tickets/inventory', async (_req, res) => {
  const [parts, reservations, prs, moves] = await Promise.all([
    pool.query(`SELECT p.part_no, p.description, p.uom, p.reorder_level, p.location_bin, p.machine_models, s.on_hand, s.reserved, s.on_hand - s.reserved AS available,
                  (s.on_hand - s.reserved) <= p.reorder_level AS low FROM inv.parts p JOIN inv.stock s USING (part_no) ORDER BY low DESC, p.part_no`),
    pool.query(`SELECT r.*, p.description FROM inv.reservations r LEFT JOIN inv.parts p USING (part_no) ORDER BY (r.status = 'reserved') DESC, r.at DESC LIMIT 50`),
    pool.query(`SELECT r.*, p.description, u.name AS by_name FROM inv.purchase_requests r LEFT JOIN inv.parts p USING (part_no) LEFT JOIN ops.users u ON u.id = r.by
                ORDER BY (r.status IN ('received','rejected')), r.at DESC LIMIT 50`),
    pool.query(`SELECT m.*, u.name AS by_name FROM inv.stock_movements m LEFT JOIN ops.users u ON u.id = m.by ORDER BY at DESC LIMIT 60`),
  ]);
  res.json({ parts: parts.rows, reservations: reservations.rows, purchaseRequests: prs.rows, movements: moves.rows });
});

ticketsRouter.get('/tickets/quality-safety', async (_req, res) => {
  const [ncrs, permits, incidents, fixes] = await Promise.all([
    pool.query(`SELECT n.*, u.name AS raised_by_name FROM qms.ncrs n LEFT JOIN ops.users u ON u.id = n.raised_by ORDER BY (n.status = 'closed'), n.at DESC LIMIT 50`),
    pool.query(`SELECT p.*, u.name AS by_name, m.name AS machine_name FROM ehs.permits p LEFT JOIN ops.users u ON u.id = p.by LEFT JOIN ops.machines m ON m.id = p.machine_id
                ORDER BY (p.closed_at IS NOT NULL), p.issued_at DESC LIMIT 50`),
    pool.query(`SELECT i.*, u.name AS reported_by_name FROM ehs.incidents i LEFT JOIN ops.users u ON u.id = i.reported_by ORDER BY (i.status = 'closed'), i.at DESC LIMIT 50`),
    pool.query(`SELECT k.id, k.machine_id, k.symptom, k.root_cause, k.fix_steps, k.status, k.language, k.created_at, u.name AS spoken_by_name
                FROM kb.knowledge_entries k LEFT JOIN ops.users u ON u.id = k.spoken_by ORDER BY (k.status = 'pending') DESC, k.created_at DESC LIMIT 50`),
  ]);
  res.json({ ncrs: ncrs.rows, permits: permits.rows, incidents: incidents.rows, fixes: fixes.rows });
});

ticketsRouter.post('/actions/:kind/:id/:action', async (req, res) => {
  const by = typeof req.body?.by === 'string' ? req.body.by : 'U06';
  try {
    const out = await runAction(req.params.kind, req.params.id, req.params.action, req.body ?? {}, by);
    res.json({ ok: true, ...out });
  } catch (e) {
    if (e instanceof ToolError || e instanceof z.ZodError) return res.status(400).json({ ok: false, error: e instanceof z.ZodError ? e.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') : e.message });
    throw e;
  }
});
