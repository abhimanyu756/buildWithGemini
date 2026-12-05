import { useEffect, useState } from 'react';
import { api } from '../api';

export default function Review() {
  const [data, setData] = useState<{ entries: any[]; repeats: any[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => api('/api/review').then(setData).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);

  async function decide(id: string, decision: 'approved' | 'rejected') {
    try {
      await api(`/api/review/${id}`, { decision, by: 'U06' });
      load();
    } catch (e: any) { setErr(e.message); }
  }

  return (
    <div className="review">
      <h2>Captured fixes — supervisor review</h2>
      <p className="muted">Fixes spoken by technicians. Pending entries are already searchable but flagged "unverified". Approving makes them a trusted source.</p>
      {err && <div className="error">{err}</div>}
      <div className="cards">
        {data?.entries.length === 0 && <div className="muted">No captured fixes yet.</div>}
        {data?.entries.map((k) => (
          <div key={k.id} className={`card status-${k.status}`}>
            <div className="card-head"><b>{k.id}</b> · {k.machine_name ?? k.machine_id} · <span className="status">{k.status}</span></div>
            <div><b>Symptom:</b> {k.symptom}</div>
            <div><b>Root cause:</b> {k.root_cause}</div>
            <div><b>Fix:</b> {k.fix_steps}</div>
            {k.transcript && <div className="quote">“{k.transcript}” — {k.spoken_by_name} {k.language ? `(${k.language})` : ''}</div>}
            {k.status === 'pending' && (
              <div className="confirm-btns">
                <button className="btn primary" onClick={() => decide(k.id, 'approved')}>Approve</button>
                <button className="btn" onClick={() => decide(k.id, 'rejected')}>Reject</button>
              </div>
            )}
          </div>
        ))}
      </div>
      <h2>Repeat failures (last 90 days)</h2>
      <table className="tbl">
        <thead><tr><th>Machine</th><th>Alarm</th><th>Count</th><th>Tickets</th></tr></thead>
        <tbody>
          {data?.repeats.map((r) => <tr key={r.machine_id + r.alarm_code}><td>{r.machine_id}</td><td>{r.alarm_code}</td><td>{r.n}</td><td>{r.tickets.join(', ')}</td></tr>)}
        </tbody>
      </table>
    </div>
  );
}
