// System event log (ops.event_log) and the mock outbound channel (ops.notifications), both streamed live.
import { pool, type Db } from '../db/client.js';
import { log } from '../lib/log.js';
import { emitGlobal } from '../realtime/events.js';

export interface LogInput {
  level?: 'info' | 'warn' | 'error';
  category: string; // session | voice | action | dashboard | inventory | notify | photo | knowledge | system
  message: string;
  sessionId?: string | null;
  userId?: string | null;
  ref?: string | null;
  data?: unknown;
}

export async function logEvent(e: LogInput, db: Db = pool) {
  try {
    const r = await db.query(
      `INSERT INTO ops.event_log (level, category, message, session_id, user_id, ref, data) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, at`,
      [e.level ?? 'info', e.category, e.message.slice(0, 1000), e.sessionId ?? null, e.userId ?? null, e.ref ?? null, e.data === undefined ? null : JSON.stringify(e.data)],
    );
    emitGlobal()('log_event', { id: Number(r.rows[0].id), at: new Date(r.rows[0].at).toISOString(), level: e.level ?? 'info', category: e.category, message: e.message, sessionId: e.sessionId, userId: e.userId, ref: e.ref });
  } catch (err) {
    log.warn({ err: (err as Error).message }, 'event log insert failed');
  }
}

/** Mock notification: stored and shown as a toast; nothing leaves the system. */
export async function notify(n: { channel: 'sms' | 'whatsapp' | 'email' | 'vendor_portal'; to: string; text: string; ref?: string; sessionId?: string | null }, db: Db = pool) {
  await db.query('INSERT INTO ops.notifications (channel, recipient, text, ref, session_id) VALUES ($1,$2,$3,$4,$5)', [n.channel, n.to, n.text.slice(0, 500), n.ref ?? null, n.sessionId ?? null]);
  emitGlobal()('notification', { sessionId: n.sessionId ?? undefined, channel: n.channel, to: n.to, text: n.text });
  await logEvent({ category: 'notify', message: `${n.channel.toUpperCase()} to ${n.to}: ${n.text.slice(0, 120)}`, sessionId: n.sessionId, ref: n.ref }, db);
}

export function recordUpdated(kind: string, id: string, action: string, by?: string) {
  emitGlobal()('record_updated', { kind, id, action, by, at: new Date().toISOString() });
}
