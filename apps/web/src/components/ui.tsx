import type { SourceRef } from '@saathi/shared';

const TYPE_ICON: Record<string, string> = { manual: '📘', ticket: '🎫', chat: '💬', opl: '📌', sop: '🛡️', spec: '📐', complaint: '⚠️', fix: '🛠️' };

export function SourceChip({ s }: { s: SourceRef }) {
  return (
    <span className={`chip ${s.unverified ? 'chip-warn' : ''}`} title={s.snippet}>
      {TYPE_ICON[s.sourceType] ?? '•'} {s.citation}
      {s.language && s.language !== 'en' ? <em className="lang">{s.language}</em> : null}
    </span>
  );
}

export function LatencyBar({ last, p50, p95, label = 'Voice latency' }: { last: number | null; p50: number | null; p95: number | null; label?: string }) {
  const cls = (v: number | null) => (v === null ? '' : v < 1000 ? 'good' : v < 2000 ? 'ok' : 'bad');
  const f = (v: number | null) => (v === null ? '—' : `${v} ms`);
  return (
    <div className="latency">
      <span className="lbl">{label}</span>
      <span className={`pill ${cls(last)}`}>last {f(last)}</span>
      <span className={`pill ${cls(p50)}`}>p50 {f(p50)}</span>
      <span className={`pill ${cls(p95)}`}>p95 {f(p95)}</span>
    </div>
  );
}

export function StateRing({ state, level }: { state: string; level: number }) {
  const label: Record<string, string> = { idle: 'Tap to start', connecting: 'Connecting…', listening: 'Listening', thinking: 'Checking…', speaking: 'Speaking', error: 'Error' };
  return (
    <div className={`ring ring-${state}`} style={{ ['--lvl' as any]: level }}>
      <span>{label[state] ?? state}</span>
    </div>
  );
}
