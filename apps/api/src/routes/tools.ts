import type { Role } from '@saathi/shared';
import { Router } from 'express';
import { pool } from '../db/client.js';
import { emitFor } from '../realtime/events.js';
import { runTool } from '../tools/run.js';

export const toolsRouter = Router();

// Body: { sessionId, args }. The user and role come from the session row, never from the client.
toolsRouter.post('/tools/:name', async (req, res) => {
  const sessionId = String(req.body?.sessionId ?? '');
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return res.status(400).json({ ok: false, result: { error: 'sessionId required' } });
  const s = (await pool.query('SELECT s.id, s.user_id, u.role FROM ops.sessions s JOIN ops.users u ON u.id = s.user_id WHERE s.id = $1', [sessionId])).rows[0];
  if (!s) return res.status(404).json({ ok: false, result: { error: 'unknown session' } });
  const out = await runTool(req.params.name, req.body?.args ?? {}, { sessionId, userId: s.user_id, role: s.role as Role, emit: emitFor(sessionId) });
  res.json(out);
});
