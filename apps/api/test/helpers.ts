import { pool } from '../src/db/client.js';
import type { ToolCtx } from '../src/tools/registry.js';

export async function newCtx(userId = 'U01', role: ToolCtx['role'] = 'technician'): Promise<ToolCtx & { events: Array<[string, unknown]> }> {
  const sessionId = (await pool.query(`INSERT INTO ops.sessions (user_id, machine_id) VALUES ($1,'M4') RETURNING id`, [userId])).rows[0].id;
  const events: Array<[string, unknown]> = [];
  return { sessionId, userId, role, emit: (e, p) => events.push([e, p]), events };
}
