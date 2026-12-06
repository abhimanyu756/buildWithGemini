// Voice tools for running tickets and stores: update/close work orders, stock movements, photos.
import type pg from 'pg';
import { z } from 'zod';
import { pool } from '../db/client.js';
import { indexWorkOrder } from '../systems/knowledge.js';
import { createPending, registerCommitter } from './pending.js';
import { defineTool, ToolError } from './registry.js';

async function wo(id: string) {
  const norm = id.trim().toUpperCase().replace(/^WO\s*-?\s*/, 'WO-');
  const w = (await pool.query('SELECT * FROM cmms.work_orders WHERE id = $1', [norm])).rows[0];
  if (!w) throw new ToolError(`No work order ${id}. Use get_work_order_status to find it.`);
  return w;
}

// ---------------------------------------------------------------- work order update / close
const woUpdArgs = z.object({
  work_order_id: z.string(),
  status: z.enum(['open', 'in_progress', 'waiting_parts', 'closed']).optional(),
  note: z.string().optional().describe('Progress note in English: what was checked or done'),
  root_cause: z.string().optional().describe('Required when closing: the actual cause found'),
  resolution: z.string().optional().describe('Required when closing: what fixed it'),
});
export const prepareWorkOrderUpdate = defineTool({
  name: 'prepare_work_order_update',
  kind: 'prepare',
  description:
    'Draft a change to an existing work order: add a progress note, change status (in_progress, waiting_parts), or CLOSE it with root cause and resolution. ' +
    'Closed tickets become searchable knowledge. Read back and confirm like every prepare tool.',
  args: woUpdArgs,
  handler: async (a, ctx) => {
    const w = await wo(a.work_order_id);
    if (!a.status && !a.note) throw new ToolError('Give a status or a note.');
    if (a.status === 'closed' && (!a.root_cause || !a.resolution)) throw new ToolError('To close, ask the user for the root cause and what fixed it.');
    if (w.status === 'closed' && a.status !== 'open') throw new ToolError(`${w.id} is already closed.`);
    const parts = [
      a.status === 'closed' ? `Close ${w.id} (${w.machine_id}). Root cause: ${a.root_cause}. Fix: ${a.resolution}.` : a.status ? `Set ${w.id} (${w.machine_id}) to ${a.status.replace('_', ' ')}.` : `Add a note to ${w.id} (${w.machine_id})`,
      a.note ? `Note: ${a.note}.` : '',
    ];
    return createPending(ctx, 'prepare_work_order_update', { ...a, work_order_id: w.id }, parts.filter(Boolean).join(' '));
  },
});

/** Shared by the voice committer and the dashboard actions. */
export async function applyWorkOrderUpdate(c: pg.PoolClient, a: z.infer<typeof woUpdArgs>, by: string) {
  const w = (await c.query('SELECT * FROM cmms.work_orders WHERE id = $1 FOR UPDATE', [a.work_order_id])).rows[0];
  if (!w) throw new ToolError(`No work order ${a.work_order_id}.`);
  if (a.note) await c.query(`INSERT INTO cmms.work_order_events (work_order_id, type, text, by) VALUES ($1,'note',$2,$3)`, [w.id, a.note, by]);
  if (a.status && a.status !== w.status) {
    await c.query(
      `UPDATE cmms.work_orders SET status = $2, closed_at = CASE WHEN $2 = 'closed' THEN now() ELSE NULL END,
         root_cause = coalesce($3, root_cause), resolution = coalesce($4, resolution) WHERE id = $1`,
      [w.id, a.status, a.root_cause ?? null, a.resolution ?? null],
    );
    await c.query(`INSERT INTO cmms.work_order_events (work_order_id, type, text, by) VALUES ($1,$2,$3,$4)`,
      [w.id, a.status === 'closed' ? 'resolution' : 'status', a.status === 'closed' ? `closed: ${a.resolution}` : `${w.status} → ${a.status}`, by]);
  }
  const chunks = await indexWorkOrder(c, w.id);
  return { kind: 'work_order', id: w.id, status: a.status ?? w.status, indexed_as_knowledge: chunks > 0 };
}
registerCommitter('prepare_work_order_update', (c, a, ctx) => applyWorkOrderUpdate(c, a, ctx.userId));

