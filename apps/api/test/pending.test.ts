import { afterAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db/client.js';
import { runTool } from '../src/tools/run.js';
import { newCtx } from './helpers.js';

const woArgs = { machine_id: 'M4', type: 'breakdown', priority: 'high', symptom: 'TEST E-217' };
const countWOs = async () => (await pool.query(`SELECT count(*)::int n FROM cmms.work_orders WHERE symptom = 'TEST E-217'`)).rows[0].n;

afterAll(async () => {
  await pool.query(`DELETE FROM cmms.work_orders WHERE symptom = 'TEST E-217'`);
  await pool.end();
});

describe('pending-action protocol', () => {
  it('prepare does not write business tables', async () => {
    const ctx = await newCtx();
    const before = await countWOs();
    const r = await runTool('prepare_work_order', woArgs, ctx);
    expect(r.ok).toBe(true);
    expect((r.result as any).pending_action_id).toMatch(/[0-9a-f-]{36}/);
    expect(await countWOs()).toBe(before);
    expect(ctx.events.some(([e]) => e === 'pending_action')).toBe(true);
  });

  it('commit without prepare fails', async () => {
    const ctx = await newCtx();
    const r = await runTool('confirm_action', { pending_action_id: '00000000-0000-0000-0000-000000000000' }, ctx);
    expect(r.ok).toBe(false);
    expect((r.result as any).reason).toMatch(/no such pending action/);
  });

  it('commits once, and a double commit fails', async () => {
    const ctx = await newCtx();
    const p = (await runTool('prepare_work_order', woArgs, ctx)).result as any;
    const before = await countWOs();
    const c1 = await runTool('confirm_action', { pending_action_id: p.pending_action_id }, ctx);
    expect(c1.ok).toBe(true);
    expect((c1.result as any).record.id).toMatch(/^WO-\d+$/);
    expect(await countWOs()).toBe(before + 1);
    const c2 = await runTool('confirm_action', { pending_action_id: p.pending_action_id }, ctx);
    expect(c2.ok).toBe(false);
    expect((c2.result as any).reason).toMatch(/already committed/);
    expect(await countWOs()).toBe(before + 1);
  });

  it('expired actions cannot be committed', async () => {
    const ctx = await newCtx();
    const p = (await runTool('prepare_work_order', woArgs, ctx)).result as any;
    await pool.query(`UPDATE ops.pending_actions SET expires_at = now() - interval '1 second' WHERE id = $1`, [p.pending_action_id]);
    const r = await runTool('confirm_action', { pending_action_id: p.pending_action_id }, ctx);
    expect(r.ok).toBe(false);
    expect((r.result as any).reason).toMatch(/expired/);
  });

  it('another session cannot commit my action', async () => {
    const mine = await newCtx();
    const theirs = await newCtx('U02');
    const p = (await runTool('prepare_work_order', woArgs, mine)).result as any;
    const r = await runTool('confirm_action', { pending_action_id: p.pending_action_id }, theirs);
    expect(r.ok).toBe(false);
    expect((r.result as any).reason).toMatch(/another session/);
  });

  it('cancelled actions cannot be committed', async () => {
    const ctx = await newCtx();
    const p = (await runTool('prepare_work_order', woArgs, ctx)).result as any;
    expect((await runTool('cancel_action', { pending_action_id: p.pending_action_id }, ctx)).ok).toBe(true);
    expect((await runTool('confirm_action', { pending_action_id: p.pending_action_id }, ctx)).ok).toBe(false);
  });

  it('a failing committer rolls back and leaves the action pending', async () => {
    const ctx = await newCtx();
    const p = (await runTool('prepare_part_reservation', { part_no: '7008-ACP4', qty: 1 }, ctx)).result as any;
    // Stock disappears between prepare and confirm.
    await pool.query(`UPDATE inv.stock SET reserved = on_hand WHERE part_no = '7008-ACP4'`);
    const r = await runTool('confirm_action', { pending_action_id: p.pending_action_id }, ctx);
    expect(r.ok).toBe(false);
    expect((r.result as any).reason).toMatch(/Stock changed/);
    const row = (await pool.query('SELECT status FROM ops.pending_actions WHERE id = $1', [p.pending_action_id])).rows[0];
    expect(row.status).toBe('pending');
    const res = (await pool.query(`SELECT count(*)::int n FROM inv.reservations WHERE part_no = '7008-ACP4'`)).rows[0].n;
    expect(res).toBe(0);
    await pool.query(`UPDATE inv.stock SET reserved = 0 WHERE part_no = '7008-ACP4'`);
  });

  it('LOTO permit requires every step confirmed', async () => {
    const ctx = await newCtx();
    const r = await runTool('prepare_loto_permit', { machine_id: 'M4', steps_confirmed: [1, 2, 3, 4, 5] }, ctx);
    expect(r.ok).toBe(false);
    expect((r.result as any).error).toMatch(/not confirmed: 6/);
  });

  it('rejects invalid args with a message the model can use', async () => {
    const ctx = await newCtx();
    const r = await runTool('prepare_work_order', { machine_id: 'M4', type: 'urgent' }, ctx);
    expect(r.ok).toBe(false);
    expect((r.result as any).error).toMatch(/Invalid arguments: type/);
  });

  it('enforces role-based tools', async () => {
    const ctx = await newCtx('U07', 'stores');
    const r = await runTool('prepare_ncr', { part_no: 'A-45', batch_no: 'X', defect: 'x', qty: 1, hold_batch: false }, ctx);
    expect(r.ok).toBe(false);
    expect((r.result as any).error).toMatch(/not allowed/);
  });
});
