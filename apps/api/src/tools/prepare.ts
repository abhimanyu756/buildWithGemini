// prepare_* tools validate and describe an action; committers (run only by confirm_action) write it.
import { z } from 'zod';
import { pool } from '../db/client.js';
import { notify } from '../systems/eventlog.js';
import { indexKnowledgeEntry, indexWorkOrder } from '../systems/knowledge.js';
import { cancelPending, confirmPending, createPending, registerCommitter } from './pending.js';
import { defineTool, ToolError, type ToolCtx } from './registry.js';

const pad = (n: number | string) => String(n).padStart(4, '0');

async function machine(id: string) {
  const m = (await pool.query('SELECT id, name, model, line FROM ops.machines WHERE id = $1', [id])).rows[0];
  if (!m) throw new ToolError(`Unknown machine "${id}". Call identify_machine first.`);
  return m as { id: string; name: string; model: string; line: string };
}
async function user(id: string) {
  const u = (await pool.query('SELECT id, name, role, phone FROM ops.users WHERE id = $1', [id])).rows[0];
  if (!u) throw new ToolError(`Unknown user "${id}". Use find_expert to get a user id.`);
  return u as { id: string; name: string; role: string; phone: string };
}
async function workOrder(id: string) {
  const norm = id.startsWith('#') ? `T-${id.slice(1)}` : id.toUpperCase();
  const w = (await pool.query('SELECT * FROM cmms.work_orders WHERE id = $1', [norm])).rows[0];
  if (!w) throw new ToolError(`No work order ${id}.`);
  return w;
}
async function stock(part_no: string) {
  const s = (
    await pool.query(
      `SELECT p.part_no, p.description, s.on_hand, s.reserved, (s.on_hand - s.reserved) AS available
       FROM inv.parts p JOIN inv.stock s USING (part_no) WHERE upper(p.part_no) = upper($1)`,
      [part_no],
    )
  ).rows[0];
  if (!s) throw new ToolError(`Unknown part "${part_no}". Use check_stock to find the exact part number.`);
  return s;
}

// ---------------------------------------------------------------- work order
const woArgs = z.object({
  machine_id: z.string(),
  type: z.enum(['breakdown', 'pm', 'request', 'rca']),
  priority: z.enum(['low', 'medium', 'high', 'critical']),
  symptom: z.string().describe('Short English description, include the alarm code'),
  alarm_code: z.string().optional(),
  notes: z.string().optional().describe('What was found / done so far'),
});
export const prepareWorkOrder = defineTool({
  name: 'prepare_work_order',
  kind: 'prepare',
  description: 'Draft a work order (breakdown, pm, request or rca). Does NOT create it: read the returned summary back, get a clear yes, then call confirm_action.',
  args: woArgs,
  handler: async (a, ctx) => {
    const m = await machine(a.machine_id);
    return createPending(ctx, 'prepare_work_order', a, `Create a ${a.priority}-priority ${a.type} work order for ${m.name} (${m.model}): ${a.symptom}.`);
  },
});
registerCommitter('prepare_work_order', async (c, a: z.infer<typeof woArgs>, ctx) => {
  const id = `WO-${(await c.query(`SELECT nextval('cmms.wo_seq') AS n`)).rows[0].n}`;
  const r = await c.query(
    `INSERT INTO cmms.work_orders (id, machine_id, type, priority, status, symptom, notes, alarm_code, assigned_to, created_by, session_id)
     VALUES ($1,$2,$3,$4,'open',$5,$6,$7,$8,$8,$9) RETURNING id, machine_id, type, priority, status, symptom, opened_at`,
    [id, a.machine_id, a.type, a.priority, a.symptom, a.notes ?? null, a.alarm_code ?? null, ctx.userId, ctx.sessionId],
  );
  await c.query(`INSERT INTO cmms.work_order_events (work_order_id, type, text, by) VALUES ($1,'created','raised by voice',$2)`, [id, ctx.userId]);
  // Photos taken earlier in this voice session are attached to the new work order.
  const ph = await c.query(`UPDATE ops.photos SET work_order_id = $1 WHERE session_id = $2 AND work_order_id IS NULL RETURNING id`, [id, ctx.sessionId]);
  if (ph.rowCount) await c.query(`INSERT INTO cmms.work_order_events (work_order_id, type, text, by) VALUES ($1,'photo',$2,$3)`, [id, `attached ${ph.rows.map((p) => p.id).join(', ')}`, ctx.userId]);
  await indexWorkOrder(c, id); // new tickets are searchable straight away
  return { kind: 'work_order', ...r.rows[0], photos: ph.rows.map((p) => p.id) };
});

