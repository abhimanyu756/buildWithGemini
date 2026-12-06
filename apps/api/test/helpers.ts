import { pool } from '../src/db/client.js';
import type { ToolCtx } from '../src/tools/registry.js';

export async function newCtx(userId = 'U01', role: ToolCtx['role'] = 'technician'): Promise<ToolCtx & { events: Array<[string, unknown]> }> {
  const sessionId = (await pool.query(`INSERT INTO ops.sessions (user_id, machine_id) VALUES ($1,'M4') RETURNING id`, [userId])).rows[0].id;
  const events: Array<[string, unknown]> = [];
  return { sessionId, userId, role, emit: (e, p) => events.push([e, p]), events };
}

/** Delete test work orders with everything that references them (timeline, photos, KB ticket docs). */
export async function deleteWorkOrders(where: string, params: unknown[] = []) {
  const ids = (await pool.query(`SELECT id FROM cmms.work_orders WHERE ${where}`, params)).rows.map((r) => r.id);
  if (!ids.length) return;
  await pool.query('DELETE FROM cmms.work_order_events WHERE work_order_id = ANY($1)', [ids]);
  await pool.query('UPDATE ops.photos SET work_order_id = NULL WHERE work_order_id = ANY($1)', [ids]);
  await pool.query('DELETE FROM kb.documents WHERE id = ANY($1)', [ids]);
  await pool.query('DELETE FROM cmms.work_orders WHERE id = ANY($1)', [ids]);
}
