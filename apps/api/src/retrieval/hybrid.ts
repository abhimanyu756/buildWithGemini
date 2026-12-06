import type { SourceRef } from '@saathi/shared';
import { env } from '../config.js';
import { pool } from '../db/client.js';
import { log } from '../lib/log.js';
import { embedQuery, toPgVector } from './embed.js';

export interface SearchArgs {
  queryEn: string;
  queryOriginal?: string;
  machineId?: string;
  sourceTypes?: string[];
  k?: number;
}
export interface SearchResult { results: SourceRef[]; confident: boolean; mode: 'hybrid' | 'keyword_only' }

const RRF_K = 60;
const LEG_LIMIT = 20;

export function truncateWords(s: string, n = 120) {
  const w = s.split(/\s+/);
  return w.length <= n ? s : w.slice(0, n).join(' ') + ' …';
}

/** Reciprocal rank fusion over ranked id lists. Exported for unit tests. */
export function rrf(legs: number[][], k = RRF_K): Map<number, number> {
  const scores = new Map<number, number>();
  for (const leg of legs) leg.forEach((id, i) => scores.set(id, (scores.get(id) ?? 0) + 1 / (k + i + 1)));
  return scores;
}

async function vectorLeg(vec: number[], model: string | null, types: string[] | null): Promise<number[]> {
  const r = await pool.query(
    `SELECT c.id FROM kb.chunks c JOIN kb.documents d ON d.id = c.document_id
     WHERE c.embedding IS NOT NULL
       AND ($2::text IS NULL OR c.machine_model = $2 OR c.machine_model IS NULL)
       AND ($3::text[] IS NULL OR d.type = ANY($3))
     ORDER BY c.embedding <=> $1::vector LIMIT ${LEG_LIMIT}`,
    [toPgVector(vec), model, types],
  );
  return r.rows.map((x) => Number(x.id));
}

async function keywordLeg(q: string, model: string | null, types: string[] | null): Promise<number[]> {
  // OR the terms: spoken queries are long and an AND of every word rarely matches a terse ticket.
  const terms = q.toLowerCase().replace(/[^\p{L}\p{N}\-\s]/gu, ' ').split(/\s+/).filter((t) => t.length > 1);
  if (!terms.length) return [];
  const tsq = terms.map((t) => `'${t.replace(/'/g, "''")}'`).join(' | ');
  const r = await pool.query(
    `SELECT c.id FROM kb.chunks c JOIN kb.documents d ON d.id = c.document_id
     WHERE c.tsv @@ to_tsquery('simple', $1)
       AND ($2::text IS NULL OR c.machine_model = $2 OR c.machine_model IS NULL)
       AND ($3::text[] IS NULL OR d.type = ANY($3))
     ORDER BY ts_rank_cd(c.tsv, to_tsquery('simple', $1)) DESC LIMIT ${LEG_LIMIT}`,
    [tsq, model, types],
  );
  return r.rows.map((x) => Number(x.id));
}

export async function search(a: SearchArgs): Promise<SearchResult> {
  const k = a.k ?? 5;
  let model: string | null = null;
  if (a.machineId) {
    const m = await pool.query('SELECT model FROM ops.machines WHERE id = $1', [a.machineId]);
    model = m.rows[0]?.model ?? null;
  }
  const types = a.sourceTypes?.length ? a.sourceTypes : null;
  const original = a.queryOriginal && a.queryOriginal !== a.queryEn ? a.queryOriginal : null;

  let mode: SearchResult['mode'] = 'hybrid';
  const [vEn, vOrig] = await Promise.all([
    embedQuery(a.queryEn).catch((e) => (log.warn({ err: e.message }, 'query embed failed'), null)),
    original ? embedQuery(original).catch(() => null) : Promise.resolve(null),
  ]);
  if (!vEn) mode = 'keyword_only';

  const legs = await Promise.all([
    vEn ? vectorLeg(vEn, model, types) : Promise.resolve([]),
    vOrig ? vectorLeg(vOrig, model, types) : Promise.resolve([]),
    keywordLeg(a.queryEn, model, types),
    original ? keywordLeg(original, model, types) : Promise.resolve([]),
  ]);
  const fused = rrf(legs);
  if (!fused.size) return { results: [], confident: false, mode };

  const ids = [...fused.keys()];
  const rows = (
    await pool.query(
      `SELECT c.id, c.document_id, c.citation, c.text, c.language, c.machine_id, c.approved, c.doc_date, d.type
       FROM kb.chunks c JOIN kb.documents d ON d.id = c.document_id WHERE c.id = ANY($1)`,
      [ids],
    )
  ).rows;

  const scored = rows.map((r) => {
    let s = fused.get(Number(r.id))!;
    if (a.machineId && r.machine_id === a.machineId) s *= 1.3;
    if (r.type === 'fix') s *= r.approved ? 1.2 : 0.8;
    else if (!r.approved) s *= 0.8; // e.g. voice chats not yet reviewed
    return { r, s };
  });
  scored.sort((x, y) => y.s - x.s);

  const results: SourceRef[] = scored
    .filter((x) => x.s >= env.RETRIEVAL_MIN_SCORE)
    .slice(0, k)
    .map(({ r, s }) => ({
      citation: r.citation,
      sourceType: r.type,
      language: r.language,
      date: r.doc_date ?? null,
      snippet: truncateWords(r.text),
      score: Number(s.toFixed(4)),
      ...(!r.approved ? { unverified: true } : {}),
      docId: r.document_id,
      chunkId: Number(r.id),
    }));
  // Confident = at least one result that more than one retrieval leg agreed on (or a strong single-leg hit).
  const confident = results.length > 0 && results[0].score >= 2 * env.RETRIEVAL_MIN_SCORE;
  return { results, confident, mode };
}
