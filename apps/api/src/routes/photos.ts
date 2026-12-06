// Photos from the technician's camera: stored in Postgres (small JPEGs), linked to the session and later to a work order.
import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/client.js';
import { emitFor } from '../realtime/events.js';
import { logEvent } from '../systems/eventlog.js';

export const photosRouter = Router();

const Upload = z.object({
  sessionId: z.string().uuid(),
  data: z.string().min(100).max(4_000_000), // base64 JPEG
  mime: z.enum(['image/jpeg', 'image/png', 'image/webp']).default('image/jpeg'),
  caption: z.string().max(300).optional(),
});

photosRouter.post('/photos', async (req, res) => {
  const p = Upload.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: p.error.message });
  const s = (await pool.query('SELECT user_id, machine_id FROM ops.sessions WHERE id = $1', [p.data.sessionId])).rows[0];
  if (!s) return res.status(404).json({ error: 'unknown session' });
  const id = `PHO-${String((await pool.query(`SELECT nextval('ops.photo_seq') AS n`)).rows[0].n).padStart(4, '0')}`;
  const bytes = Buffer.from(p.data.data, 'base64');
  await pool.query('INSERT INTO ops.photos (id, session_id, user_id, machine_id, mime, data, caption) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [id, p.data.sessionId, s.user_id, s.machine_id, p.data.mime, bytes, p.data.caption ?? null]);
  emitFor(p.data.sessionId)('photo', { sessionId: p.data.sessionId, id, machineId: s.machine_id, at: new Date().toISOString() });
  void logEvent({ category: 'photo', message: `Photo ${id} taken (${Math.round(bytes.length / 1024)} KB)${p.data.caption ? `: ${p.data.caption}` : ''}; sent to the agent`, sessionId: p.data.sessionId, userId: s.user_id, ref: id });
  res.json({ id });
});

photosRouter.get('/photos/:id', async (req, res) => {
  const r = (await pool.query('SELECT mime, data FROM ops.photos WHERE id = $1', [req.params.id])).rows[0];
  if (!r) return res.status(404).end();
  res.setHeader('content-type', r.mime);
  res.setHeader('cache-control', 'private, max-age=3600');
  res.end(r.data);
});
