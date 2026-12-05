import { readFileSync, readdirSync } from 'node:fs';
import { pool } from '../db/client.js';

const PROMPTS = new URL('../../../../prompts/', import.meta.url);
const base = readFileSync(new URL('system.md', PROMPTS), 'utf8').trim();
const flows = readdirSync(new URL('flows/', PROMPTS))
  .filter((f) => f.endsWith('.md'))
  .sort()
  .map((f) => readFileSync(new URL(`flows/${f}`, PROMPTS), 'utf8').trim());

const LANG_NAMES: Record<string, string> = { hi: 'Hindi', ta: 'Tamil', kn: 'Kannada', mr: 'Marathi', en: 'English' };

export async function buildSystemPrompt(o: { userId: string; machineId?: string; lang?: string }) {
  const u = (await pool.query('SELECT id, name, role, languages FROM ops.users WHERE id = $1', [o.userId])).rows[0];
  const lines = [
    `Today: ${new Date().toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}`,
    `User: ${u.name} (id ${u.id}), role ${u.role}, speaks ${u.languages.map((l: string) => LANG_NAMES[l] ?? l).join(', ')}`,
  ];
  if (o.lang && o.lang !== 'auto') lines.push(`Preferred reply language: ${LANG_NAMES[o.lang] ?? o.lang} (still follow the user if they switch).`);
  if (o.machineId) {
    const m = (await pool.query('SELECT * FROM ops.machines WHERE id = $1', [o.machineId])).rows[0];
    if (m) {
      lines.push(`Machine at this station: ${m.id} "${m.name}", model ${m.model}, ${m.line}, criticality ${m.criticality}. Use machine_id "${m.id}" unless the user names another machine.`);
      const wos = (await pool.query(`SELECT id, type, priority, status, left(symptom, 80) AS s FROM cmms.work_orders WHERE machine_id = $1 AND status <> 'closed' ORDER BY opened_at DESC LIMIT 3`, [m.id])).rows;
      lines.push(wos.length ? `Open work orders on ${m.id}: ` + wos.map((w) => `${w.id} ${w.type}/${w.priority}/${w.status}: ${w.s}`).join('; ') : `No open work orders on ${m.id}.`);
    }
  }
  return `${base}\n\n${flows.join('\n\n')}\n\nCONTEXT\n${lines.map((l) => `- ${l}`).join('\n')}`;
}
