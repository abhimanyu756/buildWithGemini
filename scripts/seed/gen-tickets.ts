// Generates data/tickets/tickets.json deterministically: planted demo-story tickets + messy filler.
// Run: npx tsx scripts/seed/gen-tickets.ts
import { writeFileSync } from 'node:fs';

type Ticket = {
  id: number; machine_id: string; date: string; alarm_code: string | null; symptom: string;
  notes: string; language: 'en' | 'hi' | 'hinglish' | 'ta' | 'kn' | 'mr'; downtime_min: number;
  parts_used: string[]; by: string; status: 'closed' | 'open';
};

// Planted story (do not change ids: the demo script and tests rely on them).
const planted: Ticket[] = [
  { id: 4388, machine_id: 'M4', date: '2026-09-08', alarm_code: 'E-217', symptom: 'spindle temp high', notes: 'E-217 spdl temp high. chiller filter choked, cleaned. temp normal after 20 min', language: 'en', downtime_min: 55, parts_used: [], by: 'U01', status: 'closed' },
  { id: 4467, machine_id: 'M4', date: '2026-09-18', alarm_code: 'E-217', symptom: 'spindle garam, E-217', notes: 'E-217 again. chiller ok. spindle belt slip ho raha tha, deflection 9mm. belt tension adjust kiya 5mm, motor plate 80Nm. O9001 run, temp 38 ok', language: 'hinglish', downtime_min: 95, parts_used: [], by: 'U02', status: 'closed' },
  { id: 4521, machine_id: 'M4', date: '2026-10-14', alarm_code: 'E-217', symptom: 'स्पिंडल गरम, E-217 अलार्म', notes: 'E-217 अलार्म, स्पिंडल गरम। कूलेंट और चिलर ठीक। बेल्ट ढीला था (8 mm), टेंशन सही किया 5 mm, मोटर फैन साफ किया। 2 घंटे मशीन बंद रही।', language: 'hi', downtime_min: 120, parts_used: [], by: 'U01', status: 'closed' },
  { id: 4410, machine_id: 'M1', date: '2026-09-02', alarm_code: 'E-217', symptom: 'E-217 but spindle cold', notes: 'E-217 with spindle cold to touch. PT100 connector loose, re-crimped. ok', language: 'en', downtime_min: 40, parts_used: [], by: 'U05', status: 'closed' },
  { id: 4498, machine_id: 'M4', date: '2026-10-03', alarm_code: null, symptom: 'rear brg noise', notes: 'brg chng 6205-2RS motor pulley side, noise from rear. belt tension checked 5mm', language: 'en', downtime_min: 150, parts_used: ['6205-2RS'], by: 'U02', status: 'closed' },
  { id: 4502, machine_id: 'M5', date: '2026-10-01', alarm_code: 'H-03', symptom: 'short shot, zone 3 low', notes: 'zone 3 heater band open, HB-220-60 replaced. NCR by Priya for C-07', language: 'kn', downtime_min: 70, parts_used: ['HB-220-60'], by: 'U05', status: 'closed' },
  { id: 4540, machine_id: 'M6', date: '2026-11-20', alarm_code: 'C-11', symptom: 'discharge temp trip', notes: 'cooler fins cleaned, oil top up. AOS-37 dP high, stock zero, PR needed', language: 'hinglish', downtime_min: 45, parts_used: ['CO-SC46'], by: 'U05', status: 'closed' },
];

