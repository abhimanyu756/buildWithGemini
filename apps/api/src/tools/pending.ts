// Pending-action protocol (safety-critical):
//   prepare_* -> row in ops.pending_actions (no business-table writes) -> spoken read-back ->
//   confirm_action -> one transaction: verify pending/unexpired/same session -> committer -> committed.
import type pg from 'pg';
import { env } from '../config.js';
import { pool, tx } from '../db/client.js';
import { logEvent, recordUpdated } from '../systems/eventlog.js';
import { ToolError, type ToolCtx } from './registry.js';

export type Committer = (c: pg.PoolClient, payload: any, ctx: ToolCtx) => Promise<Record<string, unknown>>;
const committers = new Map<string, Committer>();
export function registerCommitter(tool: string, fn: Committer) {
  committers.set(tool, fn);
}

export async function createPending(ctx: ToolCtx, tool: string, payload: unknown, summary: string) {
  summary = summary.replace(/\.(\s*\.)+/g, '.').replace(/\s+/g, ' ').trim(); // "...symptom.." from model text ending in a period
  if (!committers.has(tool)) throw new Error(`no committer for ${tool}`);
  const r = await pool.query(
    `INSERT INTO ops.pending_actions (session_id, tool, payload, summary, created_by, expires_at)
     VALUES ($1,$2,$3,$4,$5, now() + make_interval(secs => $6)) RETURNING id`,
    [ctx.sessionId, tool, payload, summary, ctx.userId, env.PENDING_ACTION_TTL_S],
  );
  const id: string = r.rows[0].id;
  void logEvent({ category: 'action', message: `Prepared ${tool.replace('prepare_', '')}, awaiting spoken confirmation: ${summary}`, sessionId: ctx.sessionId, userId: ctx.userId, ref: id });
  ctx.emit('pending_action', { sessionId: ctx.sessionId, id, tool, summary, expiresInS: env.PENDING_ACTION_TTL_S });
  return {
    pending_action_id: id,
    summary_spoken: summary,
    expires_in_s: env.PENDING_ACTION_TTL_S,
    next_step: 'Read the summary back to the user in their language and ask for a clear yes. Then call confirm_action, or cancel_action on no.',
  };
}

type Outcome = { ok: true; tool: string; record: Record<string, unknown> } | { ok: false; reason: string };

export async function confirmPending(ctx: ToolCtx, id: string): Promise<Outcome> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { ok: false, reason: 'invalid pending_action_id; call the prepare tool again' };
  try {
    const out = await tx(async (c) => {
      const row = (await c.query('SELECT * FROM ops.pending_actions WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!row) return { ok: false as const, reason: 'no such pending action; call the prepare tool first' };
      if (row.session_id !== ctx.sessionId) return { ok: false as const, reason: 'this action belongs to another session' };
      if (row.status !== 'pending') return { ok: false as const, reason: `action is already ${row.status}` };
      if (new Date(row.expires_at) < new Date()) {
        await c.query(`UPDATE ops.pending_actions SET status = 'expired' WHERE id = $1`, [id]);
        return { ok: false as const, reason: 'action expired; prepare it again and re-read it to the user' };
      }
      const record = await committers.get(row.tool)!(c, row.payload, ctx);
      await c.query(`UPDATE ops.pending_actions SET status = 'committed', result = $2 WHERE id = $1`, [id, record]);
      return { ok: true as const, tool: row.tool as string, record };
    });
    if (out.ok) {
      ctx.emit('action_committed', { sessionId: ctx.sessionId, id, tool: out.tool, record: out.record });
      const rid = String(out.record.id ?? out.record.work_order_id ?? '');
      recordUpdated(String(out.record.kind ?? out.tool), rid, 'committed', ctx.userId);
      void logEvent({ category: 'action', message: `Confirmed by user and committed: ${out.record.kind ?? out.tool} ${rid}`, sessionId: ctx.sessionId, userId: ctx.userId, ref: rid, data: out.record });
    } else void logEvent({ level: 'warn', category: 'action', message: `Confirm rejected: ${out.reason}`, sessionId: ctx.sessionId, userId: ctx.userId, ref: id });
    return out;
  } catch (e) {
    // Committer failed: the transaction rolled back, the action stays pending and can be retried.
    if (e instanceof ToolError) return { ok: false, reason: e.message };
    throw e;
  }
}

export async function cancelPending(ctx: ToolCtx, id: string): Promise<Outcome | { ok: true; cancelled: string }> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { ok: false, reason: 'invalid pending_action_id' };
  const r = await pool.query(
    `UPDATE ops.pending_actions SET status = 'cancelled' WHERE id = $1 AND session_id = $2 AND status = 'pending' RETURNING id`,
    [id, ctx.sessionId],
  );
  if (!r.rowCount) return { ok: false, reason: 'nothing pending with that id in this session' };
  ctx.emit('action_cancelled', { sessionId: ctx.sessionId, id });
  void logEvent({ category: 'action', message: 'User declined; prepared action cancelled', sessionId: ctx.sessionId, userId: ctx.userId, ref: id });
  return { ok: true, cancelled: id };
}

export async function sweepExpired() {
  await pool.query(`UPDATE ops.pending_actions SET status = 'expired' WHERE status = 'pending' AND expires_at < now()`);
}
