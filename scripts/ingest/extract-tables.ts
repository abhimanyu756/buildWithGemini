// Gemini Flash extraction of alarm tables from manual page text, with an on-disk cache.
// Used with `npm run ingest -- --llm-tables` (real OEM PDFs have messy tables the markdown parser can't read).
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { Type } from '@google/genai';
import { genai } from '../../apps/api/src/lib/gemini.js';
import { sha } from '../../apps/api/src/retrieval/embed.js';
import type { AlarmRow } from './sources.js';

const CACHE = new URL('../../data/.cache/tables/', import.meta.url);

export async function extractAlarmTablesWithFlash(pages: Array<{ model: string; page: number; text: string }>): Promise<AlarmRow[]> {
  mkdirSync(CACHE, { recursive: true });
  const out: AlarmRow[] = [];
  for (const p of pages.filter((p) => /alarm/i.test(p.text) && /\|/.test(p.text))) {
    const file = new URL(`${sha(p.model + p.text).slice(0, 16)}.json`, CACHE);
    let rows: Omit<AlarmRow, 'machine_model'>[];
    if (existsSync(file)) rows = JSON.parse(readFileSync(file, 'utf8'));
    else {
      const r = await genai().models.generateContent({
        model: process.env.GEMINI_FLASH_MODEL ?? 'gemini-3.8-flash',
        contents: `Extract every alarm code row from this machine manual page. Keep codes exactly as printed (e.g. E-217). manual_ref is the section reference (e.g. §7.3).\n\n${p.text}`,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: { code: { type: Type.STRING }, message: { type: Type.STRING }, cause: { type: Type.STRING }, remedy: { type: Type.STRING }, manual_ref: { type: Type.STRING } },
              required: ['code', 'message', 'cause', 'remedy', 'manual_ref'],
            },
          },
        },
      });
      rows = JSON.parse(r.text ?? '[]');
      writeFileSync(file, JSON.stringify(rows, null, 1));
    }
    out.push(...rows.map((r) => ({ ...r, machine_model: p.model })));
  }
  return out;
}
