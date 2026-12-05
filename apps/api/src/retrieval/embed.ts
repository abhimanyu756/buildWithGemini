import { createHash } from 'node:crypto';
import { env } from '../config.js';
import { genai, hasGemini } from '../lib/gemini.js';

export type TaskType = 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY';

export const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export function l2normalize(v: number[]): number[] {
  const n = Math.sqrt(v.reduce((a, x) => a + x * x, 0)) || 1;
  return v.map((x) => x / n);
}
export const toPgVector = (v: number[]) => `[${v.map((x) => x.toFixed(6)).join(',')}]`;

/** Embeds texts in batches. Vectors are L2-normalised (required below 3072 dims). */
export async function embedTexts(texts: string[], taskType: TaskType, batchSize = 50): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize);
    const r = await genai().models.embedContent({
      model: env.GEMINI_EMBED_MODEL,
      contents: batch,
      config: { taskType, outputDimensionality: env.EMBED_DIM },
    });
    const embs = r.embeddings ?? [];
    if (embs.length !== batch.length) throw new Error(`embedding count mismatch: ${embs.length} vs ${batch.length}`);
    for (const e of embs) out.push(l2normalize(e.values ?? []));
  }
  return out;
}

// Small in-memory LRU for query embeddings: workers repeat the same questions a lot.
const lru = new Map<string, number[]>();
const LRU_MAX = 500;
export async function embedQuery(text: string): Promise<number[] | null> {
  if (!hasGemini() || !text.trim()) return null;
  const key = text.trim().toLowerCase();
  const hit = lru.get(key);
  if (hit) {
    lru.delete(key);
    lru.set(key, hit);
    return hit;
  }
  const [v] = await embedTexts([text], 'RETRIEVAL_QUERY');
  lru.set(key, v);
  if (lru.size > LRU_MAX) lru.delete(lru.keys().next().value!);
  return v;
}
