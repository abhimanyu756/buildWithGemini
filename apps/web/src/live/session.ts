// Gemini Live session in the browser (ephemeral token), with tool routing, barge-in, resumption and cost guardrails.
import { FunctionResponseScheduling, GoogleGenAI, type LiveConnectConfig, type LiveServerMessage, type Session } from '@google/genai';
import type { SourceRef } from '@saathi/shared';
import { api } from '../api';
import { socket } from '../realtime/socket';
import { runToolCall } from '../tools/router';
import { LatencyTracker } from './latency';
import { Mic } from './mic';
import { Player } from './player';

export type AgentState = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking' | 'error';
export interface PendingCard { id: string; summary: string; tool: string }
export interface Bubble { id: number; who: 'worker' | 'agent' | 'system'; text: string; sources?: SourceRef[]; final?: boolean; photo?: string; photoId?: string }

export interface AgentEvents {
  state: (s: AgentState) => void;
  bubbles: (b: Bubble[]) => void;
  pending: (p: PendingCard | null) => void;
  latency: (l: { last: number | null; p50: number | null; p95: number | null }) => void;
  info: (m: { remainingMinutes?: number; error?: string; sessionId?: string }) => void;
  toolActivity: (name: string | null) => void;
  /** The agent asked to see something (request_photo tool). */
  photoRequest: (what: string) => void;
}

interface SessionResp { mode: 'direct' | 'proxy'; token: string; sessionId: string; model: string; remainingMinutes: number; idleTimeoutS: number; config?: LiveConnectConfig }

/** What the agent needs from a Live connection, whichever way it is made. */
interface Transport {
  audio(b64: string): void;
  audioEnd(): void;
  text(t: string): void;
  image(b64: string, mime: string): void;
  close(): void;
}

function proxyUrl(ticket: string) {
  const base = import.meta.env.DEV ? '' : ((import.meta.env.VITE_API_BASE as string) || '');
  const u = new URL(base || window.location.origin);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.pathname = '/live';
  u.search = `ticket=${encodeURIComponent(ticket)}`;
  return u.toString();
}

let bubbleSeq = 0;

/** Rough language tag for captions / control room. */
export function detectLang(t: string): string {
  if (/[஀-௿]/.test(t)) return 'TA';
  if (/[ಀ-೿]/.test(t)) return 'KN';
  if (/[ऀ-ॿ]/.test(t)) return /\b(ahe|nahi ka|kay)\b/i.test(t) ? 'MR' : 'HI';
  if (/\b(hai|kya|nahi|karo|kar|raha|mein|haan|bana|ruko|kiya|tha|aur|ka|ke|ki)\b/i.test(t)) return 'HI-EN';
  if (/\b(irukku|pannu|anna|enna|illa|aamaa|romba|venum)\b/i.test(t)) return 'TA-EN';
  return 'EN';
}

export class LiveAgent {
  private session: Session | null = null; // direct mode only
  private transport: Transport | null = null;
  private mode: 'direct' | 'proxy' = 'direct';
  private mic = new Mic((c) => this.onMicChunk(c.base64, c.rms));
  private player: Player | null = null;
  private latency = new LatencyTracker((t) => this.reportTurn(t));
  private bubbles: Bubble[] = [];
  private curUser: Bubble | null = null;
  private curAgent: Bubble | null = null;
  private turnSources: SourceRef[] = [];
  private resumeHandle: string | null = null;
  private sessionId: string | null = null;
  private cancelledCalls = new Set<string>();
  private heartbeatTimer: number | undefined;
  private idleTimer: number | undefined;
  private lastBeat = 0;
  private lastActivity = 0;
  private idleTimeoutS = 90;
  private closing = false;
  private reconnecting = false;
  private _state: AgentState = 'idle';
  pushToTalk: boolean;

  constructor(private opts: { userId: string; machineId: string; lang: string; noisy: boolean; pushToTalk: boolean }, private on: Partial<AgentEvents>) {
    this.pushToTalk = opts.pushToTalk;
  }

