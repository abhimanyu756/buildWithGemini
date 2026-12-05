// Drives the tool layer with the demo script's function calls. No Live API, no cost.
//   npm run harness            run the canned demo flow
//   npm run harness -- search "<english query>" "<original query>" [machineId]
import 'dotenv/config';
import { pool } from '../apps/api/src/db/client.js';
import { runTool } from '../apps/api/src/tools/run.js';
import type { ToolCtx } from '../apps/api/src/tools/registry.js';

const sessionId = (await pool.query(`INSERT INTO ops.sessions (user_id, machine_id) VALUES ('U01','M4') RETURNING id`)).rows[0].id;
const ctx: ToolCtx = { sessionId, userId: 'U01', role: 'technician', emit: () => {} };
const call = async (name: string, args: unknown) => {
  const r = await runTool(name, args, ctx);
  console.log(`\n▶ ${name} ${JSON.stringify(args)}  [${r.ok ? 'ok' : 'FAIL'} ${r.latencyMs} ms]`);
  console.log(JSON.stringify(r.result, null, 1).slice(0, 1600));
  return r.result as any;
};

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === 'search') {
  await call('search_knowledge', { query_en: rest[0], query_original: rest[1] ?? rest[0], machine_id: rest[2] });
} else {
  await call('identify_machine', { name_or_code: 'machine 4' });
  await call('lookup_alarm', { machine_id: 'M4', code: 'e 217' });
  await call('search_knowledge', { query_en: 'E-217 spindle overtemperature cause fix', query_original: 'Machine 4 pe E-217 alarm aa raha hai, spindle garam ho raha hai', machine_id: 'M4' });
  await call('get_loto_procedure', { machine_id: 'M4' });
  await call('prepare_loto_permit', { machine_id: 'M4', steps_confirmed: [1, 2, 3] });
  const permit = await call('prepare_loto_permit', { machine_id: 'M4', steps_confirmed: [1, 2, 3, 4, 5, 6] });
  await call('confirm_action', { pending_action_id: permit.pending_action_id });
  await call('check_stock', { description: '6205 bearing' });
  const res = await call('prepare_part_reservation', { part_no: '6205-2RS', qty: 1 });
  await call('confirm_action', { pending_action_id: res.pending_action_id });
  await call('confirm_action', { pending_action_id: res.pending_action_id }); // double commit must fail
  const wo = await call('prepare_work_order', { machine_id: 'M4', type: 'breakdown', priority: 'high', symptom: 'E-217 spindle overtemperature', alarm_code: 'E-217' });
  await call('confirm_action', { pending_action_id: wo.pending_action_id });
  await call('get_machine_history', { machine_id: 'M4' });
  const ke = await call('prepare_knowledge_entry', { machine_id: 'M4', symptom: 'E-217 spindle overtemperature', root_cause: 'Spindle belt tension low (belt slip)', fix_steps: 'LOTO, adjust belt to 5 mm deflection at 30 N, torque motor plate 80 Nm', transcript: 'Asli problem belt tension tha, adjust kiya', language: 'hinglish' });
  await call('confirm_action', { pending_action_id: ke.pending_action_id });
  await call('search_knowledge', { query_en: 'E-217 belt tension fix', query_original: 'E-217 belt', machine_id: 'M4', source_types: ['fix'] });
  await call('check_stock', { part_no: 'AOS-37' });
  await call('prepare_part_reservation', { part_no: 'AOS-37', qty: 1 });
  await call('find_expert', { skill: 'spindle' });
  await call('get_quality_spec', { part_no: 'A-45', characteristic: 'bore', measured_value: 32.031 });
  await call('get_shift_summary', { line: 'line 2' });
}
await pool.end();
