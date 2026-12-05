// Turns the raw files in data/ into documents + chunks (no API calls here).
import { readFileSync, readdirSync } from 'node:fs';

const DATA = new URL('../../data/', import.meta.url);
const read = (p: string) => readFileSync(new URL(p, DATA), 'utf8');
const ls = (p: string) => readdirSync(new URL(p, DATA)).sort();

export interface Doc { id: string; type: string; machine_model: string | null; title: string; language: string; uri: string }
export interface Chunk {
  document_id: string; machine_model: string | null; machine_id: string | null; section: string | null; page: number | null;
  citation: string; text: string; language: string; doc_date: string | null;
}
export interface AlarmRow { machine_model: string; code: string; message: string; cause: string; remedy: string; manual_ref: string }

function frontMatter(src: string): { meta: Record<string, string>; body: string } {
  const m = src.match(/^---\n([\s\S]*?)\n---\n/);
  if (!m) return { meta: {}, body: src };
  const meta = Object.fromEntries(m[1].split('\n').map((l) => [l.slice(0, l.indexOf(':')).trim(), l.slice(l.indexOf(':') + 1).trim()]));
  return { meta, body: src.slice(m[0].length) };
}

const machines: Array<{ id: string; model: string }> = JSON.parse(read('seed/machines.json'));
const modelOf = (id: string) => machines.find((m) => m.id === id)?.model ?? null;

/** Parses markdown alarm tables (| Code | Message | Probable cause | Remedy | Ref |). */
export function parseAlarmTables(model: string, body: string): AlarmRow[] {
  const rows: AlarmRow[] = [];
  for (const line of body.split('\n')) {
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length === 5 && /^[A-Z]+-\d+$/.test(cells[0]))
      rows.push({ machine_model: model, code: cells[0], message: cells[1], cause: cells[2], remedy: cells[3], manual_ref: cells[4] });
  }
  return rows;
}

