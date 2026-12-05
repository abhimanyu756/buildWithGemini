import { z } from 'zod';
import { pool } from '../db/client.js';
import { lookupAlarm } from '../retrieval/alarm.js';
import { search } from '../retrieval/hybrid.js';
import { defineTool, ToolError } from './registry.js';

const machineId = z.string().describe('Machine id such as "M4". Use identify_machine first if the user said a name or number.');

/** Plant shifts (IST): A 06-14, B 14-22, C 22-06. */
export function currentShift(d = new Date()): 'A' | 'B' | 'C' {
  const h = Number(d.toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hour12: false }));
  return h >= 6 && h < 14 ? 'A' : h >= 14 && h < 22 ? 'B' : 'C';
}

export async function resolveMachine(nameOrCode: string) {
  const s = nameOrCode.trim();
  const num = s.match(/(\d+)/)?.[1];
  const r = await pool.query(
    `SELECT id, name, model, line, criticality FROM ops.machines
     WHERE upper(id) = upper($1) OR upper(qr_code) = upper($1) OR upper(model) = upper($1)
        OR name ILIKE '%' || $1 || '%' OR ($2::text IS NOT NULL AND id = 'M' || $2)
     ORDER BY (upper(id) = upper($1)) DESC, id LIMIT 3`,
    [s, num ?? null],
  );
  return r.rows;
}

async function requireMachine(id: string) {
  const m = (await pool.query('SELECT id, name, model, line FROM ops.machines WHERE id = $1', [id])).rows[0];
  if (!m) throw new ToolError(`Unknown machine "${id}". Call identify_machine with what the user said.`);
  return m as { id: string; name: string; model: string; line: string };
}

export const identifyMachine = defineTool({
  name: 'identify_machine',
  kind: 'read',
  description: 'Find the machine the user means. Use when the user names a machine ("machine 4", "M4", "HMC line 2", "compressor"). Returns id, model, line.',
  args: z.object({ name_or_code: z.string() }),
  handler: async ({ name_or_code }) => {
    const rows = await resolveMachine(name_or_code);
    return rows.length ? { matches: rows } : { matches: [], hint: 'No machine matched. Ask the user for the machine number.' };
  },
});

export const searchKnowledge = defineTool({
  name: 'search_knowledge',
  kind: 'read',
  description:
    'Search manuals, past breakdown tickets, shift chats (Hindi, Tamil, Kannada, Hinglish), one-point lessons, SOPs, specs and approved fixes. ' +
    'Use for any machine-specific fact, fix, setting or procedure. Always pass an English rewrite AND the user\'s original words. ' +
    'Do NOT answer machine-specific questions from memory.',
  args: z.object({
    query_en: z.string().describe('The question rewritten in short technical English, e.g. "E-217 spindle overtemperature cause fix HMC-500"'),
    query_original: z.string().describe("The user's words as spoken, in their language/script"),
    machine_id: z.string().optional(),
    source_types: z.array(z.enum(['manual', 'ticket', 'chat', 'opl', 'sop', 'spec', 'complaint', 'fix'])).optional(),
  }),
  handler: async (a) => {
    const r = await search({ queryEn: a.query_en, queryOriginal: a.query_original, machineId: a.machine_id, sourceTypes: a.source_types });
    return {
      confident: r.confident,
      results: r.results,
      ...(r.confident ? {} : { hint: 'No reliable source found. Say so and offer to escalate to an expert.' }),
    };
  },
});

export const lookupAlarmTool = defineTool({
  name: 'lookup_alarm',
  kind: 'read',
  description: 'Look up an alarm code in the machine manual\'s alarm table, plus the last 3 tickets with that code on this machine. Use first whenever the user mentions an alarm code (E-217, A-20, P-02...).',
  args: z.object({ machine_id: machineId, code: z.string().describe('Alarm code as heard, e.g. "E 217"') }),
  handler: async ({ machine_id, code }) => lookupAlarm(machine_id, code),
});

