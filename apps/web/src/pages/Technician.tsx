import type { MachineInfo, UserInfo } from '@saathi/shared';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { Camera, type Shot } from '../components/Camera';
import { LatencyBar, LinkifiedText, SourceChip, StateRing } from '../components/ui';
import { LiveAgent, type AgentState, type Bubble, type PendingCard } from '../live/session';

const LANGS = [['auto', 'Auto'], ['hi', 'हिंदी / Hinglish'], ['ta', 'தமிழ்'], ['kn', 'ಕನ್ನಡ'], ['mr', 'मराठी'], ['en', 'English']] as const;
const pttDefault = String(import.meta.env.VITE_PTT_DEFAULT ?? 'true') === 'true';

export default function Technician() {
  const [machines, setMachines] = useState<MachineInfo[]>([]);
  const [users, setUsers] = useState<UserInfo[]>([]);
  const [machineId, setMachineId] = useState(() => localStorage.getItem('machineId') ?? 'M4');
  const [userId, setUserId] = useState(() => localStorage.getItem('userId') ?? 'U01');
  const [lang, setLang] = useState('auto');
  const [ptt, setPtt] = useState(pttDefault);
  const [noisy, setNoisy] = useState(true);
  const [state, setState] = useState<AgentState>('idle');
  const [bubbles, setBubbles] = useState<Bubble[]>([]);
  const [pending, setPending] = useState<PendingCard | null>(null);
  const [lat, setLat] = useState<{ last: number | null; p50: number | null; p95: number | null }>({ last: null, p50: null, p95: null });
  const [remaining, setRemaining] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tool, setTool] = useState<string | null>(null);
  const [level, setLevel] = useState(0);
  const [holding, setHolding] = useState(false);
  const [camera, setCamera] = useState<{ prompt: string | null } | null>(null);
  const agent = useRef<LiveAgent | null>(null);
  const feed = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api<MachineInfo[]>('/api/machines').then(setMachines).catch((e) => setError(e.message));
    api<UserInfo[]>('/api/users').then(setUsers).catch(() => {});
  }, []);
  useEffect(() => { localStorage.setItem('machineId', machineId); localStorage.setItem('userId', userId); }, [machineId, userId]);
  useEffect(() => { feed.current?.scrollTo({ top: feed.current.scrollHeight, behavior: 'smooth' }); }, [bubbles]);
  useEffect(() => {
    const t = setInterval(() => setLevel(agent.current?.micLevel ?? 0), 100);
    return () => clearInterval(t);
  }, []);
  useEffect(() => () => { void agent.current?.stop(); }, []);

  // Space bar = push-to-talk (desk testing).
  useEffect(() => {
    const down = (e: KeyboardEvent) => { if (e.code === 'Space' && !e.repeat && ptt && agent.current && (e.target as HTMLElement).tagName !== 'SELECT') { e.preventDefault(); agent.current.pttDown(); setHolding(true); } };
    const up = (e: KeyboardEvent) => { if (e.code === 'Space' && ptt && agent.current) { e.preventDefault(); agent.current.pttUp(); setHolding(false); } };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  }, [ptt]);

  async function start() {
    setError(null);
    const a = new LiveAgent({ userId, machineId, lang, noisy, pushToTalk: ptt }, {
      state: setState,
      bubbles: setBubbles,
      pending: setPending,
      latency: setLat,
      toolActivity: setTool,
      photoRequest: (what) => setCamera({ prompt: what || null }),
      info: (i) => {
        if (i.remainingMinutes !== undefined) setRemaining(i.remainingMinutes);
        if (i.error) setError(i.error);
      },
    });
    agent.current = a;
    try {
      await a.start();
    } catch (e: any) {
      setError(e?.data?.error === 'daily_cap_reached' ? 'Daily voice-minutes cap reached.' : e?.data?.error === 'gemini_not_configured' ? 'GEMINI_API_KEY is not set on the server.' : `Could not start: ${e.message}`);
      await a.stop().catch(() => {});
      agent.current = null;
      setState('idle');
    }
  }
  async function stop() {
    await agent.current?.stop();
    agent.current = null;
  }

  async function sendShot(shot: Shot, caption: string) {
    setCamera(null);
    try { await agent.current?.sendPhoto(shot, caption); } catch (e: any) { setError(`Photo not sent: ${e.message}`); }
  }

  const machine = machines.find((m) => m.id === machineId);
  const running = state !== 'idle' && state !== 'error';

  return (
    <div className="tech">
      <header className="tech-head">
        <div className="machine-title">
          {machine ? <><b>{machine.id}</b> · {machine.model} · {machine.line}</> : 'Select machine'}
        </div>
        <div className="pickers">
          <select value={machineId} onChange={(e) => setMachineId(e.target.value)} disabled={running}>
            {machines.map((m) => <option key={m.id} value={m.id}>{m.id} — {m.name}</option>)}
          </select>
          <select value={userId} onChange={(e) => setUserId(e.target.value)} disabled={running}>
            {users.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.role})</option>)}
          </select>
          <select value={lang} onChange={(e) => setLang(e.target.value)} disabled={running}>
            {LANGS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <label className="toggle"><input type="checkbox" checked={ptt} onChange={(e) => { setPtt(e.target.checked); agent.current?.setPushToTalk(e.target.checked); }} /> Push-to-talk</label>
          <label className="toggle"><input type="checkbox" checked={noisy} onChange={(e) => setNoisy(e.target.checked)} disabled={running} /> Noisy floor</label>
        </div>
      </header>

      <div className="status-row">
        <span className={`state-tag st-${state}`}>● {state}{tool ? ` · ${tool}` : ''}</span>
        <LatencyBar {...lat} />
        {remaining !== null && <span className="muted">{remaining.toFixed(1)} min left today</span>}
      </div>
      {error && <div className="error">{error}</div>}

      <div className="feed" ref={feed}>
        {bubbles.length === 0 && (
          <div className="hint">
            Tap the mic and speak in your language — e.g. <i>"Machine 4 pe E-217 alarm aa raha hai, spindle garam ho raha hai."</i>
            {ptt && <><br />Push-to-talk is on: hold the button (or Space) while speaking.</>}
          </div>
        )}
        {bubbles.map((b) => (
          <div key={b.id} className={`bubble ${b.who} ${b.final ? '' : 'live'}`}>
            {b.photo && <img className="bubble-photo" src={b.photo} alt={b.photoId} />}
            <div>{b.who === 'agent' ? <LinkifiedText text={b.text || '…'} model={machine?.model} /> : b.text || '…'}</div>
            {b.sources?.length ? (
              <div className="chips"><span className="chips-lbl">Sources</span>{dedupe(b.sources).map((s) => <SourceChip key={s.citation} s={s} />)}</div>
            ) : null}
          </div>
        ))}
      </div>

      {pending && (
        <div className="confirm-card">
          <div className="confirm-title">Confirm?</div>
          <div>{pending.summary}</div>
          <div className="confirm-btns">
            <button className="btn primary" onClick={() => agent.current?.pressPending(pending, 'confirm')}>Confirm</button>
            <button className="btn" onClick={() => agent.current?.pressPending(pending, 'cancel')}>Cancel</button>
          </div>
        </div>
      )}

      {camera && <Camera prompt={camera.prompt} onShot={sendShot} onClose={() => setCamera(null)} />}

      <div className="mic-zone">
        <StateRing state={state} level={level} />
        {!running ? (
          <button className="mic" onClick={start}>MIC</button>
        ) : ptt ? (
          <button
            className={`mic ${holding ? 'held' : ''}`}
            onPointerDown={(e) => { (e.target as HTMLElement).setPointerCapture(e.pointerId); agent.current?.pttDown(); setHolding(true); }}
            onPointerUp={() => { agent.current?.pttUp(); setHolding(false); }}
            onPointerCancel={() => { agent.current?.pttUp(); setHolding(false); }}
          >{holding ? 'TALK' : 'HOLD'}</button>
        ) : (
          <button className="mic live-on" disabled>LIVE</button>
        )}
        {running && (
          <div className="mic-actions">
            <button className="btn" onClick={() => setCamera({ prompt: null })}>📷 Photo</button>
            <button className="btn stop" onClick={stop}>End session</button>
          </div>
        )}
      </div>
    </div>
  );
}

function dedupe<T extends { citation: string }>(xs: T[]) {
  const seen = new Set<string>();
  return xs.filter((x) => (seen.has(x.citation) ? false : (seen.add(x.citation), true))).slice(0, 4);
}