// ---------------------------------------------------------------- spare reservation
const resArgs = z.object({ part_no: z.string(), qty: z.number().int().min(1), work_order_id: z.string().optional() });
export const preparePartReservation = defineTool({
  name: 'prepare_part_reservation',
  kind: 'prepare',
  description: 'Draft a reservation of a spare from stores (check_stock first). Fails if not enough available: then offer prepare_purchase_request.',
  args: resArgs,
  handler: async (a, ctx) => {
    const s = await stock(a.part_no);
    if (s.available < a.qty)
      throw new ToolError(`Only ${s.available} of ${s.part_no} available (on hand ${s.on_hand}, reserved ${s.reserved}). Offer a purchase request.`);
    const payload = { ...a, part_no: s.part_no };
    return createPending(ctx, 'prepare_part_reservation', payload,
      `Reserve ${a.qty} × ${s.part_no} (${s.description})${a.work_order_id ? ` against ${a.work_order_id}` : ''}. ${s.available - a.qty} will remain available.`);
  },
});
registerCommitter('prepare_part_reservation', async (c, a: z.infer<typeof resArgs>, ctx) => {
  const s = (await c.query(`SELECT on_hand, reserved FROM inv.stock WHERE part_no = $1 FOR UPDATE`, [a.part_no])).rows[0];
  if (!s || s.on_hand - s.reserved < a.qty) throw new ToolError(`Stock changed: not enough ${a.part_no} available any more.`);
  await c.query('UPDATE inv.stock SET reserved = reserved + $2 WHERE part_no = $1', [a.part_no, a.qty]);
  const id = `RES-${pad((await c.query(`SELECT nextval('inv.res_seq') AS n`)).rows[0].n)}`;
  await c.query('INSERT INTO inv.reservations (id, part_no, qty, work_order_id) VALUES ($1,$2,$3,$4)', [id, a.part_no, a.qty, a.work_order_id ?? null]);
  await c.query(`INSERT INTO inv.stock_movements (part_no, type, qty, on_hand_after, reserved_after, ref, by) VALUES ($1,'reserve',$2,$3,$4,$5,$6)`,
    [a.part_no, a.qty, s.on_hand, s.reserved + a.qty, id, ctx.userId]);
  return { kind: 'reservation', id, part_no: a.part_no, qty: a.qty, work_order_id: a.work_order_id ?? null, available_after: s.on_hand - s.reserved - a.qty };
});

// ---------------------------------------------------------------- purchase request
const prArgs = z.object({ part_no: z.string(), qty: z.number().int().min(1), reason: z.string() });
export const preparePurchaseRequest = defineTool({
  name: 'prepare_purchase_request',
  kind: 'prepare',
  description: 'Draft a purchase request for a spare that is out of stock or short.',
  args: prArgs,
  handler: async (a, ctx) => {
    const s = await stock(a.part_no);
    return createPending(ctx, 'prepare_purchase_request', { ...a, part_no: s.part_no }, `Raise a purchase request for ${a.qty} × ${s.part_no} (${s.description}). Reason: ${a.reason}.`);
  },
});
registerCommitter('prepare_purchase_request', async (c, a: z.infer<typeof prArgs>, ctx) => {
  const id = `PR-${pad((await c.query(`SELECT nextval('inv.pr_seq') AS n`)).rows[0].n)}`;
  await c.query('INSERT INTO inv.purchase_requests (id, part_no, qty, reason, by) VALUES ($1,$2,$3,$4,$5)', [id, a.part_no, a.qty, a.reason, ctx.userId]);
  return { kind: 'purchase_request', id, part_no: a.part_no, qty: a.qty };
});

