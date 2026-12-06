// Ticket dashboard: everything raised by voice (or seeded), with details and the mock back-office actions.
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { CiteLink } from '../components/ui';
import { socket } from '../realtime/socket';

const ago = (s?: string | null) => {
  if (!s) return '';
  const m = Math.round((Date.now() - +new Date(s)) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
const dt = (s?: string | null) => (s ? new Date(s).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const label = (s: string) => s.replace(/_/g, ' ');

/** POST a dashboard action as the selected user; returns the server message. */
function useActions(by: string, onDone: () => void, toast: (t: string, bad?: boolean) => void) {
  return useCallback(async (kind: string, id: string, action: string, body: Record<string, unknown> = {}) => {
    try {
      const r = await api<{ message: string }>(`/api/actions/${kind}/${encodeURIComponent(id)}/${action}`, { ...body, by });
      toast(r.message);
      onDone();
      return true;
    } catch (e: any) {
      toast(e.data?.error ?? e.message, true);
      return false;
    }
  }, [by, onDone, toast]);
}
type Act = ReturnType<typeof useActions>;

export default function Tickets() {
  const [tab, setTab] = useState<'wo' | 'stores' | 'qs'>('wo');
  const [users, setUsers] = useState<any[]>([]);
  const [by, setBy] = useState(() => localStorage.getItem('actingAs') ?? 'U06');
  const [sum, setSum] = useState<any>(null);
  const [tick, setTick] = useState(0);
  const [toasts, setToasts] = useState<Array<{ id: number; text: string; bad?: boolean }>>([]);

  const refresh = useCallback(() => setTick((t) => t + 1), []);
  const toast = useCallback((text: string, bad?: boolean) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, bad }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 6000);
  }, []);
  const act = useActions(by, refresh, toast);

  useEffect(() => { api('/api/users').then(setUsers).catch(() => {}); }, []);
  useEffect(() => { localStorage.setItem('actingAs', by); }, [by]);
  useEffect(() => { api('/api/tickets/summary').then(setSum).catch(() => {}); }, [tick]);
  useEffect(() => {
    socket.emit('join', 'control-room');
    const on = () => refresh();
    const n = (e: any) => toast(`📨 ${String(e.channel).toUpperCase()} → ${e.to}: ${e.text}`);
    socket.on('record_updated', on);
    socket.on('action_committed', on);
    socket.on('notification', n);
    return () => { socket.off('record_updated', on); socket.off('action_committed', on); socket.off('notification', n); };
  }, [refresh, toast]);

  const k = (v: number | null | undefined, l: string, cls = '') => <div className={`kpi ${cls}`}><b>{v ?? '—'}</b><span>{l}</span></div>;
  return (
    <div className="dash">
      <div className="dash-head">
        <h2>Tickets &amp; actions</h2>
        <label className="muted">Acting as{' '}
          <select value={by} onChange={(e) => setBy(e.target.value)}>
            {users.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.role})</option>)}
          </select>
        </label>
      </div>
      <div className="kpis">
        {k(sum?.open, 'open work orders')}
        {k(sum?.urgent, 'high / critical', sum?.urgent ? 'bad' : '')}
        {k(sum?.in_progress, 'in progress')}
        {k(sum?.waiting_parts, 'waiting parts', sum?.waiting_parts ? 'warn' : '')}
        {k(sum?.by_voice, 'raised by voice', 'accent')}
        {k(sum?.closed_today, 'closed today', 'good')}
        {k(sum?.mttr_min != null ? Math.round(sum.mttr_min) : null, 'MTTR (min, 90 d)')}
        {k(sum?.low_stock, 'parts at/below reorder', sum?.low_stock ? 'warn' : '')}
        {k(sum?.purchase_requests, 'open purchase req.')}
        {k(sum?.ncrs, 'open NCRs')}
        {k(sum?.fixes_pending, 'fixes to review')}
      </div>
      <div className="tabs">
        <button className={tab === 'wo' ? 'on' : ''} onClick={() => setTab('wo')}>Work orders</button>
        <button className={tab === 'stores' ? 'on' : ''} onClick={() => setTab('stores')}>Stores &amp; purchasing</button>
        <button className={tab === 'qs' ? 'on' : ''} onClick={() => setTab('qs')}>Quality, safety &amp; fixes</button>
      </div>
      {tab === 'wo' && <WorkOrders tick={tick} act={act} users={users} />}
      {tab === 'stores' && <Stores tick={tick} act={act} />}
      {tab === 'qs' && <QualitySafety tick={tick} act={act} />}
      <div className="toasts">{toasts.map((t) => <div key={t.id} className={`toast ${t.bad ? 'bad' : ''}`}>{t.text}</div>)}</div>
    </div>
  );
}

