import { pool } from '../db/client.js';

/** E217, e 217, E_217, "e-217" -> E-217. Letters then digits. */
export function normaliseCode(code: string): string {
  const m = code.trim().toUpperCase().replace(/[\s_.]/g, '').match(/^([A-Z]+)-?(\d+)$/);
  return m ? `${m[1]}-${m[2]}` : code.trim().toUpperCase();
}

export async function lookupAlarm(machineId: string, code: string) {
  const norm = normaliseCode(code);
  const m = (await pool.query('SELECT id, model FROM ops.machines WHERE id = $1', [machineId])).rows[0];
  if (!m) return { found: false, error: `unknown machine ${machineId}` };
  const a = (await pool.query('SELECT * FROM kb.alarm_codes WHERE machine_model = $1 AND code = $2', [m.model, norm])).rows[0];
  const recent = (
    await pool.query(
      `SELECT id, opened_at::date AS date,
              COALESCE(NULLIF(concat_ws(' · ', symptom, notes, 'Fix: ' || resolution), ''), '') AS notes FROM cmms.work_orders
       WHERE machine_id = $1 AND alarm_code = $2 ORDER BY opened_at DESC LIMIT 3`,
      [machineId, norm],
    )
  ).rows.map((r) => ({ ticket: r.id.replace(/^T-/, '#'), date: r.date, notes: r.notes }));
  if (!a) return { found: false, code: norm, machine_model: m.model, recent_tickets_on_this_machine: recent };
  return {
    found: true,
    code: norm,
    machine_model: m.model,
    message: a.message,
    probable_cause: a.cause,
    remedy: a.remedy,
    citation: `Manual ${m.model} ${a.manual_ref}`,
    recent_tickets_on_this_machine: recent,
  };
}