export const getMachineHistory = defineTool({
  name: 'get_machine_history',
  kind: 'read',
  description: 'Summarise past breakdowns on a machine: counts by alarm, total downtime, recent events, and repeat failures (same alarm 3+ times in the window). Use for "what failed last month", "is this repeating".',
  args: z.object({ machine_id: machineId, days: z.number().int().min(1).max(365).default(90) }),
  handler: async ({ machine_id, days }) => {
    const m = await requireMachine(machine_id);
    const rows = (
      await pool.query(
        `SELECT id, alarm_code, symptom, notes, opened_at::date AS date,
                EXTRACT(EPOCH FROM (closed_at - opened_at))/60 AS downtime_min
         FROM cmms.work_orders WHERE machine_id = $1 AND type = 'breakdown' AND opened_at > now() - make_interval(days => $2)
         ORDER BY opened_at DESC`,
        [machine_id, days],
      )
    ).rows;
    const byAlarm = new Map<string, { count: number; tickets: string[] }>();
    for (const r of rows) {
      const k = r.alarm_code ?? 'no alarm';
      const e = byAlarm.get(k) ?? { count: 0, tickets: [] };
      e.count++;
      e.tickets.push(r.id.replace(/^T-/, '#'));
      byAlarm.set(k, e);
    }
    const counts = [...byAlarm.entries()].sort((a, b) => b[1].count - a[1].count).map(([alarm, v]) => ({ alarm, ...v }));
    const repeats = counts.filter((c) => c.alarm !== 'no alarm' && c.count >= 3);
    return {
      machine: `${m.id} ${m.model} ${m.line}`,
      window_days: days,
      breakdowns: rows.length,
      downtime_min_total: Math.round(rows.reduce((a, r) => a + Number(r.downtime_min ?? 0), 0)),
      by_alarm: counts.slice(0, 6),
      repeat_failure: repeats.length > 0,
      repeat_alarms: repeats.map((r) => r.alarm),
      recent: rows.slice(0, 5).map((r) => ({ ticket: r.id.replace(/^T-/, '#'), date: r.date, alarm: r.alarm_code, notes: String(r.notes ?? r.symptom).slice(0, 140) })),
      ...(repeats.length ? { hint: 'Repeat failure: offer an RCA work order (prepare_work_order type "rca").' } : {}),
    };
  },
});

export const checkStock = defineTool({
  name: 'check_stock',
  kind: 'read',
  description: 'Check stores stock for a spare part by part number or description (e.g. "6205 bearing", "spindle belt"), optionally limited to parts for a machine. Returns on hand, reserved, available, bin.',
  args: z.object({ part_no: z.string().optional(), description: z.string().optional(), machine_id: z.string().optional() }),
  handler: async ({ part_no, description, machine_id }) => {
    if (!part_no && !description && !machine_id) throw new ToolError('Give part_no, description or machine_id.');
    const model = machine_id ? (await requireMachine(machine_id)).model : null;
    const term = (part_no ?? description ?? '').trim();
    const words = term.split(/\s+/).filter((w) => w.length > 1);
    const r = await pool.query(
      `SELECT p.part_no, p.description, p.uom, p.location_bin, p.reorder_level, s.on_hand, s.reserved, (s.on_hand - s.reserved) AS available
       FROM inv.parts p JOIN inv.stock s USING (part_no)
       WHERE ($1::text IS NULL OR $1 = ANY(p.machine_models) OR cardinality(p.machine_models) = 0)
         AND ($2::text = '' OR p.part_no ILIKE '%' || $2 || '%'
              OR (SELECT bool_and(p.description ILIKE '%' || w || '%' OR p.part_no ILIKE '%' || w || '%') FROM unnest($3::text[]) w))
       ORDER BY (p.part_no ILIKE $2 || '%') DESC, p.part_no LIMIT 6`,
      [model, term, words],
    );
    return r.rows.length
      ? { parts: r.rows }
      : { parts: [], hint: 'Not found. Ask for the part number or check the parts list with search_knowledge.' };
  },
});