  get state() { return this._state; }
  private setState(s: AgentState) {
    this._state = s;
    this.on.state?.(s);
  }

  // ------------------------------------------------------------------ lifecycle
  async start() {
    this.closing = false;
    this.setState('connecting');
    this.player = new Player();
    await this.player.resume();
    this.player.onIdle = () => { if (this._state === 'speaking') this.setState('listening'); };
    await this.mic.start();
    await this.connect();
    this.mic.enabled = !this.pushToTalk;
    this.lastBeat = this.lastActivity = Date.now();
    this.heartbeatTimer = window.setInterval(() => this.heartbeat(false), 30_000);
    this.idleTimer = window.setInterval(() => this.checkIdle(), 5_000);
  }

  private async connect() {
    const s = await api<SessionResp>('/api/session', {
      userId: this.opts.userId, machineId: this.opts.machineId, lang: this.opts.lang, noisy: this.opts.noisy,
      ...(this.sessionId ? { sessionId: this.sessionId } : {}), ...(this.resumeHandle ? { resumeHandle: this.resumeHandle } : {}),
    });
    this.sessionId = s.sessionId;
    this.idleTimeoutS = s.idleTimeoutS;
    this.mode = s.mode;
    socket.emit('join', `session:${s.sessionId}`);
    this.on.info?.({ remainingMinutes: s.remainingMinutes, sessionId: s.sessionId });
    if (s.mode === 'proxy') await this.connectProxy(s.token);
    else await this.connectDirect(s);
  }

  /** Gemini Developer API: browser -> Gemini Live directly with an ephemeral token. */
  private async connectDirect(s: SessionResp) {
    const ai = new GoogleGenAI({ apiKey: s.token, httpOptions: { apiVersion: 'v1alpha' } });
    const session = await ai.live.connect({
      model: s.model,
      config: s.config, // also locked server-side in the token
      callbacks: {
        onopen: () => this.setState('listening'),
        onmessage: (m) => this.onMessage(m),
        onerror: (e) => this.on.info?.({ error: `Live error: ${(e as ErrorEvent).message ?? 'unknown'}` }),
        onclose: (e) => { if (this.session === session) this.onClose(e.reason); },
      },
    });
    this.session = session;
    this.transport = {
      audio: (data) => session.sendRealtimeInput({ audio: { data, mimeType: 'audio/pcm;rate=16000' } }),
      audioEnd: () => session.sendRealtimeInput({ audioStreamEnd: true }),
      text: (text) => session.sendRealtimeInput({ text }),
      image: (data, mimeType) => session.sendRealtimeInput({ video: { data, mimeType } }),
      close: () => session.close(),
    };
  }

