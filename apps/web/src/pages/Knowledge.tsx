// Knowledge base: what Saathi searches, how it is stored (pgvector + full text), and a search box to try it.
import type { SourceRef } from '@saathi/shared';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { useDocViewer } from '../components/DocViewer';
import { SourceChip, typeIcon } from '../components/ui';
import { socket } from '../realtime/socket';

const TYPE_LABEL: Record<string, string> = { manual: 'Machine manuals', ticket: 'Breakdown tickets', chat: 'Shift & voice chats', opl: 'One-point lessons', sop: 'SOPs (LOTO etc.)', spec: 'Quality specs', complaint: 'Customer complaints', fix: 'Captured fixes' };

export default function Knowledge() {
  const [stats, setStats] = useState<any>(null);
  const [docs, setDocs] = useState<any[]>([]);
  const [type, setType] = useState('');
  const [q, setQ] = useState('');
  const [res, setRes] = useState<{ results: SourceRef[]; confident: boolean; mode: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const open = useDocViewer();

  const load = () => {
    api('/api/kb/stats').then(setStats).catch(() => {});
    api<any[]>(`/api/kb/docs${type ? `?type=${type}` : ''}`).then(setDocs).catch(() => {});
  };
  useEffect(load, [type]);
  useEffect(() => {
    socket.emit('join', 'control-room');
    const on = (e: any) => e.category === 'knowledge' && load();
    socket.on('log_event', on);
    socket.on('record_updated', load);
    return () => { socket.off('log_event', on); socket.off('record_updated', load); };
  }, [type]);

  async function search(e: React.FormEvent) {
    e.preventDefault();
    if (q.trim().length < 2) return;
    setBusy(true);
    try { setRes(await api(`/api/kb/search?q=${encodeURIComponent(q)}`)); } finally { setBusy(false); }
  }

  const total = stats?.byType.reduce((a: any, x: any) => ({ docs: a.docs + x.documents, chunks: a.chunks + x.chunks, emb: a.emb + x.embedded, learned: a.learned + x.learned }), { docs: 0, chunks: 0, emb: 0, learned: 0 });
  return (
    <div className="dash">
      <div className="dash-head"><h2>Knowledge base</h2><span className="muted">Multi-source plant knowledge, searched by meaning and by keyword, in any language.</span></div>
      <div className="kpis">
        <div className="kpi accent"><b>{total?.docs ?? '—'}</b><span>documents</span></div>
        <div className="kpi"><b>{total?.chunks ?? '—'}</b><span>searchable chunks</span></div>
        <div className="kpi good"><b>{total?.emb ?? '—'}</b><span>with vector embeddings</span></div>
        <div className="kpi"><b>{stats?.alarmCodes ?? '—'}</b><span>alarm codes (table)</span></div>
        <div className="kpi warn"><b>{total?.learned ?? '—'}</b><span>learned from live work</span></div>
      </div>
      <div className="grid2">
        <div className="panel">
          <h3>Sources</h3>
          <table className="tbl hover"><thead><tr><th>Source</th><th>Docs</th><th>Chunks</th><th>Embedded</th><th>Learned</th></tr></thead><tbody>
            {stats?.byType.map((x: any) => (
              <tr key={x.type} className={type === x.type ? 'sel' : ''} onClick={() => setType(type === x.type ? '' : x.type)}>
                <td>{typeIcon(x.type)} {TYPE_LABEL[x.type] ?? x.type}</td><td>{x.documents}</td><td>{x.chunks}</td><td>{x.embedded}</td><td>{x.learned || ''}</td>
              </tr>))}
          </tbody></table>
          <div className="muted lang-row">Languages: {stats?.langs.map((l: any) => `${l.language} (${l.chunks})`).join(' · ')}</div>
          <h4>How it is stored and searched</h4>
          <ul className="explain">
            <li>Each document is split into chunks (a manual section, one ticket, one chat thread) and stored in Postgres <code>kb.chunks</code>.</li>
            <li>Every chunk gets a {stats?.embedding.dims ?? 768}-dimension vector from <code>{stats?.embedding.model}</code>, stored in a <b>pgvector</b> column with an <b>HNSW</b> index (cosine distance).</li>
            <li>The same chunks also have a Postgres full-text index (GIN), so exact codes like E-217 or 6205-2RS always match.</li>
            <li>A question runs both searches (in English and in the worker's own words), merges them with reciprocal rank fusion, boosts this machine's history and approved fixes, and drops weak matches.</li>
            <li>New work orders, closed tickets, captured fixes and finished voice chats are added automatically. Chats and unreviewed fixes are marked <span className="badge warn">unverified</span>.</li>
          </ul>
        </div>
        <div className="panel">
          <h3>Try a search</h3>
          <form className="filters" onSubmit={search}>
            <input className="input" placeholder='e.g. "spindle garam ho raha hai E-217" or "belt tension"' value={q} onChange={(e) => setQ(e.target.value)} />
            <button className="btn primary" disabled={busy}>{busy ? 'Searching…' : 'Search'}</button>
          </form>
          {res && (
            <div>
              <div className="muted">{res.results.length} results · mode {res.mode} · {res.confident ? 'confident' : 'not confident (Saathi would offer to escalate)'}</div>
              {res.results.map((r, i) => (
                <div key={i} className="card-row clickable" onClick={() => open({ docId: r.docId, chunkId: r.chunkId, citation: r.citation })}>
                  <div><SourceChip s={r} /> <span className="muted">score {r.score}</span></div>
                  <div className="snip">{r.snippet}</div>
                </div>))}
            </div>
          )}
          <h3>Documents {type && <span className="badge">{type} <a href="#" onClick={(e) => { e.preventDefault(); setType(''); }}>✕</a></span>}</h3>
          <div className="scroll-box tall">
            {docs.map((x) => (
              <div key={x.id} className="row clickable" onClick={() => open({ docId: x.id })}>
                {typeIcon(x.type)} <b>{x.id}</b> · {x.title} <span className="muted">· {x.chunks} chunk{x.chunks === 1 ? '' : 's'}{x.language ? ` · ${x.language}` : ''}</span>
                {x.learned && <span className="badge learned">learned</span>}{x.approved === false && <span className="badge warn">unverified</span>}
              </div>))}
          </div>
        </div>
      </div>
    </div>
  );
}
