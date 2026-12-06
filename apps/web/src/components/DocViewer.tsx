// Clickable citations: any source chip opens the full document, scrolled to the cited chunk, in a modal
// (a modal, not a new page, so a running voice session is not interrupted).
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '../api';

export interface DocTarget { docId?: string; chunkId?: number; citation?: string }
interface Chunk { id: number; section: string | null; page: number | null; citation: string; text: string; language: string | null; approved: boolean; doc_date: string | null }
interface Doc { id: string; type: string; title: string; machine_model: string | null; language: string | null; learned: boolean; total_chunks: number; chunks: Chunk[] }

const Ctx = createContext<(t: DocTarget) => void>(() => {});
export const useDocViewer = () => useContext(Ctx);

export function DocViewerProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<DocTarget | null>(null);
  return (
    <Ctx.Provider value={setTarget}>
      {children}
      {target && <DocModal target={target} onClose={() => setTarget(null)} />}
    </Ctx.Provider>
  );
}

function DocModal({ target, onClose }: { target: DocTarget; onClose: () => void }) {
  const [doc, setDoc] = useState<Doc | null>(null);
  const [focus, setFocus] = useState<number | undefined>(target.chunkId);
  const [err, setErr] = useState<string | null>(null);
  const focusRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        let { docId, chunkId } = target;
        if (!docId && target.citation) ({ docId, chunkId } = await api<{ docId: string; chunkId: number }>(`/api/kb/resolve?citation=${encodeURIComponent(target.citation)}`));
        const d = await api<Doc>(`/api/kb/doc/${encodeURIComponent(docId!)}${chunkId ? `?chunk=${chunkId}` : ''}`);
        if (live) { setDoc(d); setFocus(chunkId); }
      } catch (e: any) {
        if (live) setErr(e.status === 404 ? `Source "${target.citation ?? target.docId}" is not in the knowledge base.` : e.message);
      }
    })();
    return () => { live = false; };
  }, [target]);
  useEffect(() => { focusRef.current?.scrollIntoView({ block: 'center' }); }, [doc]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal doc" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <div className="muted">{doc ? `${doc.type.toUpperCase()} · ${doc.id}${doc.machine_model ? ` · ${doc.machine_model}` : ''}${doc.language ? ` · ${doc.language}` : ''}` : 'Loading source…'}</div>
            <b>{doc?.title ?? target.citation}</b>
            {doc?.learned && <span className="badge learned">learned from live work</span>}
          </div>
          <button className="btn small" onClick={onClose}>✕</button>
        </div>
        {err && <div className="error">{err}</div>}
        <div className="doc-body">
          {doc?.total_chunks && doc.total_chunks > doc.chunks.length ? <div className="muted">Showing {doc.chunks.length} of {doc.total_chunks} entries around the cited one.</div> : null}
          {doc?.chunks.map((c) => (
            <div key={c.id} ref={c.id === focus ? focusRef : undefined} className={`doc-chunk ${c.id === focus ? 'focus' : ''}`}>
              <div className="doc-cite">
                {c.citation}{c.section ? ` · ${c.section}` : ''}{c.doc_date ? ` · ${c.doc_date}` : ''}
                {!c.approved && <span className="badge warn">unverified</span>}
              </div>
              <div className="doc-text">{c.text}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
