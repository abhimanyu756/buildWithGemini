import { afterAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db/client.js';
import { runAction } from '../src/systems/actions.js';
import { indexSession } from '../src/systems/knowledge.js';
import { runTool } from '../src/tools/run.js';
import { deleteWorkOrders, newCtx } from './helpers.js';

const SYM = 'TEST-OPS belt slipping';
const PART = 'SB-8M-1200';

async function commit(ctx: Awaited<ReturnType<typeof newCtx>>, tool: string, args: unknown) {
  const p = await runTool(tool, args, ctx);
  expect(p.ok, JSON.stringify(p.result)).toBe(true);
  const c = await runTool('confirm_action', { pending_action_id: (p.result as any).pending_action_id }, ctx);
  expect(c.ok, JSON.stringify(c.result)).toBe(true);
  return (c.result as any).record;
}
const stock = async () => (await pool.query('SELECT on_hand, reserved FROM inv.stock WHERE part_no = $1', [PART])).rows[0];
let stock0: { on_hand: number; reserved: number };
const prIds: string[] = [];
const sessions: string[] = [];

afterAll(async () => {
  await deleteWorkOrders(`symptom LIKE 'TEST-OPS%'`);
  if (stock0) await pool.query('UPDATE inv.stock SET on_hand = $2, reserved = $3 WHERE part_no = $1', [PART, stock0.on_hand, stock0.reserved]);
  await pool.query(`DELETE FROM inv.stock_movements WHERE by IN ('U07','U01','U06') AND at > now() - interval '5 minutes'`);
  await pool.query(`DELETE FROM inv.reservations WHERE part_no = $1 AND at > now() - interval '5 minutes'`, [PART]);
  await pool.query('DELETE FROM inv.purchase_requests WHERE id = ANY($1)', [prIds]);
  await pool.query(`DELETE FROM kb.documents WHERE uri = ANY($1)`, [sessions.map((s) => `live:session:${s}`)]);
  await pool.end();
});

describe('work orders become knowledge', () => {
  it('a new voice work order is indexed as a ticket and gets photos from the session', async () => {
    const ctx = await newCtx();
    await pool.query(`INSERT INTO ops.photos (id, session_id, user_id, mime, data) VALUES ('PHO-T' || floor(random()*1e6)::text, $1, 'U01', 'image/jpeg', '\\xffd8')`, [ctx.sessionId]);
    const wo = await commit(ctx, 'prepare_work_order', { machine_id: 'M4', type: 'breakdown', priority: 'high', symptom: SYM, alarm_code: 'E-217' });
    expect(wo.photos.length).toBe(1);
    const doc = (await pool.query(`SELECT d.type, c.citation, c.text FROM kb.documents d JOIN kb.chunks c ON c.document_id = d.id WHERE d.id = $1`, [wo.id])).rows[0];
    expect(doc.type).toBe('ticket');
    expect(doc.citation).toBe(`Ticket ${wo.id} (open)`);
    expect(doc.text).toContain(SYM);
  });

  it('closing requires root cause and resolution, then re-indexes with the fix', async () => {
    const ctx = await newCtx();
    const wo = await commit(ctx, 'prepare_work_order', { machine_id: 'M4', type: 'breakdown', priority: 'medium', symptom: `${SYM} 2` });
    const bad = await runTool('prepare_work_order_update', { work_order_id: wo.id, status: 'closed' }, ctx);
    expect(bad.ok).toBe(false);
    const r = await commit(ctx, 'prepare_work_order_update', { work_order_id: wo.id, status: 'closed', root_cause: 'belt tension low', resolution: 'retensioned belt to 40 Hz' });
    expect(r.indexed_as_knowledge).toBe(true);
    const w = (await pool.query('SELECT status, closed_at, resolution FROM cmms.work_orders WHERE id = $1', [wo.id])).rows[0];
    expect(w.status).toBe('closed');
    expect(w.closed_at).not.toBeNull();
    const c = (await pool.query(`SELECT citation, text FROM kb.chunks WHERE document_id = $1`, [wo.id])).rows[0];
    expect(c.citation).toBe(`Ticket ${wo.id}`);
    expect(c.text).toContain('retensioned belt to 40 Hz');
  });

  it('a voice session with enough speech is indexed as an unverified chat', async () => {
    const ctx = await newCtx();
    sessions.push(ctx.sessionId);
    await pool.query(`INSERT INTO ops.transcripts (session_id, who, text, lang) VALUES ($1,'worker','M4 pe E-217 aaya, belt dheela tha, tension theek kiya to garam hona band ho gaya','HI-EN')`, [ctx.sessionId]);
    expect(await indexSession(ctx.sessionId)).toBe(1);
    const c = (await pool.query(`SELECT c.approved, d.type FROM kb.chunks c JOIN kb.documents d ON d.id = c.document_id WHERE d.uri = $1`, [`live:session:${ctx.sessionId}`])).rows[0];
    expect(c).toEqual({ approved: false, type: 'chat' });
  });
});

describe('inventory', () => {
  it('stores can receive and count stock; every change is in the ledger', async () => {
    stock0 = await stock();
    const ctx = await newCtx('U07', 'stores');
    const r = await commit(ctx, 'prepare_stock_update', { part_no: PART, movement: 'receive', qty: 5 });
    expect(r.on_hand).toBe(stock0.on_hand + 5);
    const a = await commit(ctx, 'prepare_stock_update', { part_no: PART, movement: 'adjust', qty: 3 });
    expect(a.on_hand).toBe(3);
    const moves = (await pool.query(`SELECT type, qty FROM inv.stock_movements WHERE part_no = $1 AND by = 'U07' ORDER BY id DESC LIMIT 2`, [PART])).rows;
    expect(moves).toEqual([{ type: 'adjust', qty: 3 - (stock0.on_hand + 5) }, { type: 'receive', qty: 5 }]);
  });

  it('a technician cannot receive stock, but can issue', async () => {
    const ctx = await newCtx();
    const r = await runTool('prepare_stock_update', { part_no: PART, movement: 'receive', qty: 5 }, ctx);
    expect(r.ok).toBe(false);
    const before = await stock();
    const i = await commit(ctx, 'prepare_stock_update', { part_no: PART, movement: 'issue', qty: 1 });
    expect(i.on_hand).toBe(before.on_hand - 1);
  });

  it('dashboard: reservation issue consumes that reservation; PR order + receive adds stock and notifies', async () => {
    const ctx = await newCtx();
    await pool.query('UPDATE inv.stock SET on_hand = 4, reserved = 0 WHERE part_no = $1', [PART]);
    const res = await commit(ctx, 'prepare_part_reservation', { part_no: PART, qty: 2 });
    expect(await stock()).toEqual({ on_hand: 4, reserved: 2 });
    await runAction('reservation', res.id, 'issue', {}, 'U07');
    expect(await stock()).toEqual({ on_hand: 2, reserved: 0 });
    await expect(runAction('reservation', res.id, 'issue', {}, 'U07')).rejects.toThrow(/issued/);

    const pr = await commit(ctx, 'prepare_purchase_request', { part_no: PART, qty: 6, reason: 'test' });
    prIds.push(pr.id);
    await runAction('purchase_request', pr.id, 'place_order', {}, 'U06');
    const n = (await pool.query(`SELECT channel FROM ops.notifications WHERE ref = $1`, [pr.id])).rows;
    expect(n.map((x) => x.channel)).toContain('vendor_portal');
    await runAction('purchase_request', pr.id, 'receive', {}, 'U07');
    expect((await stock()).on_hand).toBe(8);
    await expect(runAction('purchase_request', pr.id, 'receive', {}, 'U07')).rejects.toThrow(/already received/);
  });
});