const pool: Array<Omit<Ticket, 'id' | 'date' | 'by' | 'status'>> = [
  { machine_id: 'M4', alarm_code: 'E-305', symptom: 'coolant pump trip', notes: 'chips in pump inlet, chip screen saaf kiya', language: 'hinglish', downtime_min: 30, parts_used: [] },
  { machine_id: 'M4', alarm_code: 'E-310', symptom: 'TSC pressure low', notes: 'CF-10 filter chng. pressure 20 bar ok', language: 'en', downtime_min: 25, parts_used: ['CF-10'] },
  { machine_id: 'M4', alarm_code: 'E-240', symptom: 'ATC arm stuck', notes: 'ATC arm home nahi aa raha, sensor gap 1mm set kiya', language: 'hinglish', downtime_min: 40, parts_used: [] },
  { machine_id: 'M4', alarm_code: 'E-401', symptom: 'air low', notes: 'plant air 5.1 bar. compressor side issue, informed utilities', language: 'en', downtime_min: 20, parts_used: [] },
  { machine_id: 'M1', alarm_code: 'E-231', symptom: 'tool unclamp fail', notes: 'air ok 6 bar. drawbar springs weak, DBS-HMC chng by Senthil', language: 'en', downtime_min: 180, parts_used: ['DBS-HMC'] },
  { machine_id: 'M1', alarm_code: 'E-150', symptom: 'lube low', notes: 'lube tank khali, bhara. leak nahi mila', language: 'hinglish', downtime_min: 10, parts_used: ['LUB-ISO32'] },
  { machine_id: 'M1', alarm_code: 'E-501', symptom: 'battery low', notes: 'encoder battery replaced power ON', language: 'en', downtime_min: 15, parts_used: [] },
  { machine_id: 'M1', alarm_code: 'E-103', symptom: 'Z overload', notes: 'Z way cover ke neeche chips, saaf kiya, wiper WC-30 chng', language: 'hinglish', downtime_min: 60, parts_used: ['WC-30'] },
  { machine_id: 'M2', alarm_code: 'A-20', symptom: 'turret index timeout', notes: 'coupling me chips. clean kiya', language: 'hinglish', downtime_min: 35, parts_used: [] },
  { machine_id: 'M2', alarm_code: 'A-22', symptom: 'turret lock', notes: 'டரட் லாக் சென்சார் gap 0.8 set பண்ணினேன்', language: 'ta', downtime_min: 30, parts_used: [] },
  { machine_id: 'M2', alarm_code: 'A-01', symptom: 'chuck not clamp', notes: 'chuck pressure 14 bar tha, 18 set kiya', language: 'hinglish', downtime_min: 20, parts_used: [] },
  { machine_id: 'M2', alarm_code: 'A-17', symptom: 'spindle motor hot', notes: 'fan filter jam, cleaned. belt ok 3.5mm', language: 'en', downtime_min: 30, parts_used: [] },
  { machine_id: 'M3', alarm_code: 'P-02', symptom: 'तेल गरम', notes: 'कूलर का वाल्व आधा बंद था, खोला', language: 'hi', downtime_min: 30, parts_used: [] },
  { machine_id: 'M3', alarm_code: 'P-10', symptom: 'pressure not reached', notes: 'ram drift observed. seal leak suspected, SK-150 required, stock nil', language: 'en', downtime_min: 90, parts_used: [] },
  { machine_id: 'M3', alarm_code: 'P-21', symptom: 'light curtain fault', notes: 'lens dirty, cleaned and aligned', language: 'en', downtime_min: 15, parts_used: [] },
  { machine_id: 'M3', alarm_code: 'P-40', symptom: 'filter clogged', notes: 'HF-10-150 badla', language: 'hinglish', downtime_min: 25, parts_used: ['HF-10-150'] },
  { machine_id: 'M3', alarm_code: null, symptom: 'oil leak gland', notes: 'cylinder gland se halka leak, monitor karna hai', language: 'hinglish', downtime_min: 0, parts_used: [] },
  { machine_id: 'M5', alarm_code: 'H-20', symptom: 'oil overtemp', notes: 'cooling water valve band tha', language: 'hinglish', downtime_min: 20, parts_used: [] },
  { machine_id: 'M5', alarm_code: 'H-31', symptom: 'mould protection', notes: 'part atka tha cavity 3, brass rod se nikala', language: 'hinglish', downtime_min: 25, parts_used: [] },
  { machine_id: 'M5', alarm_code: 'H-05', symptom: 'TC open', notes: 'thermocouple zone 2 replaced TC-J-220', language: 'en', downtime_min: 35, parts_used: ['TC-J-220'] },
  { machine_id: 'M5', alarm_code: 'H-45', symptom: 'inj pressure low', notes: 'check ring wear suspected, process adjusted temporarily', language: 'en', downtime_min: 45, parts_used: [] },
  { machine_id: 'M6', alarm_code: 'C-20', symptom: 'separator dP high', notes: 'separator dP 0.9 bar. change due', language: 'en', downtime_min: 0, parts_used: [] },
  { machine_id: 'M6', alarm_code: null, symptom: 'belt noise', notes: 'V-belt A42 chng, alignment ok', language: 'en', downtime_min: 40, parts_used: ['VB-A42'] },
  { machine_id: 'M6', alarm_code: 'C-31', symptom: 'motor overload', notes: 'ಮೋಟರ್ overload trip, voltage kammi ittu. reset maadide', language: 'kn', downtime_min: 20, parts_used: [] },
  { machine_id: 'M4', alarm_code: null, symptom: 'surface finish poor', notes: 'chatter on A-45 bore. insert chng, ok', language: 'en', downtime_min: 20, parts_used: [] },
  { machine_id: 'M4', alarm_code: 'E-601', symptom: 'fixture clamp low', notes: 'fixture hose chafed, replaced', language: 'en', downtime_min: 50, parts_used: ['CH-HYD-1/2'] },
  { machine_id: 'M1', alarm_code: 'E-201', symptom: 'spindle overload', notes: 'blunt face mill, inserts badle', language: 'hinglish', downtime_min: 15, parts_used: [] },
  { machine_id: 'M2', alarm_code: 'A-41', symptom: 'coolant low', notes: 'coolant top up, conc 6%', language: 'en', downtime_min: 10, parts_used: [] },
  { machine_id: 'M1', alarm_code: null, symptom: 'आवाज़ आ रही है', notes: 'X axis से आवाज़, ग्रीस किया', language: 'hi', downtime_min: 20, parts_used: ['GR-EP2'] },
  { machine_id: 'M2', alarm_code: 'A-33', symptom: 'bar feeder', notes: 'bar khatam, bar feeder reset', language: 'mr', downtime_min: 10, parts_used: [] },
];

// Seeded PRNG so the file is reproducible.
let s = 42;
const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
const techs = ['U01', 'U02', 'U05'];
const start = Date.parse('2026-06-05');
const end = Date.parse('2026-12-03');
const usedIds = new Set(planted.map((t) => t.id));

const filler: Ticket[] = [];
let nextId = 4300;
while (filler.length + planted.length < 80) {
  const p = pool[Math.floor(rnd() * pool.length)];
  // Keep E-217 on M4 at exactly three planted occurrences.
  while (usedIds.has(nextId)) nextId++;
  const date = new Date(start + rnd() * (end - start)).toISOString().slice(0, 10);
  filler.push({ ...p, id: nextId, date, by: techs[Math.floor(rnd() * techs.length)], status: 'closed' });
  usedIds.add(nextId);
  nextId += 1 + Math.floor(rnd() * 3);
}

const all = [...planted, ...filler].sort((a, b) => a.date.localeCompare(b.date));
writeFileSync(new URL('../../data/tickets/tickets.json', import.meta.url), JSON.stringify(all, null, 1));
console.log(`wrote ${all.length} tickets`);
