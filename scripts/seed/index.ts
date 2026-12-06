// Seeds all mock plant systems from data/seed/*.json and data/tickets/tickets.json.
// Idempotent: truncates the business tables (not kb.chunks / embedding cache) and reloads.
import 'dotenv/config';
import { readFileSync } from 'node:fs';
import pg from 'pg';

const root = new URL('../../data/', import.meta.url);
const j = (p: string) => JSON.parse(readFileSync(new URL(p, root), 'utf8'));

const machines = j('seed/machines.json');
const users = j('seed/users.json');
const shifts = j('seed/shifts.json');
const parts = j('seed/parts.json') as Array<[string, string, string[], string, number, string, number, number]>;
const pm = j('seed/pm.json');
const loto = j('seed/loto.json') as Record<string, Array<[number, string, string]>>;
const quality = j('seed/quality.json');
const setup = j('seed/setup_sheets.json');
const wos = j('seed/work_orders.json');
const tickets = j('tickets/tickets.json');

const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
const q = (sql: string, params: unknown[] = []) => db.query(sql, params);

await q('BEGIN');
try {
  await q(`TRUNCATE ops.audit_log, ops.turn_metrics, ops.pending_actions, ops.sessions, ops.live_usage, ops.changeovers,
    ops.production_logs, ops.setup_sheets, ops.shifts, cmms.work_order_events, cmms.pm_records, cmms.pm_steps, cmms.pm_plans,
    cmms.work_orders, inv.reservations, inv.purchase_requests, inv.stock, inv.parts, qms.specs, qms.ncrs, qms.complaints,
    ehs.loto_procedures, ehs.permits, ehs.incidents, kb.knowledge_entries, ops.users, ops.machines,
    ops.transcripts, ops.event_log, ops.photos, ops.notifications, inv.stock_movements CASCADE`);
  // kb.alarm_codes and manual/ticket chunks belong to ingestion; only captured fixes are reset here.
  // Captured fixes and knowledge learned from live operations (work orders, voice sessions) are reset too.
  await q(`DELETE FROM kb.documents WHERE type = 'fix' OR uri LIKE 'live:%'`);
  // Reset human-readable id sequences.
  for (const [seq, v] of [['cmms.wo_seq', 1043], ['inv.res_seq', 12], ['inv.pr_seq', 5], ['qms.ncr_seq', 7], ['ehs.permit_seq', 4], ['ehs.incident_seq', 3], ['kb.entry_seq', 31], ['ops.photo_seq', 1]] as const)
    await q(`SELECT setval('${seq}', ${v}, false)`);

  for (const m of machines)
    await q('INSERT INTO ops.machines VALUES ($1,$2,$3,$4,$5,$6,$7)', [m.id, m.name, m.model, m.line, m.location, m.qr_code, m.criticality]);
  for (const u of users)
    await q('INSERT INTO ops.users VALUES ($1,$2,$3,$4,$5,$6,$7)', [u.id, u.name, u.role, u.skills, u.languages, u.shift, u.phone]);
  for (const s of shifts)
    await q('INSERT INTO ops.shifts (line,date,shift_code,supervisor_id) VALUES ($1,$2,$3,$4)', [s.line, s.date, s.shift_code, s.supervisor_id]);

  for (const [part_no, desc, models, uom, reorder, bin, onHand] of parts) {
    await q('INSERT INTO inv.parts VALUES ($1,$2,$3,$4,$5,$6)', [part_no, desc, models, uom, reorder, bin]);
    await q('INSERT INTO inv.stock (part_no, store, on_hand, reserved) VALUES ($1,$2,$3,0)', [part_no, 'Main store', onHand]);
  }

  for (const p of pm.plans) {
    await q('INSERT INTO cmms.pm_plans VALUES ($1,$2,$3,$4)', [p.id, p.machine_id, p.frequency, p.due_date]);
    const model = machines.find((m: any) => m.id === p.machine_id).model;
    for (const [n, text, min, max, unit] of pm.steps[model] ?? [])
      await q('INSERT INTO cmms.pm_steps VALUES ($1,$2,$3,$4,$5,$6)', [p.id, n, text, min, max, unit]);
  }

  for (const [model, steps] of Object.entries(loto))
    for (const [n, text, src] of steps) await q('INSERT INTO ehs.loto_procedures VALUES ($1,$2,$3,$4)', [model, n, text, src]);

  for (const s of quality.specs) await q('INSERT INTO qms.specs VALUES ($1,$2,$3,$4,$5,$6,$7)', s);
  for (const c of quality.complaints) await q('INSERT INTO qms.complaints VALUES ($1,$2,$3,$4,$5,$6)', c);
  for (const n of quality.ncrs) await q('INSERT INTO qms.ncrs VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', n);

  for (const s of setup)
    await q('INSERT INTO ops.setup_sheets VALUES ($1,$2,$3,$4,$5)', [s.part_no, s.machine_model, s.parameters, s.tooling, s.sop_ref]);

  // Historical tickets become closed work orders with a T- prefix (legacy ticket numbering).
  for (const t of tickets) {
    await q(`INSERT INTO cmms.work_orders (id, machine_id, type, priority, status, symptom, notes, alarm_code, assigned_to, created_by, opened_at, closed_at)
      VALUES ($1,$2,'breakdown','medium',$3,$4,$5,$6,$7,$7,$8::date + time '09:00', CASE WHEN $3='closed' THEN $8::date + ($9 || ' minutes')::interval + time '09:00' END)`,
      [`T-${t.id}`, t.machine_id, t.status, t.symptom, t.notes, t.alarm_code, t.by, t.date, String(t.downtime_min)]);
  }
  for (const w of wos)
    await q(`INSERT INTO cmms.work_orders (id, machine_id, type, priority, status, symptom, assigned_to, created_by, opened_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [w.id, w.machine_id, w.type, w.priority, w.status, w.symptom, w.assigned_to, w.created_by, w.opened_at]);
  // A reservation already held against an open WO, so stock lookups show reserved > 0 somewhere.
  await q(`INSERT INTO inv.reservations VALUES ('RES-0011','CF-10',2,'WO-1041','reserved', now() - interval '1 day')`);
  await q(`UPDATE inv.stock SET reserved = 2 WHERE part_no = 'CF-10'`);

  await q('COMMIT');
  console.log(`seeded: ${machines.length} machines, ${users.length} users, ${parts.length} parts, ${tickets.length} tickets, ${wos.length} open WOs`);
} catch (e) {
  await q('ROLLBACK');
  throw e;
} finally {
  await db.end();
}