export const getSetupSheet = defineTool({
  name: 'get_setup_sheet',
  kind: 'read',
  description: 'Get setup parameters and tooling for running a part on a machine (changeover). Read parameters 3 at a time.',
  args: z.object({ part_no: z.string(), machine_id: machineId }),
  handler: async ({ part_no, machine_id }) => {
    const m = await requireMachine(machine_id);
    const r = (await pool.query('SELECT * FROM ops.setup_sheets WHERE upper(part_no) = upper($1) AND machine_model = $2', [part_no, m.model])).rows[0];
    if (!r) throw new ToolError(`No setup sheet for part ${part_no} on ${m.model}.`);
    const current = (await pool.query('SELECT to_part FROM ops.changeovers WHERE machine_id = $1 ORDER BY started_at DESC LIMIT 1', [machine_id])).rows[0];
    return { part_no: r.part_no, machine_model: r.machine_model, tooling: r.tooling, parameters: r.parameters, citation: r.sop_ref, current_part: current?.to_part ?? null };
  },
});

export const getPmChecklist = defineTool({
  name: 'get_pm_checklist',
  kind: 'read',
  description: 'Get the due preventive-maintenance checklist for a machine with expected ranges, and which steps are already recorded today. Read one step at a time.',
  args: z.object({ machine_id: machineId }),
  handler: async ({ machine_id }) => {
    await requireMachine(machine_id);
    const plan = (await pool.query('SELECT * FROM cmms.pm_plans WHERE machine_id = $1 ORDER BY due_date LIMIT 1', [machine_id])).rows[0];
    if (!plan) throw new ToolError(`No PM plan for ${machine_id}.`);
    const steps = (await pool.query('SELECT step_no, text, expected_min, expected_max, unit FROM cmms.pm_steps WHERE pm_plan_id = $1 ORDER BY step_no', [plan.id])).rows;
    const done = (await pool.query(`SELECT DISTINCT step_no FROM cmms.pm_records WHERE pm_plan_id = $1 AND at::date = current_date`, [plan.id])).rows.map((r) => r.step_no);
    return { pm_plan_id: plan.id, frequency: plan.frequency, due_date: plan.due_date, steps, done_today: done };
  },
});

export const recordPmStep = defineTool({
  name: 'record_pm_step',
  kind: 'write',
  description: 'Record the result of one PM step (ok / not_ok / skipped, with a reading if measured). No confirmation needed. Repeat out-of-range readings back to the user and offer a follow-up work order.',
  args: z.object({ pm_plan_id: z.string(), step_no: z.number().int(), status: z.enum(['ok', 'not_ok', 'skipped']), reading: z.number().optional() }),
  handler: async ({ pm_plan_id, step_no, status, reading }, ctx) => {
    const step = (await pool.query('SELECT * FROM cmms.pm_steps WHERE pm_plan_id = $1 AND step_no = $2', [pm_plan_id, step_no])).rows[0];
    if (!step) throw new ToolError(`No step ${step_no} in ${pm_plan_id}.`);
    let inRange: boolean | null = null;
    if (reading !== undefined && (step.expected_min !== null || step.expected_max !== null))
      inRange = (step.expected_min === null || reading >= step.expected_min) && (step.expected_max === null || reading <= step.expected_max);
    const finalStatus = inRange === false && status === 'ok' ? 'not_ok' : status;
    await pool.query('INSERT INTO cmms.pm_records (pm_plan_id, step_no, status, reading, by) VALUES ($1,$2,$3,$4,$5)', [pm_plan_id, step_no, finalStatus, reading ?? null, ctx.userId]);
    const total = (await pool.query('SELECT count(*)::int AS n FROM cmms.pm_steps WHERE pm_plan_id = $1', [pm_plan_id])).rows[0].n;
    const done = (await pool.query('SELECT count(DISTINCT step_no)::int AS n FROM cmms.pm_records WHERE pm_plan_id = $1 AND at::date = current_date', [pm_plan_id])).rows[0].n;
    return {
      recorded: true, step_no, status: finalStatus, reading: reading ?? null, in_range: inRange,
      expected: step.expected_min !== null || step.expected_max !== null ? `${step.expected_min ?? '-'} to ${step.expected_max ?? '-'} ${step.unit ?? ''}`.trim() : null,
      progress: `${done}/${total}`,
      ...(inRange === false ? { hint: 'Out of range: repeat the value and offer a follow-up work order.' } : {}),
    };
  },
});

