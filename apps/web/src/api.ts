const BASE = (import.meta.env.VITE_API_BASE as string | undefined)?.replace(/\/$/, '') ?? '';
// In dev the Vite proxy serves /api, so we use same-origin unless explicitly pointed elsewhere.
const base = import.meta.env.DEV ? '' : BASE;

export async function api<T = any>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(`${base}${path}`, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data?.message ?? data?.error ?? `HTTP ${r.status}`), { status: r.status, data });
  return data as T;
}
