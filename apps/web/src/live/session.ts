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
export interface Bubble { id: number; who: 'worker' | 'agent' | 'system'; text: string; sources?: SourceRef[]; final?: boolean }

export interface AgentEvents {
  state: (s: AgentState) => void;
  bubbles: (b: Bubble[]) => void;
  pending: (p: PendingCard | null) => void;
  latency: (l: { last: number | null; p50: number | null; p95: number | null }) => void;
  info: (m: { remainingMinutes?: number; error?: string; sessionId?: string }) => void;
  toolActivity: (name: string | null) => void;
}

interface SessionResp { token: string; sessionId: string; model: string; remainingMinutes: number; idleTimeoutS: number; config: LiveConnectConfig }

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
  private session: Session | null = null;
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
    socket.emit('join', `session:${s.sessionId}`);
    this.on.info?.({ remainingMinutes: s.remainingMinutes, sessionId: s.sessionId });
    const ai = new GoogleGenAI({ apiKey: s.token, httpOptions: { apiVersion: 'v1alpha' } });
    this.session = await ai.live.connect({
      model: s.model,
      config: s.config, // also locked server-side in the token
      callbacks: {
        onopen: () => this.setState('listening'),
        onmessage: (m) => this.onMessage(m),
        onerror: (e) => this.on.info?.({ error: `Live error: ${(e as ErrorEvent).message ?? 'unknown'}` }),
        onclose: (e) => this.onClose(e),
      },
    });
  }

  async stop() {
    this.closing = true;
    clearInterval(this.heartbeatTimer);
    clearInterval(this.idleTimer);
    await this.heartbeat(true);
    this.session?.close();
    this.session = null;
    await this.mic.stop();
    await this.player?.close();
    this.player = null;
    this.setState('idle');
  }

  private onClose(e: CloseEvent) {
    if (this.closing) return;
    // Unexpected close (network, 10-minute connection limit): resume if we have a handle.
    if (this.resumeHandle && !this.reconnecting) void this.reconnect();
    else {
      this.on.info?.({ error: `Session closed${e.reason ? `: ${e.reason}` : ''}` });
      void this.stop();
    }
  }

  private async reconnect() {
    this.reconnecting = true;
    this.pushSystem('Reconnecting…');
    try {
      const old = this.session;
      await this.connect();
      old?.close();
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
    if (!this.session) return;
    this.latency.markUserVoice(rms);
    if (rms > 0.02) this.lastActivity = Date.now();
    this.session.sendRealtimeInput({ audio: { data: b64, mimeType: 'audio/pcm;rate=16000' } });
  }

  /** Push-to-talk press: barge in locally right away, then stream. */
  pttDown() {
    if (!this.session) return;
    if (this.player?.speaking) {
      this.player.flush();
      this.latency.markInterrupted();
    }
    this.mic.enabled = true;
    this.lastActivity = Date.now();
    this.setState('listening');
  }
  pttUp() {
    if (!this.session || !this.pushToTalk) return;
    this.mic.enabled = false;
    this.latency.markUserEnd();
    this.session.sendRealtimeInput({ audioStreamEnd: true });
    this.setState('thinking');
  }
  setPushToTalk(on: boolean) {
    this.pushToTalk = on;
    this.mic.enabled = !on && !!this.session;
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

  private async handleToolCalls(calls: Array<{ id?: string; name?: string; args?: Record<string, unknown> }>) {
    this.finishUserBubble();
    this.setState('thinking');
    const responses = await Promise.all(
      calls.map(async (fc) => {
        this.on.toolActivity?.(fc.name ?? null);
        const out = await runToolCall(this.sessionId!, fc.name!, fc.args ?? {});
        this.latency.addToolTime(out.roundTripMs);
        const r = out.result as any;
        if (fc.name === 'search_knowledge' && Array.isArray(r?.results)) this.turnSources.push(...r.results.slice(0, 3));
        if (fc.name === 'lookup_alarm' && r?.found) this.turnSources.unshift({ citation: r.citation, sourceType: 'manual', snippet: r.message, score: 1 });
        if (r?.pending_action_id) this.on.pending?.({ id: r.pending_action_id, summary: r.summary_spoken, tool: fc.name! });
        if ((fc.name === 'confirm_action' || fc.name === 'cancel_action') && out.ok) this.on.pending?.(null);
        if (this.curAgent && this.turnSources.length) this.curAgent.sources = [...this.turnSources];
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
    this.session?.sendRealtimeInput({ text: msg });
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