// ---------------------------------------------------------------- changeover / production log
const coArgs = z.object({ machine_id: z.string(), from_part: z.string(), to_part: z.string() });
export const prepareChangeoverLog = defineTool({
  name: 'prepare_changeover_log',
  kind: 'prepare',
  description: 'Draft a changeover start log when the user begins setting up the next part.',
  args: coArgs,
  handler: async (a, ctx) => {
    const m = await machine(a.machine_id);
    return createPending(ctx, 'prepare_changeover_log', a, `Log changeover on ${m.name} from part ${a.from_part} to ${a.to_part}, starting now.`);
  },
});
registerCommitter('prepare_changeover_log', async (c, a: z.infer<typeof coArgs>, ctx) => {
  const r = await c.query('INSERT INTO ops.changeovers (machine_id, from_part, to_part, by) VALUES ($1,$2,$3,$4) RETURNING id, started_at', [a.machine_id, a.from_part, a.to_part, ctx.userId]);
  return { kind: 'changeover', id: `CO-${r.rows[0].id}`, ...a, started_at: r.rows[0].started_at };
});

const plArgs = z.object({ machine_id: z.string(), good_qty: z.number().int().min(0), downtime_min: z.number().int().min(0), reason: z.string().optional() });
export const prepareProductionLog = defineTool({
  name: 'prepare_production_log',
  kind: 'prepare',
  description: 'Draft a production log entry (good quantity and downtime) for the shift.',
  args: plArgs,
  handler: async (a, ctx) => {
    const m = await machine(a.machine_id);
    return createPending(ctx, 'prepare_production_log', a, `Log production on ${m.name}: ${a.good_qty} good parts, ${a.downtime_min} minutes downtime${a.reason ? ` (${a.reason})` : ''}.`);
  },
});
registerCommitter('prepare_production_log', async (c, a: z.infer<typeof plArgs>) => {
  const r = await c.query('INSERT INTO ops.production_logs (machine_id, good_qty, downtime_min, reason) VALUES ($1,$2,$3,$4) RETURNING id', [a.machine_id, a.good_qty, a.downtime_min, a.reason ?? null]);
  return { kind: 'production_log', id: `PL-${r.rows[0].id}`, ...a };
});

// ---------------------------------------------------------------- LOTO permit / incident
const lotoArgs = z.object({ machine_id: z.string(), steps_confirmed: z.array(z.number().int()).describe('Step numbers the user confirmed ONE BY ONE') });
export const prepareLotoPermit = defineTool({
  name: 'prepare_loto_permit',
  kind: 'prepare',
  description: 'Draft a LOTO work permit after EVERY LOTO step was confirmed individually by voice. Fails if any step is missing.',
  args: lotoArgs,
  handler: async (a, ctx) => {
    const m = await machine(a.machine_id);
    const steps = (await pool.query('SELECT step_no FROM ehs.loto_procedures WHERE machine_model = $1 ORDER BY step_no', [m.model])).rows.map((r) => r.step_no as number);
    const missing = steps.filter((s) => !a.steps_confirmed.includes(s));
    if (missing.length) throw new ToolError(`LOTO steps not confirmed: ${missing.join(', ')}. Go through each of them with the user first.`);
    return createPending(ctx, 'prepare_loto_permit', a, `Issue a LOTO permit for ${m.name} (${m.model}): all ${steps.length} isolation steps confirmed by ${ctx.userId}.`);
  },
});
registerCommitter('prepare_loto_permit', async (c, a: z.infer<typeof lotoArgs>, ctx) => {
  const id = `PRM-${pad((await c.query(`SELECT nextval('ehs.permit_seq') AS n`)).rows[0].n)}`;
  await c.query(`INSERT INTO ehs.permits (id, machine_id, type, steps_confirmed, by) VALUES ($1,$2,'loto',$3,$4)`, [id, a.machine_id, a.steps_confirmed, ctx.userId]);
  return { kind: 'permit', id, machine_id: a.machine_id, steps_confirmed: a.steps_confirmed };
});

const incArgs = z.object({ type: z.enum(['near_miss', 'injury', 'unsafe_condition']), location: z.string(), description: z.string() });
export const prepareIncidentReport = defineTool({
  name: 'prepare_incident_report',
  kind: 'prepare',
  description: 'Draft a safety incident / near-miss / unsafe-condition report.',
  args: incArgs,
  handler: async (a, ctx) => createPending(ctx, 'prepare_incident_report', a, `Report a ${a.type.replace('_', ' ')} at ${a.location}: ${a.description}.`),
});
registerCommitter('prepare_incident_report', async (c, a: z.infer<typeof incArgs>, ctx) => {
  const id = `INC-${pad((await c.query(`SELECT nextval('ehs.incident_seq') AS n`)).rows[0].n)}`;
  await c.query('INSERT INTO ehs.incidents (id, type, location, description, reported_by) VALUES ($1,$2,$3,$4,$5)', [id, a.type, a.location, a.description, ctx.userId]);
  return { kind: 'incident', id, ...a };
});

