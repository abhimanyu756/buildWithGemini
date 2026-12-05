import { api } from '../api';

/** Forward a model function call to the API tool gateway. Never throws: errors go back to the model as data. */
export async function runToolCall(sessionId: string, name: string, args: Record<string, unknown>) {
  const t0 = performance.now();
  try {
    const r = await api<{ ok: boolean; result: unknown; latencyMs: number }>(`/api/tools/${encodeURIComponent(name)}`, { sessionId, args });
    return { ...r, roundTripMs: Math.round(performance.now() - t0) };
  } catch (e) {
    return { ok: false, result: { error: `Tool gateway unreachable: ${(e as Error).message}` }, latencyMs: 0, roundTripMs: Math.round(performance.now() - t0) };
  }
}