// ---------------------------------------------------------------- work orders
function WorkOrders({ tick, act, users }: { tick: number; act: Act; users: any[] }) {
  const [f, setF] = useState({ status: '', priority: '', machine: '', source: 'live', q: '' });
  const [rows, setRows] = useState<any[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  useEffect(() => {
    const p = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as any);
    api<any[]>(`/api/tickets/work-orders?${p}`).then(setRows).catch(() => {});
  }, [f, tick]);
  const set = (k: keyof typeof f) => (e: any) => setF({ ...f, [k]: e.target.value });

  return (
    <div className={`split ${sel ? 'with-detail' : ''}`}>
      <div className="panel">
        <div className="filters">
          <input className="input" placeholder="Search id, symptom, alarm…" value={f.q} onChange={set('q')} />
          <select value={f.status} onChange={set('status')}><option value="">All statuses</option>{['open', 'in_progress', 'waiting_parts', 'closed'].map((s) => <option key={s} value={s}>{label(s)}</option>)}</select>
          <select value={f.priority} onChange={set('priority')}><option value="">All priorities</option>{['critical', 'high', 'medium', 'low'].map((s) => <option key={s}>{s}</option>)}</select>
          <select value={f.machine} onChange={set('machine')}><option value="">All machines</option>{['M1', 'M2', 'M3', 'M4', 'M5', 'M6'].map((s) => <option key={s}>{s}</option>)}</select>
          <select value={f.source} onChange={set('source')}><option value="live">Current (WO-)</option><option value="voice">Raised by voice</option><option value="all">All incl. legacy tickets</option></select>
        </div>
        <table className="tbl hover">
          <thead><tr><th>ID</th><th>Machine</th><th>Priority</th><th>Status</th><th>Symptom</th><th>Assignee</th><th>Opened</th></tr></thead>
          <tbody>
            {rows.map((w) => (
              <tr key={w.id} className={sel === w.id ? 'sel' : ''} onClick={() => setSel(w.id)}>
                <td><b>{w.id}</b>{w.by_voice && <span className="badge accent" title="Raised by voice">🎙</span>}{w.photos ? <span className="badge">📷 {w.photos}</span> : null}</td>
                <td>{w.machine_id}<div className="muted">{w.model}</div></td>
                <td><span className={`prio ${w.priority}`}>{w.priority}</span></td>
                <td><span className={`status-pill s-${w.status}`}>{label(w.status)}</span></td>
                <td className="clip">{w.alarm_code && <b>{w.alarm_code} </b>}{w.symptom}</td>
                <td>{w.assignee ?? '—'}</td>
                <td className="muted">{ago(w.opened_at)}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={7} className="muted">No work orders match.</td></tr>}
          </tbody>
        </table>
      </div>
      {sel && <WorkOrderDetail id={sel} tick={tick} act={act} users={users} onClose={() => setSel(null)} />}
    </div>
  );
}

function WorkOrderDetail({ id, tick, act, users, onClose }: { id: string; tick: number; act: Act; users: any[]; onClose: () => void }) {
  const [w, setW] = useState<any>(null);
  const [form, setForm] = useState<null | 'close' | 'note' | 'assign' | 'vendor' | 'wait'>(null);
  const [v, setV] = useState<Record<string, string>>({});
  const [photo, setPhoto] = useState<string | null>(null);
  const [showChat, setShowChat] = useState(false);
  useEffect(() => { api(`/api/tickets/work-orders/${id}`).then(setW).catch(() => {}); }, [id, tick]);
  useEffect(() => { setForm(null); setV({}); }, [id]);
  if (!w) return <div className="panel detail muted">Loading…</div>;

  const run = async (action: string, body: Record<string, unknown> = {}) => { if (await act('work_order', id, action, body)) { setForm(null); setV({}); } };
  const inp = (k: string, ph: string, area = false) => area
    ? <textarea className="input" placeholder={ph} value={v[k] ?? ''} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
    : <input className="input" placeholder={ph} value={v[k] ?? ''} onChange={(e) => setV({ ...v, [k]: e.target.value })} />;
  const s = w.status as string;
  const repeat = w.alarm_code && w.similar?.length >= 2;

  return (
    <div className="panel detail">
      <div className="detail-head">
        <div>
          <div className="muted">{w.type.toUpperCase()} · {w.machine_id} {w.machine_name} · {w.model} · {w.line}</div>
          <h3>{w.id} <span className={`status-pill s-${s}`}>{label(s)}</span> <span className={`prio ${w.priority}`}>{w.priority}</span></h3>
          <div className="muted">
            Raised by {w.created_by_name ?? w.created_by ?? '—'} {w.session_id ? '🎙 by voice' : ''} · {dt(w.opened_at)} · assigned to <b>{w.assignee ?? 'nobody'}</b>
            {w.vendor_ref && <> · vendor ticket <b>{w.vendor_ref}</b></>}
          </div>
        </div>
        <button className="btn small" onClick={onClose}>✕</button>
      </div>

      <div className="action-bar">
        {s === 'open' && <button className="btn primary" onClick={() => run('start')}>▶ Start work</button>}
        {s === 'waiting_parts' && <button className="btn primary" onClick={() => run('start')}>▶ Parts arrived — resume</button>}
        {s !== 'closed' && <button className="btn" onClick={() => setForm('close')}>✓ Close with fix</button>}
        {s !== 'closed' && s !== 'waiting_parts' && <button className="btn" onClick={() => setForm('wait')}>⏳ Waiting for parts</button>}
        {s !== 'closed' && <button className="btn" onClick={() => setForm('assign')}>👤 Assign</button>}
        <button className="btn" onClick={() => setForm('note')}>✎ Note</button>
        {s !== 'closed' && <button className="btn" onClick={() => setForm('vendor')}>🏭 Escalate to vendor</button>}
        {s !== 'closed' && <button className="btn" onClick={() => run('notify_supervisor')}>📲 Notify supervisor</button>}
        {s === 'closed' && <button className="btn" onClick={() => run('reopen')}>↺ Reopen</button>}
        {repeat && <button className="btn warn" onClick={() => run('create_rca')}>⚠ Raise RCA (repeat {w.alarm_code})</button>}
      </div>

      {form && (
        <div className="form-card">
          {form === 'close' && <>{inp('root_cause', 'Root cause found (e.g. spindle belt tension low)')}{inp('resolution', 'What fixed it (e.g. retensioned belt to 40 Hz, ran 20 min, temp OK)', true)}
            <button className="btn primary" onClick={() => run('close', { root_cause: v.root_cause, resolution: v.resolution })}>Close and add to knowledge base</button></>}
          {form === 'note' && <>{inp('text', 'Note', true)}<button className="btn primary" onClick={() => run('note', { text: v.text })}>Add note</button></>}
          {form === 'wait' && <>{inp('note', 'Which part, expected when?')}<button className="btn primary" onClick={() => run('wait_parts', { note: v.note })}>Set waiting for parts</button></>}
          {form === 'assign' && <><select value={v.to ?? ''} onChange={(e) => setV({ ...v, to: e.target.value })}><option value="">Choose person…</option>
            {users.filter((u) => ['technician', 'supervisor'].includes(u.role)).map((u) => <option key={u.id} value={u.id}>{u.name} ({u.role}, shift {u.shift})</option>)}</select>
            <button className="btn primary" disabled={!v.to} onClick={() => run('assign', { to_user_id: v.to })}>Assign and send SMS</button></>}
          {form === 'vendor' && <><input className="input" list="vendors" placeholder="Vendor" value={v.vendor ?? ''} onChange={(e) => setV({ ...v, vendor: e.target.value })} />
            <datalist id="vendors"><option>HMC OEM service (Bengaluru)</option><option>Fanuc India service</option><option>Siemens drives support</option><option>Bosch Rexroth hydraulics</option></datalist>
            <button className="btn primary" onClick={() => run('escalate_vendor', { vendor: v.vendor })}>Open vendor service ticket</button></>}
          <button className="btn" onClick={() => setForm(null)}>Cancel</button>
        </div>
      )}

      <div className="kv">
        <div><span>Symptom</span>{w.symptom}</div>
        {w.alarm && <div><span>Alarm {w.alarm.code}</span>{w.alarm.message}. Cause: {w.alarm.cause}. Remedy: {w.alarm.remedy} <CiteLink citation={`Manual ${w.model} ${w.alarm.manual_ref}`}>Manual {w.alarm.manual_ref}</CiteLink></div>}
        {w.notes && <div><span>Notes</span>{w.notes}</div>}
        {w.root_cause && <div><span>Root cause</span>{w.root_cause}</div>}
        {w.resolution && <div><span>Resolution</span>{w.resolution}</div>}
        {w.id.startsWith('WO-') && <div><span>Knowledge base</span><CiteLink docId={w.id}>Open as searchable ticket</CiteLink></div>}
      </div>

      {w.photos?.length > 0 && (
        <><h4>Photos</h4><div className="photos">{w.photos.map((p: any) => <img key={p.id} src={`/api/photos/${p.id}`} alt={p.id} title={`${p.id} ${p.caption ?? ''}`} onClick={() => setPhoto(p.id)} />)}</div></>
      )}

      <h4>Timeline</h4>
      <div className="timeline">
        <div className="ev"><span className="muted">{dt(w.opened_at)}</span> created by {w.created_by_name ?? w.created_by}</div>
        {w.events.map((e: any) => <div key={e.id} className={`ev ev-${e.type}`}><span className="muted">{dt(e.at)}</span> <b>{e.type}</b> {e.text} <span className="muted">— {e.by_name ?? e.by}</span></div>)}
        {w.notifications.map((n: any, i: number) => <div key={i} className="ev ev-notify"><span className="muted">{dt(n.at)}</span> 📨 {n.channel} → {n.recipient}: {n.text}</div>)}
      </div>

      {w.reservations?.length > 0 && (
        <><h4>Spares</h4>{w.reservations.map((r: any) => (
          <div key={r.id} className="row">{r.id}: {r.qty} × {r.part_no} · <b>{r.status}</b>
            {r.status === 'reserved' && <><button className="btn small" onClick={() => act('reservation', r.id, 'issue')}>Issue</button><button className="btn small" onClick={() => act('reservation', r.id, 'release')}>Release</button></>}
          </div>))}</>
      )}

      {w.similar?.length > 0 && (
        <><h4>Similar past tickets on {w.machine_id}</h4>{w.similar.map((t: any) => (
          <div key={t.id} className="row"><CiteLink citation={t.id.startsWith('T-') ? `Ticket ${t.ticket}` : `Ticket ${t.id}`}>{t.ticket}</CiteLink> · {t.date} · {t.status} — <span className="muted">{t.summary}</span></div>))}</>
      )}

      {w.transcript?.length > 0 && (
        <><h4 className="clickable" onClick={() => setShowChat(!showChat)}>{showChat ? '▾' : '▸'} Voice conversation that raised it ({w.transcript.length} lines)</h4>
          {showChat && <div className="chat-log">{w.transcript.map((t: any, i: number) => <div key={i} className={`tl ${t.who}`}><b>{t.who === 'worker' ? 'Worker' : 'Saathi'}</b>{t.lang && <span className="lang-tag">{t.lang}</span>} {t.text}</div>)}</div>}</>
      )}

      {photo && <div className="modal-back" onClick={() => setPhoto(null)}><img className="photo-big" src={`/api/photos/${photo}`} alt={photo} /></div>}
    </div>
  );
}

// ---------------------------------------------------------------- stores
function Stores({ tick, act }: { tick: number; act: Act }) {
  const [d, setD] = useState<any>(null);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [q, setQ] = useState('');
  useEffect(() => { api('/api/tickets/inventory').then(setD).catch(() => {}); }, [tick]);
  if (!d) return <div className="muted">Loading…</div>;
  const parts = d.parts.filter((p: any) => !q || `${p.part_no} ${p.description}`.toLowerCase().includes(q.toLowerCase()));
  const prActs: Record<string, Array<[string, string]>> = { raised: [['approve', 'Approve'], ['place_order', 'Place PO'], ['reject', 'Reject']], approved: [['place_order', 'Place PO'], ['reject', 'Reject']], ordered: [['receive', 'Receive goods (GRN)']] };
  return (
    <div className="grid2">
      <div className="panel">
        <h3>Purchase requests</h3>
        <table className="tbl"><thead><tr><th>ID</th><th>Part</th><th>Qty</th><th>Status</th><th>PO / vendor</th><th /></tr></thead><tbody>
          {d.purchaseRequests.map((r: any) => (
            <tr key={r.id}><td><b>{r.id}</b><div className="muted">{ago(r.at)} · {r.by_name ?? ''}</div></td><td>{r.part_no}<div className="muted">{r.description}</div></td><td>{r.qty}</td>
              <td><span className={`status-pill s-${r.status}`}>{r.status}</span></td><td className="muted">{r.po_no ?? ''} {r.vendor ?? ''}</td>
              <td>{(prActs[r.status] ?? []).map(([a, l]) => <button key={a} className="btn small" onClick={() => act('purchase_request', r.id, a)}>{l}</button>)}</td></tr>))}
          {!d.purchaseRequests.length && <tr><td colSpan={6} className="muted">None</td></tr>}
        </tbody></table>
        <h3>Reservations</h3>
        <table className="tbl"><thead><tr><th>ID</th><th>Part</th><th>Qty</th><th>Work order</th><th>Status</th><th /></tr></thead><tbody>
          {d.reservations.map((r: any) => (
            <tr key={r.id}><td><b>{r.id}</b></td><td>{r.part_no}</td><td>{r.qty}</td><td>{r.work_order_id ?? '—'}</td><td><span className={`status-pill s-${r.status}`}>{r.status}</span></td>
              <td>{r.status === 'reserved' && <><button className="btn small" onClick={() => act('reservation', r.id, 'issue')}>Issue to job</button><button className="btn small" onClick={() => act('reservation', r.id, 'release')}>Release</button></>}</td></tr>))}
          {!d.reservations.length && <tr><td colSpan={6} className="muted">None</td></tr>}
        </tbody></table>
        <h3>Stock ledger</h3>
        <div className="scroll-box">{d.movements.map((m: any) => (
          <div key={m.id} className="row"><span className="muted">{dt(m.at)}</span> <b>{m.type}</b> {m.qty > 0 ? '+' : ''}{m.qty} × {m.part_no} → on hand {m.on_hand_after}, reserved {m.reserved_after} {m.ref && <span className="muted">({m.ref})</span>} <span className="muted">— {m.by_name ?? m.by}</span></div>))}
          {!d.movements.length && <div className="muted">No movements yet. Voice: "10 bearing aaye hain" (stores) or "ek belt lagaya" (technician).</div>}
        </div>
      </div>
      <div className="panel">
        <div className="filters"><h3 style={{ margin: 0 }}>Parts &amp; stock</h3><input className="input" placeholder="Filter parts…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <table className="tbl"><thead><tr><th>Part</th><th>On hand</th><th>Res.</th><th>Avail.</th><th>Bin</th><th>Qty</th><th /></tr></thead><tbody>
          {parts.map((p: any) => (
            <tr key={p.part_no} className={p.low ? 'low' : ''}>
              <td><b>{p.part_no}</b><div className="muted">{p.description}</div></td><td>{p.on_hand}</td><td>{p.reserved}</td>
              <td><b>{p.available}</b>{p.low && <span className="badge warn" title={`Reorder level ${p.reorder_level}`}>low</span>}</td><td className="muted">{p.location_bin}</td>
              <td><input className="input qty" type="number" min={0} value={qty[p.part_no] ?? ''} onChange={(e) => setQty({ ...qty, [p.part_no]: e.target.value })} /></td>
              <td className="nowrap">
                <button className="btn small" disabled={!qty[p.part_no]} onClick={() => act('part', p.part_no, 'receive', { qty: qty[p.part_no] })}>Receive</button>
                <button className="btn small" disabled={!qty[p.part_no]} onClick={() => act('part', p.part_no, 'adjust', { qty: qty[p.part_no] })}>Count</button>
                {p.low && <button className="btn small" onClick={() => act('part', p.part_no, 'reorder', { qty: qty[p.part_no] || Math.max(2, p.reorder_level * 2) })}>Reorder</button>}
              </td>
            </tr>))}
        </tbody></table>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- quality, safety, captured fixes
function QualitySafety({ tick, act }: { tick: number; act: Act }) {
  const [d, setD] = useState<any>(null);
  useEffect(() => { api('/api/tickets/quality-safety').then(setD).catch(() => {}); }, [tick]);
  if (!d) return <div className="muted">Loading…</div>;
  return (
    <div className="grid2">
      <div className="panel">
        <h3>Non-conformance reports</h3>
        {d.ncrs.map((n: any) => (
          <div key={n.id} className="card-row">
            <div><b>{n.id}</b> · {n.part_no} · batch {n.batch_no} · {n.qty} pcs {n.batch_hold && <span className="badge bad">BATCH ON HOLD</span>} <span className={`status-pill s-${n.status}`}>{n.status}</span></div>
            <div>{n.defect}</div>
            <div className="muted">{n.raised_by_name ?? n.raised_by} · {ago(n.at)} {n.disposition && `· disposition: ${label(n.disposition)}`}</div>
            {n.status !== 'closed' && (
              <div className="btns">
                {!n.disposition && ['rework', 'scrap', 'use_as_is', 'return_to_supplier'].map((x) => <button key={x} className="btn small" onClick={() => act('ncr', n.id, 'disposition', { disposition: x })}>{label(x)}</button>)}
                {n.batch_hold && <button className="btn small" onClick={() => act('ncr', n.id, 'release_hold')}>Release batch</button>}
                {!n.batch_hold && <button className="btn small" onClick={() => act('ncr', n.id, 'close')}>Close NCR</button>}
              </div>
            )}
          </div>))}
        {!d.ncrs.length && <div className="muted">None</div>}
        <h3>Captured fixes (supervisor review)</h3>
        {d.fixes.map((k: any) => (
          <div key={k.id} className="card-row">
            <div><CiteLink docId={k.id}><b>{k.id}</b></CiteLink> · {k.machine_id} · <span className={`status-pill s-${k.status}`}>{k.status}</span> <span className="muted">by {k.spoken_by_name} {k.language ? `(${k.language})` : ''}</span></div>
            <div><b>Cause:</b> {k.root_cause} · <b>Fix:</b> {k.fix_steps}</div>
            {k.status === 'pending' && <div className="btns"><button className="btn small primary" onClick={() => act('knowledge', k.id, 'approve')}>Approve</button><button className="btn small" onClick={() => act('knowledge', k.id, 'reject')}>Reject</button></div>}
          </div>))}
        {!d.fixes.length && <div className="muted">None yet. After a repair, tell Saathi what the real cause was.</div>}
      </div>
      <div className="panel">
        <h3>LOTO permits</h3>
        {d.permits.map((p: any) => (
          <div key={p.id} className="card-row">
            <div><b>{p.id}</b> · {p.machine_id} {p.machine_name} · {p.closed_at ? <span className="status-pill s-closed">closed</span> : <span className="badge bad">LOCKED OUT</span>}</div>
            <div className="muted">Steps confirmed by voice: {p.steps_confirmed?.join(', ')} · {p.by_name} · {dt(p.issued_at)}</div>
            {!p.closed_at && <div className="btns"><button className="btn small" onClick={() => act('permit', p.id, 'close')}>Close permit (remove locks)</button></div>}
          </div>))}
        {!d.permits.length && <div className="muted">None</div>}
        <h3>Safety incidents</h3>
        {d.incidents.map((i: any) => (
          <div key={i.id} className="card-row">
            <div><b>{i.id}</b> · {label(i.type)} · {i.location} <span className={`status-pill s-${i.status}`}>{i.status}</span></div>
            <div>{i.description}</div>
            <div className="muted">{i.reported_by_name} · {ago(i.at)}</div>
            <div className="btns">
              {i.status === 'open' && <button className="btn small" onClick={() => act('incident', i.id, 'acknowledge')}>Acknowledge &amp; investigate</button>}
              {i.status !== 'closed' && <button className="btn small" onClick={() => act('incident', i.id, 'close')}>Close</button>}
            </div>
          </div>))}
        {!d.incidents.length && <div className="muted">None</div>}
      </div>
    </div>
  );
}