  /** Vertex AI: browser -> our /live proxy (one-time ticket) -> Gemini Live. Tools run on the server. */
  private connectProxy(ticket: string) {
    return new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(proxyUrl(ticket));
      let ready = false;
      ws.onmessage = (ev) => {
        const m = JSON.parse(ev.data as string);
        switch (m.type) {
          case 'ready':
            if (!ready) { ready = true; resolve(); }
            if (m.resumed) this.pushSystem('Reconnected');
            this.setState('listening');
            break;
          case 'server': this.onMessage(m.msg as LiveServerMessage); break;
          case 'tool':
            this.finishUserBubble();
            this.setState('thinking');
            this.on.toolActivity?.(m.name);
            break;
          case 'tool_result':
            this.applyToolResult(m.name, m.ok, m.result, m.latencyMs);
            this.on.toolActivity?.(null);
            break;
          case 'reconnecting': this.pushSystem('Reconnecting…'); break;
          case 'error':
            this.on.info?.({ error: m.message });
            if (!ready) reject(new Error(m.message));
            break;
        }
      };
      ws.onerror = () => { if (!ready) reject(new Error('Could not reach the Live proxy')); };
      ws.onclose = (e) => {
        if (!ready) { reject(new Error(e.reason || 'Live proxy closed')); return; }
        if (this.transport === t) this.onClose(e.reason);
      };
      const sendJson = (o: unknown) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(o)); };
      const t: Transport = {
        audio: (data) => sendJson({ type: 'audio', data }),
        audioEnd: () => sendJson({ type: 'audioEnd' }),
        text: (text) => sendJson({ type: 'text', text }),
        image: (data, mime) => sendJson({ type: 'image', data, mime }),
        close: () => ws.close(1000),
      };
      this.transport = t;
    });
  }

  async stop() {
    this.closing = true;
    clearInterval(this.heartbeatTimer);
    clearInterval(this.idleTimer);
    await this.heartbeat(true);
    const t = this.transport;
    this.transport = null;
    this.session = null;
    t?.close();
    await this.mic.stop();
    await this.player?.close();
    this.player = null;
    this.setState('idle');
  }

  private onClose(reason?: string) {
    if (this.closing) return;
    // Unexpected close (network, 10-minute connection limit): resume. In proxy mode the server keeps the handle.
    if ((this.resumeHandle || this.mode === 'proxy') && !this.reconnecting) void this.reconnect();
    else {
      this.on.info?.({ error: `Session closed${reason ? `: ${reason}` : ''}` });
      void this.stop();
    }
  }

  private async reconnect() {
    this.reconnecting = true;
    this.pushSystem('Reconnecting…');
    try {
      const old = this.transport;
      this.transport = null;
      this.session = null;
      old?.close();
      await this.connect();
    } catch (err) {
      this.on.info?.({ error: `Reconnect failed: ${(err as Error).message}` });
      await this.stop();
    } finally {
      this.reconnecting = false;
    }
  }

  private async heartbeat(ended: boolean) {
    if (!this.sessionId) return;
    const now = Date.now();
    const seconds = Math.min(60, (now - this.lastBeat) / 1000);
    this.lastBeat = now;
    try {
      const r = await api<{ minutesToday: number; cap: number; stop: boolean }>('/api/usage/heartbeat', { sessionId: this.sessionId, seconds, ended });
      this.on.info?.({ remainingMinutes: Math.max(0, r.cap - r.minutesToday) });
      if (r.stop && !ended) {
        this.pushSystem('Daily voice minutes cap reached. Session closed.');
        await this.stop();
      }
    } catch { /* non-fatal */ }
  }

  private checkIdle() {
    if (this.player?.speaking) this.lastActivity = Date.now();
    if (Date.now() - this.lastActivity > this.idleTimeoutS * 1000) {
      this.pushSystem(`No speech for ${this.idleTimeoutS} s — session closed to save cost. Tap the mic to start again.`);
      void this.stop();
    }
  }

  // ------------------------------------------------------------------ audio in
  private onMicChunk(b64: string, rms: number) {
    if (!this.transport) return;
    this.latency.markUserVoice(rms);
    if (rms > 0.02) this.lastActivity = Date.now();
    this.transport.audio(b64);
  }

  /** Push-to-talk press: barge in locally right away, then stream. */
  pttDown() {
    if (!this.transport) return;
    if (this.player?.speaking) {
      this.player.flush();
      this.latency.markInterrupted();
    }
    this.mic.enabled = true;
    this.lastActivity = Date.now();
    this.setState('listening');
  }
  pttUp() {
    if (!this.transport || !this.pushToTalk) return;
    this.mic.enabled = false;
    this.latency.markUserEnd();
    this.transport.audioEnd();
    this.setState('thinking');
  }
  setPushToTalk(on: boolean) {
    this.pushToTalk = on;
    this.mic.enabled = !on && !!this.transport;
  }
  get micLevel() { return this.mic.level; }

  // ------------------------------------------------------------------ server messages
  private onMessage(m: LiveServerMessage) {
    const sc = m.serverContent;
    if (m.sessionResumptionUpdate?.resumable && m.sessionResumptionUpdate.newHandle) {
      this.resumeHandle = m.sessionResumptionUpdate.newHandle;
    }
    if (m.goAway) void this.reconnect(); // connection is about to end; move to a fresh one with the handle
    if (m.toolCallCancellation?.ids) m.toolCallCancellation.ids.forEach((id) => this.cancelledCalls.add(id));
    if (m.toolCall?.functionCalls?.length) void this.handleToolCalls(m.toolCall.functionCalls);

    if (!sc) return;
    if (sc.interrupted) {
      this.player?.flush();
      this.latency.markInterrupted();
      this.finishAgentBubble();
      this.pushSystem('⏸ interrupted');
      this.setState('listening');
    }
    if (sc.inputTranscription?.text) {
      this.lastActivity = Date.now();
      if (!this.curUser) {
        this.finishAgentBubble();
        this.curUser = this.push({ who: 'worker', text: '' });
      }
      this.curUser.text += sc.inputTranscription.text;
      this.emitBubbles();
    }
    for (const p of sc.modelTurn?.parts ?? []) {
      if (p.inlineData?.data && p.inlineData.mimeType?.startsWith('audio/')) {
        const v = this.latency.markModelAudio();
        if (v !== null) this.on.latency?.(this.latency.stats());
        this.finishUserBubble();
        this.player?.enqueue(p.inlineData.data);
        if (this._state !== 'speaking') this.setState('speaking');
      }
    }
    if (sc.outputTranscription?.text) {
      this.finishUserBubble();
      if (!this.curAgent) this.curAgent = this.push({ who: 'agent', text: '', sources: this.turnSources.length ? [...this.turnSources] : undefined });
      this.curAgent.text += sc.outputTranscription.text;
      this.emitBubbles();
    }
    if (sc.turnComplete) {
      this.finishUserBubble();
      this.finishAgentBubble();
      this.latency.turnComplete();
      this.turnSources = [];
      if (!this.player?.speaking) this.setState('listening');
    }
  }

  /** Direct mode only: the browser runs the model's function calls against the API tool gateway. */
  private async handleToolCalls(calls: Array<{ id?: string; name?: string; args?: Record<string, unknown> }>) {
    this.finishUserBubble();
    this.setState('thinking');
    const responses = await Promise.all(
      calls.map(async (fc) => {
        this.on.toolActivity?.(fc.name ?? null);
        const out = await runToolCall(this.sessionId!, fc.name!, fc.args ?? {});
        this.applyToolResult(fc.name!, out.ok, out.result, out.roundTripMs);
        const r = out.result as any;
        return { id: fc.id, name: fc.name, response: r && typeof r === 'object' && !Array.isArray(r) ? r : { output: r } };
      }),
    );
    this.on.toolActivity?.(null);
    const live = responses.filter((r) => !r.id || !this.cancelledCalls.has(r.id));
    if (!live.length || !this.session) return;
    this.session.sendToolResponse({
      functionResponses: live.map((r) => ({
        ...r,
        // Async (non-blocking) calls: deliver when the model is idle rather than cutting its sentence.
        ...(r.name === 'confirm_action' || r.name === 'cancel_action' ? {} : { scheduling: FunctionResponseScheduling.WHEN_IDLE }),
      })),
    });
  }

  /** UI side effects of a tool result (both modes): source chips, confirm card, latency. */
  private applyToolResult(name: string, ok: boolean, result: unknown, ms: number) {
    this.latency.addToolTime(ms);
    const r = result as any;
    if (name === 'search_knowledge' && Array.isArray(r?.results)) this.turnSources.push(...r.results.slice(0, 3));
    if (name === 'lookup_alarm' && r?.found) this.turnSources.unshift({ citation: r.citation, sourceType: 'manual', snippet: r.message, score: 1 });
    if (name === 'request_photo' && ok) this.on.photoRequest?.(String(r?.what ?? ''));
    if (r?.pending_action_id) this.on.pending?.({ id: r.pending_action_id, summary: r.summary_spoken, tool: name });
    if ((name === 'confirm_action' || name === 'cancel_action') && ok) this.on.pending?.(null);
    if (this.curAgent && this.turnSources.length) this.curAgent.sources = [...this.turnSources];
  }

  /** Confirm/Cancel buttons on the card: act via the API, then tell the model so it stays in sync. */
  async pressPending(card: PendingCard, decision: 'confirm' | 'cancel') {
    if (!this.sessionId) return;
    const out = await runToolCall(this.sessionId, decision === 'confirm' ? 'confirm_action' : 'cancel_action', { pending_action_id: card.id });
    const r = out.result as any;
    this.on.pending?.(null);
    const msg = decision === 'confirm'
      ? r?.ok ? `(User pressed the Confirm button. The action was committed: ${JSON.stringify(r.record)}. Tell them the new id in their language.)`
        : `(User pressed Confirm but it failed: ${r?.reason}. Tell them.)`
      : '(User pressed the Cancel button. The action was cancelled. Acknowledge briefly.)';
    this.transport?.text(msg);
  }

  /** Photo from the camera: stored on the server (linked to this session), then shown to the model. */
  async sendPhoto(shot: { base64: string; mime: string; dataUrl: string }, caption: string) {
    if (!this.sessionId || !this.transport) throw new Error('Start a voice session first');
    const { id } = await api<{ id: string }>('/api/photos', { sessionId: this.sessionId, data: shot.base64, mime: shot.mime, caption: caption || undefined });
    this.finishAgentBubble();
    this.push({ who: 'worker', text: caption || `Photo ${id}`, photo: shot.dataUrl, photoId: id, final: true });
    socket.emit('transcript', { sessionId: this.sessionId, who: 'worker', text: `[photo ${id}]${caption ? ' ' + caption : ''}` });
    this.lastActivity = Date.now();
    this.transport.image(shot.base64, shot.mime);
    this.transport.text(`(User took photo ${id}${caption ? ` with the note "${caption}"` : ''}. Look at the image, say briefly what you see that matters, and continue in their language.)`);
    this.latency.markUserEnd();
    this.setState('thinking');
    return id;
  }

  // ------------------------------------------------------------------ captions
  private push(b: Omit<Bubble, 'id'>): Bubble {
    const nb = { ...b, id: ++bubbleSeq };
    this.bubbles = [...this.bubbles.slice(-40), nb];
    this.emitBubbles();
    return nb;
  }
  private pushSystem(text: string) {
    this.push({ who: 'system', text, final: true });
  }
  private emitBubbles() {
    this.on.bubbles?.(this.bubbles.map((b) => ({ ...b })));
  }
  private finishUserBubble() {
    if (!this.curUser) return;
    this.curUser.final = true;
    if (this.curUser.text.trim()) socket.emit('transcript', { sessionId: this.sessionId!, who: 'worker', text: this.curUser.text.trim(), lang: detectLang(this.curUser.text) });
    this.curUser = null;
    this.emitBubbles();
  }
  private finishAgentBubble() {
    if (!this.curAgent) return;
    this.curAgent.final = true;
    if (this.curAgent.text.trim()) socket.emit('transcript', { sessionId: this.sessionId!, who: 'agent', text: this.curAgent.text.trim(), lang: detectLang(this.curAgent.text) });
    this.curAgent = null;
    this.emitBubbles();
  }

  private reportTurn(t: { turnNo: number; voiceMs: number | null; toolMs: number | null; interrupted: boolean }) {
    if (!this.sessionId) return;
    const lastUser = [...this.bubbles].reverse().find((b) => b.who === 'worker');
    api('/api/metrics/turn', { sessionId: this.sessionId, ...t, lang: lastUser ? detectLang(lastUser.text) : undefined }).catch(() => {});
  }
}
