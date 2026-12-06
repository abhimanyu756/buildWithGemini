// Dashboard actions on tickets and records (the "mock backend": CMMS, stores/ERP, QMS, EHS, vendor portal).
// Every action runs in one transaction, writes the record's timeline, the event log, and pushes a live update.
import type pg from 'pg';
import { z } from 'zod';
import { tx } from '../db/client.js';
import { ToolError } from '../tools/registry.js';
import { applyStockMovement, applyWorkOrderUpdate } from '../tools/operations.js';
import { logEvent, notify, recordUpdated } from './eventlog.js';
import { indexWorkOrder, reviewKnowledgeEntry } from './knowledge.js';

const pad = (n: number | string) => String(n).padStart(4, '0');
type Handler = (c: pg.PoolClient, id: string, body: any, by: string) => Promise<{ message: string; record?: unknown }>;

async function one(c: pg.PoolClient, sql: string, id: string, what: string) {
  const r = (await c.query(sql, [id])).rows[0];
  if (!r) throw new ToolError(`${what} ${id} not found`);
  return r;
}
async function userName(c: pg.PoolClient, id: string) {
  const u = (await c.query('SELECT name, phone, role FROM ops.users WHERE id = $1', [id])).rows[0];
  if (!u) throw new ToolError(`Unknown user ${id}`);
  return u as { name: string; phone: string; role: string };
}
const woEvent = (c: pg.PoolClient, wo: string, type: string, text: string, by: string) =>
  c.query('INSERT INTO cmms.work_order_events (work_order_id, type, text, by) SELECT $1,$2,$3,$4 WHERE EXISTS (SELECT 1 FROM cmms.work_orders WHERE id = $1)', [wo, type, text, by]);

const WO = 'SELECT * FROM cmms.work_orders WHERE id = $1 FOR UPDATE';