// ---------------------------------------------------------------- NCR
const ncrArgs = z.object({ part_no: z.string(), batch_no: z.string(), defect: z.string(), qty: z.number().int().min(1), hold_batch: z.boolean() });
export const prepareNcr = defineTool({
  name: 'prepare_ncr',
  kind: 'prepare',
  description: 'Draft a non-conformance report, optionally putting the batch on hold.',
  roles: ['quality', 'operator', 'technician', 'supervisor'],
  args: ncrArgs,
  handler: async (a, ctx) =>
    createPending(ctx, 'prepare_ncr', a, `Raise an NCR for ${a.qty} pieces of part ${a.part_no}, batch ${a.batch_no}: ${a.defect}.${a.hold_batch ? ' Put the batch on hold.' : ''}`),
});
registerCommitter('prepare_ncr', async (c, a: z.infer<typeof ncrArgs>, ctx) => {
  const id = `NCR-${pad((await c.query(`SELECT nextval('qms.ncr_seq') AS n`)).rows[0].n)}`;
  await c.query('INSERT INTO qms.ncrs (id, part_no, batch_no, defect, qty, batch_hold, raised_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, a.part_no, a.batch_no, a.defect, a.qty, a.hold_batch, ctx.userId]);
  return { kind: 'ncr', id, ...a };
});

// ---------------------------------------------------------------- reassignment / escalation
const reArgs = z.object({ work_order_id: z.string(), to_user_id: z.string() });
export const prepareReassignment = defineTool({
  name: 'prepare_reassignment',
  kind: 'prepare',
  description: 'Draft reassigning an open work order to another person (shift handover).',
  roles: ['supervisor', 'technician'],
  args: reArgs,
  handler: async (a, ctx) => {
    const w = await workOrder(a.work_order_id);
    const u = await user(a.to_user_id);
    return createPending(ctx, 'prepare_reassignment', { ...a, work_order_id: w.id }, `Reassign ${w.id} (${w.machine_id}: ${String(w.symptom).slice(0, 60)}) to ${u.name}.`);
  },
});
registerCommitter('prepare_reassignment', async (c, a: z.infer<typeof reArgs>, ctx) => {
  await c.query('UPDATE cmms.work_orders SET assigned_to = $2 WHERE id = $1', [a.work_order_id, a.to_user_id]);
  await c.query(`INSERT INTO cmms.work_order_events (work_order_id, type, text, by) VALUES ($1,'reassign',$2,$3)`, [a.work_order_id, `reassigned to ${a.to_user_id}`, ctx.userId]);
  return { kind: 'reassignment', ...a };
});

const escArgs = z.object({
  work_order_id: z.string().optional().describe('Existing work order; omit to escalate about a machine with no WO yet'),
  machine_id: z.string().optional(),
  to_user_id: z.string().optional(),
  vendor: z.string().optional(),
  summary: z.string().describe('What happened and everything already tried this session: alarms, checks, readings'),
});
export const prepareEscalation = defineTool({
  name: 'prepare_escalation',
  kind: 'prepare',
  description: 'Draft an escalation to a senior technician (find_expert first) or vendor, with a summary of everything already tried. Use when no confident source exists or the fix needs a specialist.',
  args: escArgs,
  handler: async (a, ctx) => {
    if (!a.to_user_id && !a.vendor) throw new ToolError('Give to_user_id (from find_expert) or vendor.');
    if (!a.work_order_id && !a.machine_id) throw new ToolError('Give work_order_id or machine_id.');
    const w = a.work_order_id ? await workOrder(a.work_order_id) : null;
    const who = a.to_user_id ? (await user(a.to_user_id)).name : a.vendor!;
    return createPending(ctx, 'prepare_escalation', { ...a, work_order_id: w?.id }, `Escalate ${w ? w.id : `machine ${a.machine_id}`} to ${who} and send them this summary: ${a.summary}`);
  },
});
registerCommitter('prepare_escalation', async (c, a: z.infer<typeof escArgs>, ctx) => {
  let woId = a.work_order_id;
  if (!woId) {
    woId = `WO-${(await c.query(`SELECT nextval('cmms.wo_seq') AS n`)).rows[0].n}`;
    await c.query(`INSERT INTO cmms.work_orders (id, machine_id, type, priority, symptom, created_by) VALUES ($1,$2,'breakdown','high',$3,$4)`, [woId, a.machine_id, a.summary.slice(0, 200), ctx.userId]);
  }
  await c.query(`INSERT INTO cmms.work_order_events (work_order_id, type, text, by) VALUES ($1,'escalate',$2,$3)`, [woId, `to ${a.to_user_id ?? a.vendor}: ${a.summary}`, ctx.userId]);
  let to = a.vendor ?? '';
  if (a.to_user_id) {
    const u = (await c.query('SELECT name, phone FROM ops.users WHERE id = $1', [a.to_user_id])).rows[0];
    to = `${u.name} (${u.phone})`;
    await c.query(`UPDATE cmms.work_orders SET assigned_to = $2 WHERE id = $1`, [woId, a.to_user_id]);
  }
  // Mock notification: stored in the outbox and shown as a toast in the control room.
  await notify({ channel: a.vendor ? 'email' : 'sms', to, text: `[Saathi] ${woId}: ${a.summary}`.slice(0, 300), ref: woId, sessionId: ctx.sessionId }, c);
  await indexWorkOrder(c, woId);
  return { kind: 'escalation', work_order_id: woId, notified: to };
});

// ---------------------------------------------------------------- knowledge capture
const keArgs = z.object({
  machine_id: z.string(),
  symptom: z.string(),
  root_cause: z.string(),
  fix_steps: z.string(),
  transcript: z.string().optional().describe("The user's own words describing the fix"),
  language: z.string().optional(),
});
export const prepareKnowledgeEntry = defineTool({
  name: 'prepare_knowledge_entry',
  kind: 'prepare',
  description: 'After a fix, draft a knowledge entry from what the user said (symptom, real root cause, fix steps, in English). It goes to supervisor review; until approved it is searchable as "unverified".',
  args: keArgs,
  handler: async (a, ctx) => {
    const m = await machine(a.machine_id);
    return createPending(ctx, 'prepare_knowledge_entry', a, `Save a fix for ${m.name}: symptom "${a.symptom}", root cause "${a.root_cause}", fix "${a.fix_steps}". It will go to the supervisor for review.`);
  },
});
registerCommitter('prepare_knowledge_entry', async (c, a: z.infer<typeof keArgs>, ctx) => {
  const id = `KB-${pad((await c.query(`SELECT nextval('kb.entry_seq') AS n`)).rows[0].n)}`;
  await c.query(
    `INSERT INTO kb.knowledge_entries (id, machine_id, symptom, root_cause, fix_steps, spoken_by, language, transcript)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [id, a.machine_id, a.symptom, a.root_cause, a.fix_steps, ctx.userId, a.language ?? null, a.transcript ?? null],
  );
  await indexKnowledgeEntry(c, id);
  return { kind: 'knowledge_entry', id, status: 'pending', machine_id: a.machine_id };
});

// ---------------------------------------------------------------- confirm / cancel
export const confirmAction = defineTool({
  name: 'confirm_action',
  kind: 'commit',
  blocking: true,
  description: 'Execute a prepared action. Call ONLY after the user clearly said yes (haan, theek hai, confirm, aamaa, howdu, ho) to the read-back. Never claim the action is done before this returns ok=true; then say the new id.',
  args: z.object({ pending_action_id: z.string() }),
  handler: async ({ pending_action_id }, ctx: ToolCtx) => confirmPending(ctx, pending_action_id),
});
export const cancelAction = defineTool({
  name: 'cancel_action',
  kind: 'commit',
  blocking: true,
  description: 'Cancel a prepared action when the user says no or changes their mind.',
  args: z.object({ pending_action_id: z.string() }),
  handler: async ({ pending_action_id }, ctx: ToolCtx) => cancelPending(ctx, pending_action_id),
});

export const prepareTools = [
  prepareWorkOrder, preparePartReservation, preparePurchaseRequest, prepareChangeoverLog, prepareProductionLog, prepareLotoPermit,
  prepareIncidentReport, prepareNcr, prepareReassignment, prepareEscalation, prepareKnowledgeEntry, confirmAction, cancelAction,
];
