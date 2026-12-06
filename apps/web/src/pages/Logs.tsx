// Logs dashboard: live system events, full session replays, tool-call audit, outbound notifications.
import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { CiteLink } from '../components/ui';
import { socket } from '../realtime/socket';

const t = (s: string) => new Date(s).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const d = (s: string) => new Date(s).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const CAT_ICON: Record<string, string> = { session: '🎙', voice: '🔊', action: '✅', dashboard: '🖥', notify: '📨', photo: '📷', knowledge: '📚', inventory: '📦', system: '⚙️' };

function download(name: string, data: unknown) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  a.download = name;
  a.click();
}

/** Ids in log text (WO-1043, KB-0031, CHAT-…) open the matching knowledge document. */
function Ref({ r }: { r?: string | null }) {
  if (!r) return null;
  return /^(WO-|KB-|CHAT-)/.test(r) ? <CiteLink docId={r}>{r}</CiteLink> : <code className="muted">{r.length > 20 ? r.slice(0, 8) + '…' : r}</code>;
}

export default function Logs() {
  const [tab, setTab] = useState<'events' | 'sessions' | 'tools' | 'notify'>('events');
  return (
    <div className="dash">
      <div className="dash-head"><h2>System logs</h2><span className="muted">Everything the agent heard, said, looked up and changed. Live.</span></div>
      <div className="tabs">
        <button className={tab === 'events' ? 'on' : ''} onClick={() => setTab('events')}>Live event log</button>
        <button className={tab === 'sessions' ? 'on' : ''} onClick={() => setTab('sessions')}>Voice sessions</button>
        <button className={tab === 'tools' ? 'on' : ''} onClick={() => setTab('tools')}>Tool calls (audit)</button>
        <button className={tab === 'notify' ? 'on' : ''} onClick={() => setTab('notify')}>Notifications outbox</button>
      </div>
      {tab === 'events' && <Events />}
      {tab === 'sessions' && <Sessions />}
      {tab === 'tools' && <Tools />}
      {tab === 'notify' && <Notifications />}
    </div>
  );
}

function Events() {
  const [rows, setRows] = useState<any[]>([]);
  const [f, setF] = useState({ category: '', level: '', q: '' });
  useEffect(() => {
    const p = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as any);
    api<any[]>(`/api/logs/events?${p}`).then(setRows).catch(() => {});
  }, [f]);
  useEffect(() => {
    socket.emit('join', 'control-room');
    const on = (e: any) => {
      if ((f.category && e.category !== f.category) || (f.level && e.level !== f.level) || (f.q && !e.message.toLowerCase().includes(f.q.toLowerCase()))) return;
      setRows((r) => [{ ...e, session_id: e.sessionId, user_id: e.userId, fresh: true }, ...r].slice(0, 500));
    };
    socket.on('log_event', on);
    return () => { socket.off('log_event', on); };
  }, [f]);
  return (
    <div className="panel">
      <div className="filters">
        <input className="input" placeholder="Search…" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
        <select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}><option value="">All categories</option>{Object.keys(CAT_ICON).map((c) => <option key={c}>{c}</option>)}</select>
        <select value={f.level} onChange={(e) => setF({ ...f, level: e.target.value })}><option value="">All levels</option><option>info</option><option>warn</option><option>error</option></select>
        <button className="btn small" onClick={() => download('saathi-events.json', rows)}>Export JSON</button>
        <span className="muted">{rows.length} events · live</span>
      </div>
      <table className="tbl log">
        <thead><tr><th>Time</th><th /><th>Category</th><th>Message</th><th>User</th><th>Ref</th></tr></thead>
        <tbody>
          {rows.map((e) => (
            <tr key={e.id} className={`lv-${e.level} ${e.fresh ? 'fresh' : ''}`}>
              <td className="nowrap muted">{d(e.at)}</td><td>{CAT_ICON[e.category] ?? '•'}</td><td>{e.category}</td><td>{e.message}</td>
              <td className="nowrap">{e.user_name ?? e.user_id ?? ''}</td><td><Ref r={e.ref} /></td>
            </tr>))}
          {!rows.length && <tr><td colSpan={6} className="muted">No events yet. Start a voice session or take an action on the Tickets page.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function Sessions() {
  const [rows, setRows] = useState<any[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  useEffect(() => { api<any[]>('/api/logs/sessions').then(setRows).catch(() => {}); }, []);
  return (
    <div className={`split ${sel ? 'with-detail' : ''}`}>
      <div className="panel">
        <table className="tbl hover">
          <thead><tr><th>Started</th><th>Who</th><th>Machine</th><th>Min</th><th>Said</th><th>Tools</th><th>Actions</th><th>📷</th><th>Avg latency</th><th>Lang</th></tr></thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.id} className={sel === s.id ? 'sel' : ''} onClick={() => setSel(s.id)}>
                <td className="nowrap">{d(s.started_at)}{!s.ended_at && <span className="badge accent">live</span>}</td><td>{s.user_name}<div className="muted">{s.role}</div></td>
                <td>{s.machine_id}</td><td>{s.minutes}</td><td>{s.worker_lines}</td><td>{s.tool_calls}</td><td>{s.actions}</td><td>{s.photos || ''}</td>
                <td>{s.avg_latency_ms ? `${s.avg_latency_ms} ms` : '—'}</td><td>{s.langs ?? ''}</td>
              </tr>))}
            {!rows.length && <tr><td colSpan={10} className="muted">No sessions yet.</td></tr>}
          </tbody>
        </table>
      </div>
      {sel && <SessionReplay id={sel} onClose={() => setSel(null)} />}
    </div>
  );
}