export function manuals(): { docs: Doc[]; chunks: Chunk[]; alarms: AlarmRow[]; pages: Array<{ model: string; page: number; text: string }> } {
  const docs: Doc[] = [], chunks: Chunk[] = [], alarms: AlarmRow[] = [], pages: Array<{ model: string; page: number; text: string }> = [];
  for (const f of ls('manuals').filter((f) => f.endsWith('.md'))) {
    const { meta, body } = frontMatter(read(`manuals/${f}`));
    const model = meta.model;
    docs.push({ id: meta.id, type: 'manual', machine_model: model, title: meta.title, language: meta.language ?? 'en', uri: `data/manuals/${f}` });
    alarms.push(...parseAlarmTables(model, body));
    const pageParts = body.split(/<!-- Page (\d+) -->/).slice(1);
    let lastSection = '';
    for (let i = 0; i < pageParts.length; i += 2) {
      const page = Number(pageParts[i]);
      const text = pageParts[i + 1].trim();
      pages.push({ model, page, text });
      // Split each page at headings; small sections are kept whole.
      const parts = text.split(/\n(?=#{1,3} )/);
      for (const part of parts) {
        const h = part.match(/^#{1,3} (.+)/);
        if (h) lastSection = h[1].trim();
        const content = part.replace(/^#{1,3} .+\n?/, '').trim();
        if (content.length < 40) continue;
        const secNo = lastSection.match(/^(\d+(?:\.\d+)*)/)?.[1];
        const citation = `Manual ${model} ${secNo ? '§' + secNo + ' ' : ''}p.${page}`;
        chunks.push({
          document_id: meta.id, machine_model: model, machine_id: null, section: lastSection, page, citation,
          text: `[${model}] ${lastSection} (p.${page})\n${content}`, language: 'en', doc_date: null,
        });
      }
    }
  }
  return { docs, chunks, alarms, pages };
}

export function tickets(): { docs: Doc[]; chunks: Chunk[] } {
  const ts = JSON.parse(read('tickets/tickets.json'));
  const docs: Doc[] = [{ id: 'CMMS-TICKETS', type: 'ticket', machine_model: null, title: 'CMMS breakdown tickets (legacy)', language: 'mixed', uri: 'data/tickets/tickets.json' }];
  const chunks: Chunk[] = ts.map((t: any) => ({
    document_id: 'CMMS-TICKETS', machine_model: modelOf(t.machine_id), machine_id: t.machine_id, section: t.alarm_code, page: null,
    citation: `Ticket #${t.id}`,
    text: `Ticket #${t.id} | ${t.machine_id} ${modelOf(t.machine_id)} | ${t.date} | ${t.alarm_code ?? 'no alarm'} | ${t.symptom} | ${t.notes} | downtime ${t.downtime_min} min`,
    language: t.language, doc_date: t.date,
  }));
  return { docs, chunks };
}

export function chats(): { docs: Doc[]; chunks: Chunk[] } {
  const docs: Doc[] = [], chunks: Chunk[] = [];
  for (const f of ls('chats').filter((f) => f.endsWith('.txt'))) {
    const src = read(`chats/${f}`);
    const header = src.split('\n')[0];
    const meta = Object.fromEntries(header.replace(/^#\s*/, '').split('|').map((kv) => kv.split(':').map((s) => s.trim())));
    const lines = src.split('\n').slice(1).filter(Boolean);
    const id = `CHAT-${f.replace(/\.txt$/, '')}`;
    docs.push({ id, type: 'chat', machine_model: modelOf(meta.machine_id), title: meta.title, language: meta.language, uri: `data/chats/${f}` });
    // ~15 messages per chunk.
    for (let i = 0; i < lines.length; i += 15) {
      const group = lines.slice(i, i + 15);
      const d = group[0].match(/^\[(\d+)\/(\d+)\/(\d+)/);
      const date = d ? `20${d[3]}-${d[2]}-${d[1]}` : null;
      chunks.push({
        document_id: id, machine_model: modelOf(meta.machine_id), machine_id: meta.machine_id ?? null, section: meta.title, page: null,
        citation: `Chat "${meta.title}"${date ? ' ' + date : ''}`, text: group.join('\n'), language: meta.language, doc_date: date,
      });
    }
  }
  return { docs, chunks };
}

export function opls(): { docs: Doc[]; chunks: Chunk[] } {
  const docs: Doc[] = [], chunks: Chunk[] = [];
  for (const f of ls('opls').filter((f) => f.endsWith('.md'))) {
    const { meta, body } = frontMatter(read(`opls/${f}`));
    docs.push({ id: meta.id, type: 'opl', machine_model: meta.machine_model, title: meta.title, language: meta.language, uri: `data/opls/${f}` });
    chunks.push({ document_id: meta.id, machine_model: meta.machine_model, machine_id: null, section: meta.title, page: null,
      citation: `${meta.id} (one-point lesson)`, text: `${meta.title}\n${body.trim()}`, language: meta.language, doc_date: null });
  }
  return { docs, chunks };
}

export function sops(): { docs: Doc[]; chunks: Chunk[] } {
  const loto = JSON.parse(read('seed/loto.json')) as Record<string, Array<[number, string, string]>>;
  const pm = JSON.parse(read('seed/pm.json'));
  const setup = JSON.parse(read('seed/setup_sheets.json'));
  const docs: Doc[] = [], chunks: Chunk[] = [];
  for (const [model, steps] of Object.entries(loto)) {
    const id = `SOP-LOTO-${model}`;
    docs.push({ id, type: 'sop', machine_model: model, title: `LOTO procedure ${model}`, language: 'en', uri: 'data/seed/loto.json' });
    chunks.push({ document_id: id, machine_model: model, machine_id: null, section: 'LOTO', page: null, citation: id,
      text: `Lockout/tagout (LOTO) procedure for ${model}:\n` + steps.map(([n, t, e]) => `${n}. ${t} [${e}]`).join('\n'), language: 'en', doc_date: null });
  }
  for (const [model, steps] of Object.entries(pm.steps as Record<string, any[]>)) {
    const id = `SOP-PM-${model}`;
    docs.push({ id, type: 'sop', machine_model: model, title: `Weekly PM checklist ${model}`, language: 'en', uri: 'data/seed/pm.json' });
    chunks.push({ document_id: id, machine_model: model, machine_id: null, section: 'PM checklist', page: null, citation: id,
      text: `PM checklist ${model}:\n` + steps.map(([n, t, lo, hi, u]) => `${n}. ${t}${lo != null || hi != null ? ` (expected ${lo ?? '-'} to ${hi ?? '-'} ${u})` : ''}`).join('\n'),
      language: 'en', doc_date: null });
  }
  for (const s of setup) {
    const id = s.sop_ref.split(' ')[0];
    docs.push({ id, type: 'sop', machine_model: s.machine_model, title: `Setup sheet ${s.part_no} on ${s.machine_model}`, language: 'en', uri: 'data/seed/setup_sheets.json' });
    chunks.push({ document_id: id, machine_model: s.machine_model, machine_id: null, section: 'Setup sheet', page: null, citation: s.sop_ref,
      text: `Setup sheet part ${s.part_no} on ${s.machine_model}. Tooling: ${s.tooling}. Parameters: ${JSON.stringify(s.parameters)}`, language: 'en', doc_date: null });
  }
  return { docs, chunks };
}

export function quality(): { docs: Doc[]; chunks: Chunk[] } {
  const q = JSON.parse(read('seed/quality.json'));
  const docs: Doc[] = [], chunks: Chunk[] = [];
  const parts = [...new Set(q.specs.map((s: any[]) => s[0]))] as string[];
  for (const p of parts) {
    const id = `SPEC-${p}`;
    docs.push({ id, type: 'spec', machine_model: null, title: `Control plan specs ${p}`, language: 'en', uri: 'data/seed/quality.json' });
    const rows = q.specs.filter((s: any[]) => s[0] === p);
    chunks.push({ document_id: id, machine_model: null, machine_id: null, section: 'Specs', page: null, citation: rows[0][6].split(' op')[0],
      text: `Part ${p} specifications:\n` + rows.map((s: any[]) => `${s[1]}: nominal ${s[2]} ${s[5]}, tolerance ${s[3]} / +${s[4]} (${s[6]})`).join('\n'), language: 'en', doc_date: null });
  }
  for (const c of q.complaints) {
    docs.push({ id: c[0], type: 'complaint', machine_model: null, title: `Customer complaint ${c[0]}`, language: 'en', uri: 'data/seed/quality.json' });
    chunks.push({ document_id: c[0], machine_model: null, machine_id: null, section: 'Complaint', page: null, citation: `Complaint ${c[0]}`,
      text: `Customer complaint ${c[0]} part ${c[1]} from ${c[2]}: ${c[3]}. Root cause: ${c[4]}. Closed ${c[5]}.`, language: 'en', doc_date: c[5] });
  }
  return { docs, chunks };
}