const actions: Record<string, Record<string, Handler>> = {
  work_order: {
    start: async (c, id, _b, by) => {
      await applyWorkOrderUpdate(c, { work_order_id: id, status: 'in_progress' }, by);
      return { message: `${id} started` };
    },
    wait_parts: async (c, id, b, by) => {
      await applyWorkOrderUpdate(c, { work_order_id: id, status: 'waiting_parts', note: b.note || undefined }, by);
      return { message: `${id} waiting for parts` };
    },
    note: async (c, id, b, by) => {
      const text = z.string().min(1).parse(b.text);
      await applyWorkOrderUpdate(c, { work_order_id: id, note: text }, by);
      return { message: `Note added to ${id}` };
    },
    close: async (c, id, b, by) => {
      const p = z.object({ root_cause: z.string().min(3), resolution: z.string().min(3) }).parse(b);
      const r = await applyWorkOrderUpdate(c, { work_order_id: id, status: 'closed', ...p }, by);
      return { message: `${id} closed${r.indexed_as_knowledge ? ' and added to the knowledge base' : ''}`, record: r };
    },
    reopen: async (c, id, _b, by) => {
      await applyWorkOrderUpdate(c, { work_order_id: id, status: 'open', note: 'reopened' }, by);
      return { message: `${id} reopened` };
    },
    assign: async (c, id, b, by) => {
      const to = z.string().parse(b.to_user_id);
      const u = await userName(c, to);
      const w = await one(c, WO, id, 'Work order');
      await c.query('UPDATE cmms.work_orders SET assigned_to = $2 WHERE id = $1', [id, to]);
      await woEvent(c, id, 'reassign', `assigned to ${u.name}`, by);
      await notify({ channel: 'sms', to: `${u.name} (${u.phone})`, text: `[Saathi] ${id} assigned to you: ${w.machine_id} ${String(w.symptom).slice(0, 120)}`, ref: id }, c);
      await indexWorkOrder(c, id);
      return { message: `${id} assigned to ${u.name}` };
    },
    escalate_vendor: async (c, id, b, by) => {
      const vendor = z.string().min(2).parse(b.vendor);
      const w = await one(c, WO, id, 'Work order');
      const ref = `VND-${Math.floor(10000 + Math.random() * 89999)}`;
      await c.query(`UPDATE cmms.work_orders SET vendor_ref = $2, priority = CASE WHEN priority IN ('low','medium') THEN 'high' ELSE priority END WHERE id = $1`, [id, ref]);
      await woEvent(c, id, 'escalate', `escalated to ${vendor}, service ticket ${ref}`, by);
      await notify({ channel: 'vendor_portal', to: vendor, text: `Service request ${ref} for ${w.machine_id}: ${w.symptom}${w.alarm_code ? ` (alarm ${w.alarm_code})` : ''}`, ref: id }, c);
      await indexWorkOrder(c, id);
      return { message: `${id} escalated to ${vendor} (${ref})` };
    },
    notify_supervisor: async (c, id, _b, by) => {
      const w = await one(c, WO, id, 'Work order');
      const sup = (await c.query(`SELECT name, phone FROM ops.users WHERE role = 'supervisor' ORDER BY id LIMIT 1`)).rows[0];
      await notify({ channel: 'whatsapp', to: `${sup.name} (${sup.phone})`, text: `[Saathi] ${id} ${w.priority.toUpperCase()} on ${w.machine_id}: ${String(w.symptom).slice(0, 140)} — status ${w.status}`, ref: id }, c);
      await woEvent(c, id, 'notify', `supervisor ${sup.name} notified on WhatsApp`, by);
      return { message: `${sup.name} notified` };
    },
    create_rca: async (c, id, _b, by) => {
      const w = await one(c, WO, id, 'Work order');
      const rca = `WO-${(await c.query(`SELECT nextval('cmms.wo_seq') AS n`)).rows[0].n}`;
      await c.query(`INSERT INTO cmms.work_orders (id, machine_id, type, priority, symptom, notes, alarm_code, created_by) VALUES ($1,$2,'rca','medium',$3,$4,$5,$6)`,
        [rca, w.machine_id, `RCA: repeat ${w.alarm_code ?? 'failure'} on ${w.machine_id}`, `Raised from ${id}`, w.alarm_code, by]);
      await woEvent(c, rca, 'created', `RCA raised from ${id}`, by);
      await woEvent(c, id, 'note', `RCA ${rca} raised`, by);
      await indexWorkOrder(c, rca);
      return { message: `RCA ${rca} raised`, record: { id: rca } };
    },
  },

  reservation: {
    issue: async (c, id, _b, by) => {
      const r = await one(c, `SELECT * FROM inv.reservations WHERE id = $1 FOR UPDATE`, id, 'Reservation');
      if (r.status !== 'reserved') throw new ToolError(`${id} is ${r.status}`);
      // Consume exactly this reservation (not whichever is oldest).
      const s = (await c.query('SELECT on_hand, reserved FROM inv.stock WHERE part_no = $1 FOR UPDATE', [r.part_no])).rows[0];
      if (s.on_hand < r.qty) throw new ToolError(`Only ${s.on_hand} of ${r.part_no} on hand`);
      const onHand = s.on_hand - r.qty;
      const reserved = Math.max(0, s.reserved - r.qty);
      await c.query('UPDATE inv.stock SET on_hand = $2, reserved = $3 WHERE part_no = $1', [r.part_no, onHand, reserved]);
      await c.query(`UPDATE inv.reservations SET status = 'issued' WHERE id = $1`, [id]);
      await c.query(`INSERT INTO inv.stock_movements (part_no, type, qty, on_hand_after, reserved_after, ref, note, by) VALUES ($1,'issue',$2,$3,$4,$5,$6,$7)`,
        [r.part_no, -r.qty, onHand, reserved, id, r.work_order_id ? `to ${r.work_order_id}` : null, by]);
      if (r.work_order_id) await woEvent(c, r.work_order_id, 'parts', `issued ${r.qty} × ${r.part_no} (${id})`, by);
      return { message: `${r.qty} × ${r.part_no} issued (${onHand} left on hand)` };
    },
    release: async (c, id, _b, by) => {
      const r = await one(c, `SELECT * FROM inv.reservations WHERE id = $1 FOR UPDATE`, id, 'Reservation');
      if (r.status !== 'reserved') throw new ToolError(`${id} is ${r.status}`);
      const s = (await c.query('UPDATE inv.stock SET reserved = greatest(0, reserved - $2) WHERE part_no = $1 RETURNING on_hand, reserved', [r.part_no, r.qty])).rows[0];
      await c.query(`UPDATE inv.reservations SET status = 'released' WHERE id = $1`, [id]);
      await c.query(`INSERT INTO inv.stock_movements (part_no, type, qty, on_hand_after, reserved_after, ref, by) VALUES ($1,'release',$2,$3,$4,$5,$6)`, [r.part_no, -r.qty, s.on_hand, s.reserved, id, by]);
      return { message: `${id} released` };
    },
  },

  purchase_request: {
    approve: async (c, id, _b, by) => {
      const r = await one(c, `SELECT * FROM inv.purchase_requests WHERE id = $1 FOR UPDATE`, id, 'Purchase request');
      if (r.status !== 'raised') throw new ToolError(`${id} is ${r.status}`);
      await c.query(`UPDATE inv.purchase_requests SET status = 'approved' WHERE id = $1`, [id]);
      return { message: `${id} approved` };
    },
    reject: async (c, id) => {
      await c.query(`UPDATE inv.purchase_requests SET status = 'rejected' WHERE id = $1 AND status IN ('raised','approved')`, [id]);
      return { message: `${id} rejected` };
    },
    place_order: async (c, id, b) => {
      const r = await one(c, `SELECT * FROM inv.purchase_requests WHERE id = $1 FOR UPDATE`, id, 'Purchase request');
      if (!['raised', 'approved'].includes(r.status)) throw new ToolError(`${id} is ${r.status}`);
      const vendor = b.vendor || 'SKF Authorised Distributor, Pune';
      const po = `PO-${new Date().getFullYear()}-${pad(Math.floor(Math.random() * 9999))}`;
      await c.query(`UPDATE inv.purchase_requests SET status = 'ordered', po_no = $2, vendor = $3 WHERE id = $1`, [id, po, vendor]);
      await notify({ channel: 'vendor_portal', to: vendor, text: `${po}: ${r.qty} × ${r.part_no}, urgent (${r.reason})`, ref: id }, c);
      return { message: `${po} sent to ${vendor}` };
    },
    receive: async (c, id, _b, by) => {
      const r = await one(c, `SELECT * FROM inv.purchase_requests WHERE id = $1 FOR UPDATE`, id, 'Purchase request');
      if (r.status === 'received') throw new ToolError(`${id} already received`);
      const out = await applyStockMovement(c, { part_no: r.part_no, movement: 'receive', qty: r.qty, note: `GRN against ${r.po_no ?? id}` }, by);
      await c.query(`UPDATE inv.purchase_requests SET status = 'received' WHERE id = $1`, [id]);
      // Work orders waiting for this part are told it arrived.
      const waiting = (await c.query(`SELECT DISTINCT w.id FROM cmms.work_orders w JOIN inv.reservations rs ON rs.work_order_id = w.id
        WHERE w.status = 'waiting_parts' AND rs.part_no = $1 UNION SELECT id FROM cmms.work_orders WHERE status = 'waiting_parts' AND (symptom ILIKE '%'||$1||'%' OR notes ILIKE '%'||$1||'%')`, [r.part_no])).rows;
      for (const w of waiting) await woEvent(c, w.id, 'parts', `${r.qty} × ${r.part_no} received in stores (${id})`, by);
      return { message: `${r.qty} × ${r.part_no} received; on hand now ${out.on_hand}${waiting.length ? `; ${waiting.map((w) => w.id).join(', ')} notified` : ''}` };
    },
  },

  part: {
    receive: async (c, part, b, by) => {
      const qty = z.coerce.number().int().min(1).parse(b.qty);
      const out = await applyStockMovement(c, { part_no: part, movement: 'receive', qty, note: b.note || 'manual receipt' }, by);
      return { message: `Received ${qty} × ${part}; on hand ${out.on_hand}` };
    },
    adjust: async (c, part, b, by) => {
      const qty = z.coerce.number().int().min(0).parse(b.qty);
      const out = await applyStockMovement(c, { part_no: part, movement: 'adjust', qty, note: b.note || 'cycle count' }, by);
      return { message: `${part} counted: on hand ${out.on_hand}` };
    },
    reorder: async (c, part, b, by) => {
      const qty = z.coerce.number().int().min(1).parse(b.qty ?? 2);
      const id = `PR-${pad((await c.query(`SELECT nextval('inv.pr_seq') AS n`)).rows[0].n)}`;
      await c.query(`INSERT INTO inv.purchase_requests (id, part_no, qty, reason, by) VALUES ($1,$2,$3,'below reorder level',$4)`, [id, part, qty, by]);
      return { message: `${id} raised for ${qty} × ${part}`, record: { id } };
    },
  },

  ncr: {
    disposition: async (c, id, b) => {
      const d = z.enum(['rework', 'scrap', 'use_as_is', 'return_to_supplier']).parse(b.disposition);
      await one(c, `SELECT id FROM qms.ncrs WHERE id = $1 FOR UPDATE`, id, 'NCR');
      await c.query(`UPDATE qms.ncrs SET disposition = $2, status = 'dispositioned' WHERE id = $1`, [id, d]);
      return { message: `${id}: ${d.replace(/_/g, ' ')}` };
    },
    release_hold: async (c, id) => {
      const n = await one(c, `SELECT * FROM qms.ncrs WHERE id = $1 FOR UPDATE`, id, 'NCR');
      await c.query(`UPDATE qms.ncrs SET batch_hold = false WHERE id = $1`, [id]);
      await notify({ channel: 'sms', to: 'Line 2 dispatch', text: `[Saathi] Batch ${n.batch_no} (${n.part_no}) released from quality hold (${id})`, ref: id }, c);
      return { message: `Batch ${n.batch_no} released` };
    },
    close: async (c, id) => {
      const n = await one(c, `SELECT * FROM qms.ncrs WHERE id = $1 FOR UPDATE`, id, 'NCR');
      if (n.batch_hold) throw new ToolError('Release or scrap the held batch first');
      await c.query(`UPDATE qms.ncrs SET status = 'closed' WHERE id = $1`, [id]);
      return { message: `${id} closed` };
    },
  },

  permit: {
    close: async (c, id) => {
      const p = await one(c, `SELECT * FROM ehs.permits WHERE id = $1 FOR UPDATE`, id, 'Permit');
      if (p.closed_at) throw new ToolError(`${id} already closed`);
      await c.query(`UPDATE ehs.permits SET closed_at = now() WHERE id = $1`, [id]);
      return { message: `${id} closed: locks removed, ${p.machine_id} may be energised` };
    },
  },

  incident: {
    acknowledge: async (c, id) => {
      await c.query(`UPDATE ehs.incidents SET status = 'investigating' WHERE id = $1`, [id]);
      const ehs = (await c.query(`SELECT name, phone FROM ops.users WHERE role = 'ehs' LIMIT 1`)).rows[0];
      if (ehs) await notify({ channel: 'sms', to: `${ehs.name} (${ehs.phone})`, text: `[Saathi] ${id} acknowledged, investigation opened`, ref: id }, c);
      return { message: `${id} under investigation` };
    },
    close: async (c, id) => {
      await c.query(`UPDATE ehs.incidents SET status = 'closed' WHERE id = $1`, [id]);
      return { message: `${id} closed` };
    },
  },

  knowledge: {
    approve: async (c, id, _b, by) => ({ message: (await reviewKnowledgeEntry(id, 'approved', by, c)) ? `${id} approved: now a trusted source` : `${id} is not pending` }),
    reject: async (c, id, _b, by) => ({ message: (await reviewKnowledgeEntry(id, 'rejected', by, c)) ? `${id} rejected` : `${id} is not pending` }),
  },
};

export const actionCatalog = Object.fromEntries(Object.entries(actions).map(([k, v]) => [k, Object.keys(v)]));

export async function runAction(kind: string, id: string, action: string, body: Record<string, unknown>, by: string) {
  const h = actions[kind]?.[action];
  if (!h) throw new ToolError(`Unknown action ${kind}.${action}`);
  const out = await tx((c) => h(c, id, body ?? {}, by));
  recordUpdated(kind, id, action, by);
  await logEvent({ category: 'dashboard', message: `${by}: ${kind.replace('_', ' ')} ${id} → ${action.replace('_', ' ')}. ${out.message}`, userId: by, ref: id, data: body && Object.keys(body).length ? body : undefined });
  return out;
}