function SessionReplay({ id, onClose }: { id: string; onClose: () => void }) {
  const [data, setData] = useState<any>(null);
  const [show, setShow] = useState({ say: true, tool: true, event: true, photo: true, turn: false });
  useEffect(() => { setData(null); api(`/api/logs/sessions/${id}`).then(setData).catch(() => {}); }, [id]);
  const items = useMemo(() => (data?.timeline ?? []).filter((x: any) => (show as any)[x.kind]), [data, show]);
  if (!data) return <div className="panel detail muted">Loading…</div>;
  const s = data.session;
  return (
    <div className="panel detail">
      <div className="detail-head">
        <div>
          <div className="muted">Session {s.id.slice(0, 8)} · {d(s.started_at)} → {s.ended_at ? t(s.ended_at) : 'still open'} · {Number(s.minutes).toFixed(2)} min</div>
          <h3>{s.user_name} ({s.role}) at {s.machine_id} {s.machine_name}</h3>
          {s.kb_doc && <div>Indexed as knowledge: <CiteLink docId={s.kb_doc}>{s.kb_doc}</CiteLink></div>}
        </div>
        <div className="btns"><button className="btn small" onClick={() => download(`session-${s.id.slice(0, 8)}.json`, data)}>Export</button><button className="btn small" onClick={onClose}>✕</button></div>
      </div>
      <div className="filters">{Object.keys(show).map((k) => <label key={k} className="toggle"><input type="checkbox" checked={(show as any)[k]} onChange={(e) => setShow({ ...show, [k]: e.target.checked })} /> {k === 'say' ? 'speech' : k === 'turn' ? 'latency' : k + 's'}</label>)}</div>
      <div className="replay">
        {items.map((x: any, i: number) => (
          <div key={i} className={`rp rp-${x.kind} ${x.who ?? ''}`}>
            <span className="muted t">{t(x.at)}</span>
            {x.kind === 'say' && <><b>{x.who === 'worker' ? 'Worker' : 'Saathi'}</b>{x.lang && <span className="lang-tag">{x.lang}</span>} {x.text}</>}
            {x.kind === 'tool' && (
              <details><summary><code className={x.ok ? '' : 'bad'}>{x.tool}</code> <span className="muted">{x.latency_ms} ms {x.ok ? '' : '✗'}</span></summary>
                <pre>args: {JSON.stringify(x.args, null, 1)}{'\n'}result: {JSON.stringify(x.result, null, 1).slice(0, 3000)}</pre></details>
            )}
            {x.kind === 'event' && <span className={`lv-${x.level}`}>{CAT_ICON[x.category] ?? '•'} {x.message}</span>}
            {x.kind === 'photo' && <span>📷 {x.id} {x.caption ?? ''} {x.work_order_id && `→ ${x.work_order_id}`}<br /><img className="thumb" src={`/api/photos/${x.id}`} alt={x.id} /></span>}
            {x.kind === 'turn' && <span className="muted">turn {x.turn_no}: first audio {x.voice_latency_ms ?? '—'} ms, tools {x.tool_latency_ms ?? 0} ms{x.interrupted ? ', interrupted' : ''}</span>}
          </div>))}
      </div>
    </div>
  );
}

