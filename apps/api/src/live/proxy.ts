// Gemini Live proxy (Vertex AI mode): browser <-ws-> this server <-> Gemini Live.
// Vertex has no ephemeral tokens, so the browser gets a one-time ticket from POST /api/session instead.
// Tool calls are executed here (no browser round trip) and mirrored to the browser for captions/cards.
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import type { LiveConnectConfig, LiveServerMessage, Session } from '@google/genai';
import type { Role } from '@saathi/shared';
import { WebSocketServer, type WebSocket } from 'ws';
import { env } from '../config.js';
import { pool } from '../db/client.js';
import { genaiLive } from '../lib/gemini.js';
import { log } from '../lib/log.js';
import { emitFor } from '../realtime/events.js';
import { logEvent } from '../systems/eventlog.js';
import { indexSession } from '../systems/knowledge.js';
import { runTool } from '../tools/run.js';

interface Ticket { sessionId: string; userId: string; role: Role; config: LiveConnectConfig; expires: number }
const tickets = new Map<string, Ticket>();

/** One-time ticket, valid 60 s (same contract as an ephemeral token's newSessionExpireTime). */
export function issueTicket(t: Omit<Ticket, 'expires'>): string {
  const id = randomBytes(24).toString('base64url');
  tickets.set(id, { ...t, expires: Date.now() + 60_000 });
  for (const [k, v] of tickets) if (v.expires < Date.now()) tickets.delete(k);
  return id;
}

// Browser -> proxy messages.
type ClientMsg = { type: 'audio'; data: string } | { type: 'audioEnd' } | { type: 'text'; text: string } | { type: 'image'; data: string; mime?: string };

export function attachLiveProxy(http: HttpServer) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 << 20 }); // photos are sent as one message
  http.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname !== '/live') return; // socket.io handles its own path
    const t = tickets.get(url.searchParams.get('ticket') ?? '');
    if (!t || t.expires < Date.now()) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    tickets.delete(url.searchParams.get('ticket')!);
    wss.handleUpgrade(req, socket, head, (ws) => void bridge(ws, t));
  });
}

async function bridge(ws: WebSocket, t: Ticket) {
  const ctx = { sessionId: t.sessionId, userId: t.userId, role: t.role, emit: emitFor(t.sessionId) };
  const send = (m: unknown) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(m));
  let upstream: Session | null = null;
  let handle: string | null = (t.config.sessionResumption as { handle?: string } | undefined)?.handle ?? null;
  let closed = false;
  let swapping = false;
  const cancelled = new Set<string>();
  // Generation counter: only the newest upstream connection's messages are relayed.
  let gen = 0;

  const connect = async (resumeHandle: string | null): Promise<Session> => {
    const my = ++gen;
    return genaiLive().live.connect({
      model: env.GEMINI_LIVE_MODEL,
      config: { ...t.config, sessionResumption: resumeHandle ? { handle: resumeHandle } : {} },
      callbacks: {
        onmessage: (m) => { if (my === gen) onUpstream(m); },
        onerror: (e) => {
          log.warn({ err: (e as ErrorEvent).message, sessionId: t.sessionId }, 'live upstream error');
          void logEvent({ level: 'error', category: 'voice', message: `Gemini Live error: ${(e as ErrorEvent).message ?? 'unknown'}`, sessionId: t.sessionId, userId: t.userId });
        },
        onclose: (e) => {
          if (closed || my !== gen) return;
          // Unexpected upstream close: resume if we can, else tell the browser.
          if (handle) void swap('upstream closed');
          else {
            send({ type: 'error', message: `Live session closed (${e.code}${e.reason ? ': ' + e.reason : ''})` });
            ws.close(1011, 'upstream closed');
          }
        },
      },
    });
  };

  const swap = async (why: string) => {
    if (swapping || closed) return;
    swapping = true;
    send({ type: 'reconnecting', reason: why });
    void logEvent({ level: 'warn', category: 'voice', message: `Live connection rotating (${why}); resuming ${handle ? 'with' : 'without'} session handle`, sessionId: t.sessionId, userId: t.userId });
    try {
      const old = upstream;
      upstream = await connect(handle);
      old?.close();
      send({ type: 'ready', resumed: true });
    } catch (e) {
      send({ type: 'error', message: `Resume failed: ${(e as Error).message}` });
      ws.close(1011, 'resume failed');
    } finally {
      swapping = false;
    }
  };

  const onUpstream = (m: LiveServerMessage) => {
    if (m.sessionResumptionUpdate?.resumable && m.sessionResumptionUpdate.newHandle) {
      handle = m.sessionResumptionUpdate.newHandle;
      pool.query('UPDATE ops.sessions SET resume_handle = $2 WHERE id = $1', [t.sessionId, handle]).catch(() => {});
    }
    if (m.goAway) void swap('goAway');
    m.toolCallCancellation?.ids?.forEach((id) => cancelled.add(id));
    if (m.toolCall?.functionCalls?.length) void runCalls(m.toolCall.functionCalls);
    if (m.serverContent) send({ type: 'server', msg: { serverContent: m.serverContent } });
    if (m.setupComplete && !swapping) send({ type: 'ready' });
    if (m.usageMetadata) log.debug({ sessionId: t.sessionId, usage: m.usageMetadata }, 'live usage');
  };

  const runCalls = async (calls: NonNullable<LiveServerMessage['toolCall']>['functionCalls'] & {}) => {
    const responses = await Promise.all(
      calls.map(async (fc) => {
        send({ type: 'tool', id: fc.id, name: fc.name });
        const out = await runTool(fc.name!, fc.args ?? {}, ctx);
        send({ type: 'tool_result', id: fc.id, name: fc.name, args: fc.args, ok: out.ok, result: out.result, latencyMs: out.latencyMs });
        const r = out.result as Record<string, unknown>;
        return { id: fc.id, name: fc.name, response: r && typeof r === 'object' && !Array.isArray(r) ? r : { output: r } };
      }),
    );
    const live = responses.filter((r) => !r.id || !cancelled.has(r.id));
    if (live.length && upstream) upstream.sendToolResponse({ functionResponses: live });
  };

  ws.on('message', (raw) => {
    if (!upstream) return;
    let m: ClientMsg;
    try { m = JSON.parse(String(raw)); } catch { return; }
    if (m.type === 'audio' && typeof m.data === 'string') upstream.sendRealtimeInput({ audio: { data: m.data, mimeType: 'audio/pcm;rate=16000' } });
    else if (m.type === 'audioEnd') upstream.sendRealtimeInput({ audioStreamEnd: true });
    else if (m.type === 'text' && typeof m.text === 'string') upstream.sendRealtimeInput({ text: m.text.slice(0, 2000) });
    else if (m.type === 'image' && typeof m.data === 'string') upstream.sendRealtimeInput({ video: { data: m.data, mimeType: m.mime ?? 'image/jpeg' } });
  });
  ws.on('close', () => {
    closed = true;
    upstream?.close();
    upstream = null;
    // Tab closed without a clean "end session": still index what was said (idempotent).
    setTimeout(() => void indexSession(t.sessionId).catch(() => {}), 5000);
  });

  try {
    upstream = await connect(handle);
  } catch (e) {
    log.error({ err: (e as Error).message }, 'live upstream connect failed');
    void logEvent({ level: 'error', category: 'voice', message: `Could not connect to Gemini Live: ${(e as Error).message}`, sessionId: t.sessionId, userId: t.userId });
    send({ type: 'error', message: `Could not connect to Gemini Live: ${(e as Error).message}` });
    ws.close(1011, 'connect failed');
  }
}