export const getLotoProcedure = defineTool({
  name: 'get_loto_procedure',
  kind: 'read',
  description: 'Get the lockout/tagout steps for a machine. Use BEFORE any step that opens a panel or cover, touches hydraulics, electrics, the spindle or removes a guard. Confirm each step individually with the user.',
  args: z.object({ machine_id: machineId }),
  handler: async ({ machine_id }) => {
    const m = await requireMachine(machine_id);
    const steps = (await pool.query('SELECT step_no, text, energy_source FROM ehs.loto_procedures WHERE machine_model = $1 ORDER BY step_no', [m.model])).rows;
    return { machine: `${m.id} ${m.model}`, citation: `SOP-LOTO-${m.model}`, steps, rule: 'Confirm each step one by one. "All done" for all steps is not accepted.' };
  },
});

export const getQualitySpec = defineTool({
  name: 'get_quality_spec',
  kind: 'read',
  description: 'Get the control-plan specification for a part characteristic, and check a measured value against tolerance if given.',
  args: z.object({ part_no: z.string(), characteristic: z.string().optional(), measured_value: z.number().optional() }),
  handler: async ({ part_no, characteristic, measured_value }) => {
    const rows = (
      await pool.query(
        `SELECT * FROM qms.specs WHERE upper(part_no) = upper($1) AND ($2::text IS NULL OR characteristic ILIKE '%' || $2 || '%')`,
        [part_no, characteristic ?? null],
      )
    ).rows;
    if (!rows.length) throw new ToolError(`No spec for ${part_no}${characteristic ? ' ' + characteristic : ''}.`);
    return {
      specs: rows.map((s) => {
        const lo = s.nominal + s.lower_tol, hi = s.nominal + s.upper_tol;
        return {
          characteristic: s.characteristic, nominal: s.nominal, min: +lo.toFixed(4), max: +hi.toFixed(4), unit: s.unit, citation: s.control_plan_ref,
          ...(measured_value !== undefined && rows.length === 1 ? { measured: measured_value, in_tolerance: measured_value >= lo && measured_value <= hi } : {}),
        };
      }),
    };
  },
});

export const getComplaintHistory = defineTool({
  name: 'get_complaint_history',
  kind: 'read',
  description: 'Past customer complaints and NCRs for a part, with root causes.',
  args: z.object({ part_no: z.string() }),
  handler: async ({ part_no }) => {
    const c = (await pool.query('SELECT id, customer, summary, root_cause, closed_at FROM qms.complaints WHERE upper(part_no) = upper($1)', [part_no])).rows;
    const n = (await pool.query('SELECT id, batch_no, defect, qty, status, batch_hold, at::date AS date FROM qms.ncrs WHERE upper(part_no) = upper($1) ORDER BY at DESC LIMIT 5', [part_no])).rows;
    return { complaints: c, ncrs: n };
  },
});