function Tools() {
  const [data, setData] = useState<any>(null);
  const [f, setF] = useState({ tool: '', ok: '' });
  useEffect(() => {
    const p = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as any);
    api(`/api/logs/tools?${p}`).then(setData).catch(() => {});
  }, [f]);
  if (!data) return <div className="muted">Loading…</div>;
  return (
    <div className="grid2 narrow-left">
      <div className="panel">
        <h3>By tool</h3>
        <table className="tbl hover"><thead><tr><th>Tool</th><th>Calls</th><th>Failed</th><th>p50</th></tr></thead><tbody>
          {data.stats.map((s: any) => <tr key={s.tool} className={f.tool === s.tool ? 'sel' : ''} onClick={() => setF({ ...f, tool: f.tool === s.tool ? '' : s.tool })}><td><code>{s.tool}</code></td><td>{s.calls}</td><td className={s.failed ? 'bad' : ''}>{s.failed}</td><td>{s.p50} ms</td></tr>)}
        </tbody></table>
      </div>
      <div className="panel">
        <div className="filters">
          <select value={f.ok} onChange={(e) => setF({ ...f, ok: e.target.value })}><option value="">All results</option><option value="true">OK</option><option value="false">Failed</option></select>
          {f.tool && <span className="badge">{f.tool} <a href="#" onClick={(e) => { e.preventDefault(); setF({ ...f, tool: '' }); }}>✕</a></span>}
          <button className="btn small" onClick={() => download('saathi-tool-calls.json', data.rows)}>Export JSON</button>
        </div>
        {data.rows.map((r: any) => (
          <details key={r.id} className={`call ${r.ok ? '' : 'fail'}`}>
            <summary><code>{r.tool}</code> <span className="muted">{d(r.at)} · {r.user_name ?? r.user_id} · {r.latency_ms} ms</span></summary>
            <pre>args: {JSON.stringify(r.args, null, 1)}{'\n'}result: {JSON.stringify(r.result, null, 1).slice(0, 4000)}</pre>
          </details>))}
      </div>
    </div>
  );
}

function Notifications() {
  const [rows, setRows] = useState<any[]>([]);
  useEffect(() => {
    const load = () => api<any[]>('/api/logs/notifications').then(setRows).catch(() => {});
    load();
    socket.on('notification', load);
    return () => { socket.off('notification', load); };
  }, []);
  const icon: Record<string, string> = { sms: '💬', whatsapp: '🟢', email: '✉️', vendor_portal: '🏭' };
  return (
    <div className="panel">
      <p className="muted">Mock outbound channel: these messages are recorded here and shown as toasts, nothing is actually sent.</p>
      <table className="tbl"><thead><tr><th>Time</th><th>Channel</th><th>To</th><th>Message</th><th>Ref</th></tr></thead><tbody>
        {rows.map((n) => <tr key={n.id}><td className="nowrap muted">{d(n.at)}</td><td>{icon[n.channel] ?? '•'} {n.channel}</td><td>{n.recipient}</td><td>{n.text}</td><td><Ref r={n.ref} /></td></tr>)}
        {!rows.length && <tr><td colSpan={5} className="muted">Nothing sent yet. Escalations, assignments, purchase orders and batch releases appear here.</td></tr>}
      </tbody></table>
    </div>
  );
}
