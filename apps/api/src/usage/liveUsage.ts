// Daily Live API minutes cap (cost guardrail). Minutes are reported by the client heartbeat.
import { env } from '../config.js';
import { pool } from '../db/client.js';

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

export async function minutesToday(): Promise<number> {
  const r = await pool.query('SELECT minutes FROM ops.live_usage WHERE day = $1', [today()]);
  return Number(r.rows[0]?.minutes ?? 0);
}
export async function remainingMinutes() {
  return Math.max(0, env.DAILY_LIVE_MINUTES_CAP - (await minutesToday()));
}
export async function addMinutes(sessionId: string, minutes: number) {
  const m = Math.max(0, Math.min(minutes, 1)); // a heartbeat never reports more than a minute
  await pool.query(
    `INSERT INTO ops.live_usage (day, minutes) VALUES ($1, $2) ON CONFLICT (day) DO UPDATE SET minutes = ops.live_usage.minutes + EXCLUDED.minutes`,
    [today(), m],
  );
  await pool.query('UPDATE ops.sessions SET minutes = minutes + $2 WHERE id = $1', [sessionId, m]);
  return minutesToday();
}
