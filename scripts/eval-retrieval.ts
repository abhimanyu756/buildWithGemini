// Retrieval eval (no Live API; embeddings only, ~free): expected source in top 5 for each case.
//   npm run eval:retrieval
import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { pool } from '../apps/api/src/db/client.js';
import { search } from '../apps/api/src/retrieval/hybrid.js';

const cases = JSON.parse(readFileSync(new URL('../eval/retrieval-cases.json', import.meta.url), 'utf8')) as Array<{ id: string; lang: string; en: string; orig: string; machine: string | null; expect: string[] }>;
let hits = 0;
const byLang = new Map<string, [number, number]>();
for (const c of cases) {
  const r = await search({ queryEn: c.en, queryOriginal: c.orig, machineId: c.machine ?? undefined, k: 5 });
  const cits = r.results.map((x) => x.citation);
  const hit = cits.some((cit) => c.expect.some((e) => cit.startsWith(e)));
  if (hit) hits++;
  const l = byLang.get(c.lang) ?? [0, 0];
  byLang.set(c.lang, [l[0] + (hit ? 1 : 0), l[1] + 1]);
  console.log(`${hit ? '✓' : '✗'} ${c.id} [${c.lang}] ${c.orig.slice(0, 50)}\n     top: ${cits.join(' | ')}${hit ? '' : `\n     want: ${c.expect.join(' | ')}`}`);
}
console.log(`\nmode: ${(await search({ queryEn: 'x' })).mode}`);
console.log(`top-5 hit rate: ${hits}/${cases.length} (${Math.round((100 * hits) / cases.length)}%) — target ≥ 17/20`);
console.log('per language:', [...byLang.entries()].map(([l, [h, n]]) => `${l} ${h}/${n}`).join(', '));
await pool.end();
