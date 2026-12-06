import type { SourceRef } from '@saathi/shared';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { LatencyBar, SourceChip } from '../components/ui';
import { socket } from '../realtime/socket';

interface Line { who: string; text: string; lang?: string; at: string; sessionId: string }
interface Call { name: string; args: unknown; result: any; ok: boolean; latencyMs: number; sources?: SourceRef[]; at: string }
interface Summary { voice: { last: number | null; p50: number | null; p95: number | null; turns: number }; toolP50: number | null; interruptions: number; minutesToday: number; cap: number }

const time = (s: string) => new Date(s).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export default function ControlRoom() {
  const [lines, setLines] = useState<Line[]>([]);
  const [calls, setCalls] = useState<Call[]>([]);
  const [state, setState] = useState<any>(null);
  const [sum, setSum] = useState<Summary | null>(null);
  const [toasts, setToasts] = useState<Array<{ id: number; text: string }>>([]);
  const [langs, setLangs] = useState<string[]>([]);

  const refresh = useCallback(() => {
    api('/api/state').then(setState).catch(() => {});
    api<Summary>('/api/metrics/summary').then(setSum).catch(() => {});
  }, []);

  useEffect(() => {
    refresh();
    // Backfill today's history so the panels are not empty when the page opens mid-shift.
    api<{ lines: Line[]; calls: Call[] }>('/api/logs/recent').then((r) => {
      setLines((l) => [...r.lines, ...l]);
      setCalls((c) => [...r.calls, ...c]);
      setLangs((x) => [...new Set([...x, ...r.lines.filter((l) => l.who === 'worker' && l.lang).map((l) => l.lang!)])]);
    }).catch(() => {});
    const join = () => socket.emit('join', 'control-room');
    join();
    socket.on('connect', join);
    socket.on('transcript', (e) => {
      setLines((l) => [...l.slice(-80), e]);
      if (e.lang) setLangs((x) => (x.includes(e.lang!) ? x : [...x, e.lang!]));
    });
    socket.on('tool_call', (e) => {
      setCalls((c) => [...c.slice(-60), e]);
      if (/^(prepare_|confirm_|cancel_|record_)/.test(e.name)) refresh();
    });
    socket.on('action_committed', refresh);
    socket.on('turn_metric', refresh);
    socket.on('usage', refresh);
    socket.on('session_started', (e) => setLines((l) => [...l, { who: 'system', text: `Session started: ${e.userName}${e.machineId ? ' at ' + e.machineId : ''}`, at: e.at, sessionId: e.sessionId }]));
    socket.on('notification', (e) => {
      const id = Date.now();
      setToasts((t) => [...t, { id, text: `📱 SMS to ${e.to}: ${e.text}` }]);
      setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 9000);
    });
    const t = setInterval(refresh, 15000);
    return () => {
      clearInterval(t);
      socket.off('connect', join);
      ['transcript', 'tool_call', 'action_committed', 'turn_metric', 'usage', 'session_started', 'notification'].forEach((e) => socket.off(e as any));
    };
  }, [refresh]);

  return (
    <div className="cr">
      <div className="cr-bar">
        <b>Control room</b>
        <LatencyBar last={sum?.voice.last ?? null} p50={sum?.voice.p50 ?? null} p95={sum?.voice.p95 ?? null} />
        <span className="pill">tool p50 {sum?.toolP50 ?? '—'} ms</span>
        <span className="pill">tools called {calls.length}</span>
        <span className="pill">interruptions {sum?.interruptions ?? 0}</span>
        <span className="pill">languages {langs.join(', ') || '—'}</span>
        <span className="pill">voice min today {sum?.minutesToday ?? 0} / {sum?.cap ?? '—'}</span>
      </div>
      <div className="cr-grid">
        <section className="panel">
          <h3>Transcript</h3>
          <div className="scroll">
            {lines.map((l, i) => (
              <div key={i} className={`tl ${l.who}`}>
                <span className="t">{time(l.at)}</span>
                {l.lang && <span className="lang-tag">{l.lang}</span>}
                <b>{l.who === 'worker' ? 'Worker' : l.who === 'agent' ? 'Agent' : ''}</b> {l.text}
              </div>
            ))}
          </div>
        </section>
        <section className="panel">
          <h3>Sources and tool calls</h3>
          <div className="scroll">
            {calls.slice().reverse().map((c, i) => (
              <div key={i} className={`call ${c.ok ? '' : 'fail'} ${c.name.startsWith('prepare_') ? 'prep' : ''} ${c.name === 'confirm_action' && c.ok ? 'commit' : ''}`}>
                <div className="call-head">
                  <code>{c.name}</code> <span className="muted">{c.latencyMs} ms · {time(c.at)}</span>
                </div>
                <div className="call-body">{summariseCall(c)}</div>
                {c.sources?.length ? (
                  <div className="srcs">
                    {c.sources.slice(0, 5).map((s, j) => (
                      <div key={j} className="src"><SourceChip s={s} /> <span className="muted">score {s.score}</span><div className="snip">{(s.snippet ?? '').slice(0, 220)}</div></div>
                    ))}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </section>
        <section className="panel">
          <h3>Live plant systems</h3>
          <div className="scroll">
            <h4>Work orders (CMMS)</h4>
            {state?.workOrders?.map((w: any) => (
              <div key={w.id} className="row"><b>{w.id}</b> · {w.machine_id} · <span className={`prio ${w.priority}`}>{w.priority}</span> · {w.status}<div className="muted">{w.symptom}</div></div>
            ))}
            <h4>Stock (inventory)</h4>
            {state?.stock?.map((s: any) => (
              <div key={s.part_no} className="row"><b>{s.part_no}</b> · on hand {s.on_hand} · reserved {s.reserved} · <b>available {s.available}</b></div>
            ))}
            {state?.reservations?.slice(0, 4).map((r: any) => <div key={r.id} className="row muted">{r.id}: {r.qty} × {r.part_no} {r.work_order_id ? `→ ${r.work_order_id}` : ''}</div>)}
            {state?.purchaseRequests?.slice(0, 3).map((r: any) => <div key={r.id} className="row muted">{r.id}: PR {r.qty} × {r.part_no}</div>)}
            <h4>LOTO permits</h4>
            {state?.permits?.length ? state.permits.map((p: any) => <div key={p.id} className="row"><b>{p.id}</b> · {p.machine_id} · steps {p.steps_confirmed?.join(',')}</div>) : <div className="muted">none</div>}
            <h4>NCRs (QMS)</h4>
            {state?.ncrs?.map((n: any) => <div key={n.id} className="row"><b>{n.id}</b> · {n.part_no} · {n.batch_no} {n.batch_hold ? '· HOLD' : ''} · {n.status}</div>)}
            <h4>Knowledge entries</h4>
            {state?.knowledge?.length ? state.knowledge.map((k: any) => <div key={k.id} className="row"><b>{k.id}</b> · {k.machine_id} · {k.status}<div className="muted">{k.root_cause}</div></div>) : <div className="muted">none yet</div>}
            <h4>Audit log</h4>
            <div className="row">{state?.auditToday ?? 0} tool calls today</div>
          </div>
        </section>
      </div>
      <div className="toasts">{toasts.map((t) => <div key={t.id} className="toast">{t.text}</div>)}</div>
    </div>
  );
}

function summariseCall(c: Call): string {
  const r = c.result ?? {};
  if (r.error) return `✗ ${r.error}`;
  if (r.reason) return `✗ ${r.reason}`;
  switch (c.name) {
    case 'search_knowledge': return `${r.results?.length ?? 0} sources · confident=${r.confident} · langs ${[...new Set((r.results ?? []).map((x: any) => x.language))].join(', ')}`;
    case 'lookup_alarm': return r.found ? `${r.code} found: ${r.message}` : `${r.code} not in alarm table`;
    case 'confirm_action': return `✓ committed ${r.record?.id ?? r.record?.work_order_id ?? ''} (${r.tool})`;
    case 'cancel_action': return 'cancelled';
    case 'check_stock': return (r.parts ?? []).map((p: any) => `${p.part_no}: ${p.available} available`).join(' · ') || 'not found';
    case 'get_machine_history': return `${r.breakdowns} breakdowns / ${r.window_days} d · repeat ${r.repeat_failure ? r.repeat_alarms.join(',') : 'none'}`;
    default:
      if (r.pending_action_id) return `→ read back: "${r.summary_spoken}"`;
      return JSON.stringify(c.args).slice(0, 140);
  }
}