export const getShiftSummary = defineTool({
  name: 'get_shift_summary',
  kind: 'read',
  description: 'Shift handover summary for a line: open work orders, waiting-for-parts, batch holds, today\'s new work orders and pending knowledge entries.',
  args: z.object({ line: z.string().describe('"Line 1", "Line 2" or "Utilities"'), shift: z.string().optional() }),
  handler: async ({ line }) => {
    const lineNorm = line.match(/\d/) ? `Line ${line.match(/\d/)![0]}` : line;
    const open = (
      await pool.query(
        `SELECT w.id, w.machine_id, w.type, w.priority, w.status, left(w.symptom, 120) AS symptom, u.name AS assigned_to
         FROM cmms.work_orders w JOIN ops.machines m ON m.id = w.machine_id LEFT JOIN ops.users u ON u.id = w.assigned_to
         WHERE m.line = $1 AND w.status <> 'closed' ORDER BY w.priority = 'critical' DESC, w.priority = 'high' DESC, w.opened_at`,
        [lineNorm],
      )
    ).rows;
    const holds = (await pool.query(`SELECT id, part_no, batch_no, defect FROM qms.ncrs WHERE batch_hold AND status = 'open'`)).rows;
    const kb = (await pool.query(`SELECT count(*)::int AS n FROM kb.knowledge_entries WHERE status = 'pending'`)).rows[0].n;
    return { line: lineNorm, open_work_orders: open.slice(0, 8), batch_holds: holds, knowledge_entries_pending_review: kb };
  },
});

export const getWorkOrderStatus = defineTool({
  name: 'get_work_order_status',
  kind: 'read',
  description: 'Status of a work order by id (WO-1043 or ticket #4521), or the open work orders on a machine.',
  args: z.object({ work_order_id: z.string().optional(), machine_id: z.string().optional() }),
  handler: async ({ work_order_id, machine_id }) => {
    if (work_order_id) {
      const id = work_order_id.startsWith('#') ? `T-${work_order_id.slice(1)}` : work_order_id.toUpperCase();
      const w = (await pool.query('SELECT * FROM cmms.work_orders WHERE id = $1', [id])).rows[0];
      if (!w) throw new ToolError(`No work order ${work_order_id}.`);
      const ev = (await pool.query('SELECT type, text, by, at FROM cmms.work_order_events WHERE work_order_id = $1 ORDER BY at DESC LIMIT 5', [id])).rows;
      return { work_order: w, events: ev };
    }
    if (!machine_id) throw new ToolError('Give work_order_id or machine_id.');
    const rows = (await pool.query(`SELECT id, type, priority, status, symptom, assigned_to FROM cmms.work_orders WHERE machine_id = $1 AND status <> 'closed' ORDER BY opened_at DESC LIMIT 5`, [machine_id])).rows;
    return { open_work_orders: rows };
  },
});

export const findExpert = defineTool({
  name: 'find_expert',
  kind: 'read',
  description: 'Find the right person for a skill (e.g. "spindle", "hydraulics", "electrical", "plc"), preferring people on the current shift. Use before escalation.',
  args: z.object({ skill: z.string(), line: z.string().optional() }),
  handler: async ({ skill }) => {
    const rows = (
      await pool.query(
        `SELECT id, name, role, skills, languages, shift, phone FROM ops.users
         WHERE EXISTS (SELECT 1 FROM unnest(skills) s WHERE s ILIKE '%' || $1 || '%')
         ORDER BY (shift = $2) DESC, ('senior' = ANY(skills)) DESC`,
        [skill, currentShift()],
      )
    ).rows;
    const vendors: Record<string, string> = { spindle: 'OEM spindle repair centre, Bengaluru', chiller: 'Coolex Services', hydraulic: 'HydroServ Pune', compressor: 'Compressor OEM service' };
    const vendor = Object.entries(vendors).find(([k]) => skill.toLowerCase().includes(k))?.[1] ?? null;
    return { current_shift: currentShift(), experts: rows.map((r) => ({ ...r, on_shift: r.shift === currentShift() })), vendor };
  },
});

export const readTools = [
  identifyMachine, searchKnowledge, lookupAlarmTool, getMachineHistory, checkStock, getSetupSheet, getPmChecklist,
  recordPmStep, getLotoProcedure, getQualitySpec, getComplaintHistory, getShiftSummary, getWorkOrderStatus, findExpert,
];
