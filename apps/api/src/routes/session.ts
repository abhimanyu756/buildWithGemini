import type { Role, SessionResponse } from '@saathi/shared';
import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config.js';
import { pool } from '../db/client.js';
import { genaiLive, hasGemini, isVertex } from '../lib/gemini.js';
import { issueTicket } from '../live/proxy.js';
import { log } from '../lib/log.js';
import { emitFor, emitGlobal } from '../realtime/events.js';
import { buildLiveConfig } from '../session/liveConfig.js';
import { logEvent } from '../systems/eventlog.js';
import { indexSession } from '../systems/knowledge.js';
import { addMinutes, remainingMinutes } from '../usage/liveUsage.js';

export const sessionRouter = Router();

const Req = z.object({
  userId: z.string(),
  machineId: z.string().optional(),
  lang: z.enum(['auto', 'hi', 'ta', 'kn', 'mr', 'en']).default('auto'),
  resumeHandle: z.string().optional(),
  sessionId: z.string().uuid().optional(),
  noisy: z.boolean().optional(),
});

sessionRouter.post('/session', async (req, res) => {
  const p = Req.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: p.error.message });
  const a = p.data;
  if (!hasGemini()) return res.status(503).json({ error: 'gemini_not_configured', message: 'Set GOOGLE_GENAI_USE_VERTEXAI=true or GEMINI_API_KEY in .env' });
  const remaining = await remainingMinutes();
  if (remaining <= 0) return res.status(429).json({ error: 'daily_cap_reached', remainingMinutes: 0 });

  const u = (await pool.query('SELECT id, name, role FROM ops.users WHERE id = $1', [a.userId])).rows[0];
  if (!u) return res.status(400).json({ error: 'unknown user' });

  let sessionId = a.sessionId;
  let resumeHandle = a.resumeHandle;
  if (sessionId) {
    const s = (await pool.query('SELECT id, resume_handle FROM ops.sessions WHERE id = $1 AND user_id = $2', [sessionId, u.id])).rows[0];
    if (!s) sessionId = undefined;
    else resumeHandle ??= s.resume_handle ?? undefined;
  }
  if (!sessionId) {
    sessionId = (await pool.query('INSERT INTO ops.sessions (user_id, machine_id) VALUES ($1,$2) RETURNING id', [u.id, a.machineId ?? null])).rows[0].id as string;
    emitGlobal()('session_started', { sessionId, userId: u.id, userName: u.name, machineId: a.machineId, at: new Date().toISOString() });
    void logEvent({ category: 'session', message: `Voice session started: ${u.name} (${u.role})${a.machineId ? ` at ${a.machineId}` : ''}, language ${a.lang}${a.noisy ? ', noisy-floor mode' : ''}`, sessionId, userId: u.id });
  } else {
    void logEvent({ category: 'session', message: `Voice session reconnected (resume ${resumeHandle ? 'with' : 'without'} handle)`, sessionId, userId: u.id });
  }

  const config = await buildLiveConfig({ userId: u.id, role: u.role as Role, machineId: a.machineId, lang: a.lang, resumeHandle, noisy: a.noisy });
  const expireTime = new Date(Date.now() + 30 * 60_000).toISOString();
  if (isVertex()) {
    // Vertex AI: no ephemeral tokens. The browser connects to our /live proxy with a one-time ticket.
    const ticket = issueTicket({ sessionId, userId: u.id, role: u.role as Role, config });
    return res.json({ mode: 'proxy', token: ticket, sessionId, model: env.GEMINI_LIVE_MODEL, expiresAt: expireTime, remainingMinutes: remaining, idleTimeoutS: env.IDLE_SESSION_TIMEOUT_S });
  }
  try {
    const token = await genaiLive().authTokens.create({
      config: {
        uses: 1,
        expireTime,
        newSessionExpireTime: new Date(Date.now() + 60_000).toISOString(),
        liveConnectConstraints: { model: env.GEMINI_LIVE_MODEL, config },
        lockAdditionalFields: [], // lock exactly the fields set above
      },
    });
    const body: SessionResponse & { config: typeof config; mode: 'direct' } = {
      mode: 'direct',
      token: token.name!,
      sessionId,
      model: env.GEMINI_LIVE_MODEL,
      expiresAt: expireTime,
      remainingMinutes: remaining,
      idleTimeoutS: env.IDLE_SESSION_TIMEOUT_S,
      config,
    };
    res.json(body);
  } catch (e: any) {
    log.error({ err: e?.message }, 'token mint failed');
    res.status(502).json({ error: 'token_mint_failed', message: e?.message });
  }
});

sessionRouter.post('/usage/heartbeat', async (req, res) => {
  const p = z.object({ sessionId: z.string().uuid(), seconds: z.number().min(0).max(60), ended: z.boolean().optional() }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: p.error.message });
  const today = await addMinutes(p.data.sessionId, p.data.seconds / 60);
  if (p.data.ended) {
    const r = await pool.query('UPDATE ops.sessions SET ended_at = now() WHERE id = $1 AND ended_at IS NULL RETURNING user_id, round(minutes, 2) AS minutes', [p.data.sessionId]);
    emitFor(p.data.sessionId)('session_ended', { sessionId: p.data.sessionId, at: new Date().toISOString() });
    if (r.rowCount) {
      void logEvent({ category: 'session', message: `Voice session ended (${r.rows[0].minutes} min)`, sessionId: p.data.sessionId, userId: r.rows[0].user_id });
      // What the worker said becomes searchable knowledge (as an unverified chat).
      indexSession(p.data.sessionId)
        .then((n) => { if (n) void logEvent({ category: 'knowledge', message: `Session transcript indexed into knowledge base (${n} chunk${n > 1 ? 's' : ''})`, sessionId: p.data.sessionId, ref: `CHAT-${p.data.sessionId.slice(0, 8).toUpperCase()}` }); })
        .catch((e) => log.warn({ err: e.message }, 'session index failed'));
    }
  }
  emitGlobal()('usage', { minutesToday: today, cap: env.DAILY_LIVE_MINUTES_CAP });
  res.json({ minutesToday: today, cap: env.DAILY_LIVE_MINUTES_CAP, stop: today >= env.DAILY_LIVE_MINUTES_CAP });
});

sessionRouter.post('/session/:id/resume-handle', async (req, res) => {
  await pool.query('UPDATE ops.sessions SET resume_handle = $2 WHERE id = $1', [req.params.id, String(req.body?.handle ?? '')]);
  res.json({ ok: true });
});
