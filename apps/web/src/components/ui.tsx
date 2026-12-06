import type { SourceRef } from '@saathi/shared';
import { useDocViewer } from './DocViewer';

const TYPE_ICON: Record<string, string> = { manual: '📘', ticket: '🎫', chat: '💬', opl: '📌', sop: '🛡️', spec: '📐', complaint: '⚠️', fix: '🛠️' };

export const typeIcon = (t: string) => TYPE_ICON[t] ?? '•';

/** A cited source. Click to open the document at the cited passage. */
export function SourceChip({ s }: { s: SourceRef }) {
  const open = useDocViewer();
  return (
    <button type="button" className={`chip ${s.unverified ? 'chip-warn' : ''}`} title={`${s.snippet}\n\nClick to open the source`}
      onClick={() => open({ docId: s.docId, chunkId: s.chunkId, citation: s.citation })}>
      {TYPE_ICON[s.sourceType] ?? '•'} {s.citation}
      {s.language && s.language !== 'en' ? <em className="lang">{s.language}</em> : null}
      {s.unverified ? <em className="lang">unverified</em> : null}
    </button>
  );
}

/** Any citation-like text (e.g. "Ticket #4521", "Manual HMC-500 §7.3") as a link to the source. */
export function CiteLink({ citation, docId, children }: { citation?: string; docId?: string; children?: React.ReactNode }) {
  const open = useDocViewer();
  return <a className="cite-link" href="#" onClick={(e) => { e.preventDefault(); open({ citation, docId }); }}>{children ?? citation ?? docId}</a>;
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

// Spoken citations in the agent's caption ("ticket 4521", "manual section 7.3", "WO-1043", "OPL-002") become links.
const CITE_RE = /\b(?:ticket|टिकट)\s*(?:no\.?|number|नंबर)?\s*#?\s*(\d{4})\b|\b(WO-\d{4})\b|(?:manual\s*(?:ka|ke|ki|mein|में)?\s*)?(?:section|सेक्शन|§)\s*(\d+(?:\.\d+)?)|\b(OPL)[-\s]?0*(\d{1,3})\b|\b(CC-\d{4})\b/gi;

export function LinkifiedText({ text, model }: { text: string; model?: string }) {
  const out: React.ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(CITE_RE)) {
    const [whole, ticket, wo, section, opl, oplNo, cc] = m;
    const citation = ticket ? `Ticket #${ticket}` : wo ? `Ticket ${wo}` : section ? (model ? `Manual ${model} §${section}` : null) : opl ? `OPL-${oplNo.padStart(3, '0')}` : cc ? `Complaint ${cc}` : null;
    if (!citation) continue;
    out.push(text.slice(last, m.index));
    out.push(<CiteLink key={m.index} citation={citation}>{whole}</CiteLink>);
    last = m.index! + whole.length;
  }
  out.push(text.slice(last));
  return <>{out}</>;
}