// ---------------------------------------------------------------- inventory
const stockArgs = z.object({
  part_no: z.string(),
  movement: z.enum(['receive', 'issue', 'adjust']).describe('receive = goods arrived; issue = taken from stores and used (consumes a reservation first); adjust = physical count correction'),
  qty: z.number().int().describe('receive/issue: quantity (positive). adjust: the NEW counted on-hand quantity'),
  work_order_id: z.string().optional(),
  note: z.string().optional(),
});
export const prepareStockUpdate = defineTool({
  name: 'prepare_stock_update',
  kind: 'prepare',
  description: 'Draft an inventory change: receive stock, issue a spare to a job, or correct the count after a physical check. Use check_stock first for the exact part number.',
  roles: ['stores', 'supervisor', 'technician'],
  args: stockArgs,
  handler: async (a, ctx) => {
    const s = (await pool.query(`SELECT p.part_no, p.description, s.on_hand, s.reserved FROM inv.parts p JOIN inv.stock s USING (part_no) WHERE upper(p.part_no) = upper($1)`, [a.part_no])).rows[0];
    if (!s) throw new ToolError(`Unknown part "${a.part_no}". Use check_stock to find the exact part number.`);
    if (a.movement !== 'adjust' && a.qty <= 0) throw new ToolError('Quantity must be positive.');
    if (a.movement === 'adjust' && a.qty < 0) throw new ToolError('Counted quantity cannot be negative.');
    if (a.movement === 'issue' && a.qty > s.on_hand) throw new ToolError(`Only ${s.on_hand} of ${s.part_no} on hand.`);
    if (ctx.role === 'technician' && a.movement !== 'issue') throw new ToolError('Only stores or a supervisor can receive or adjust stock. Offer a purchase request instead.');
    const after = a.movement === 'receive' ? s.on_hand + a.qty : a.movement === 'issue' ? s.on_hand - a.qty : a.qty;
    const what = a.movement === 'receive' ? `Receive ${a.qty} × ${s.part_no} into stores` : a.movement === 'issue' ? `Issue ${a.qty} × ${s.part_no}${a.work_order_id ? ` to ${a.work_order_id}` : ''}` : `Correct ${s.part_no} on-hand from ${s.on_hand} to ${a.qty}`;
    return createPending(ctx, 'prepare_stock_update', { ...a, part_no: s.part_no }, `${what} (${s.description}). On hand will be ${after}.`);
  },
});

export async function applyStockMovement(c: pg.PoolClient, a: z.infer<typeof stockArgs>, by: string) {
  const s = (await c.query('SELECT on_hand, reserved FROM inv.stock WHERE part_no = $1 FOR UPDATE', [a.part_no])).rows[0];
  if (!s) throw new ToolError(`Unknown part ${a.part_no}.`);
  let onHand = s.on_hand as number;
  let reserved = s.reserved as number;
  let ref = a.work_order_id ?? null;
  if (a.movement === 'receive') onHand += a.qty;
  else if (a.movement === 'adjust') onHand = a.qty;
  else {
    if (a.qty > onHand) throw new ToolError(`Stock changed: only ${onHand} of ${a.part_no} on hand.`);
    onHand -= a.qty;
    // Issuing consumes a matching reservation first.
    const res = (await c.query(
      `SELECT id, qty FROM inv.reservations WHERE part_no = $1 AND status = 'reserved' AND ($2::text IS NULL OR work_order_id = $2) ORDER BY at LIMIT 1 FOR UPDATE`,
      [a.part_no, a.work_order_id ?? null],
    )).rows[0];
    if (res) {
      const take = Math.min(res.qty, a.qty);
      reserved -= take;
      await c.query(`UPDATE inv.reservations SET status = 'issued' WHERE id = $1`, [res.id]);
      ref = ref ?? res.id;
    }
  }
  reserved = Math.min(Math.max(0, reserved), onHand);
  await c.query('UPDATE inv.stock SET on_hand = $2, reserved = $3 WHERE part_no = $1', [a.part_no, onHand, reserved]);
  const qty = a.movement === 'adjust' ? onHand - s.on_hand : a.movement === 'issue' ? -a.qty : a.qty;
  const m = (await c.query(
    `INSERT INTO inv.stock_movements (part_no, type, qty, on_hand_after, reserved_after, ref, note, by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [a.part_no, a.movement, qty, onHand, reserved, ref, a.note ?? null, by],
  )).rows[0];
  if (a.work_order_id && a.movement === 'issue')
    await c.query(`INSERT INTO cmms.work_order_events (work_order_id, type, text, by) SELECT $1,'parts',$2,$3 WHERE EXISTS (SELECT 1 FROM cmms.work_orders WHERE id = $1)`, [a.work_order_id, `issued ${a.qty} × ${a.part_no}`, by]);
  return { kind: 'stock_movement', id: `MV-${m.id}`, part_no: a.part_no, movement: a.movement, on_hand: onHand, reserved, available: onHand - reserved };
}
registerCommitter('prepare_stock_update', (c, a, ctx) => applyStockMovement(c, a, ctx.userId));

// ---------------------------------------------------------------- photos
export const requestPhoto = defineTool({
  name: 'request_photo',
  kind: 'read',
  description:
    'Open the camera on the user\'s phone so they can show you something (a part, a leak, a gauge, an alarm screen, a nameplate, a defect). ' +
    'Use when seeing it would help diagnose or document. Tell the user what to photograph. The photo arrives as an image followed by a short text note; then describe what you see.',
  args: z.object({ what: z.string().describe('What to photograph, in the user\'s language, e.g. "belt ka close-up"') }),
  handler: async ({ what }) => ({ camera_opened: true, what, next_step: 'Ask the user to take the photo. Wait for it before continuing.' }),
});

export const operationTools = [prepareWorkOrderUpdate, prepareStockUpdate, requestPhoto];
