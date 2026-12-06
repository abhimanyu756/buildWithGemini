import type { SourceRef } from './types.js';

// Socket.IO events, server -> clients. Every event carries the sessionId it belongs to.
export interface ServerEvents {
  session_started: (e: { sessionId: string; userId: string; userName: string; machineId?: string; at: string }) => void;
  session_ended: (e: { sessionId: string; at: string }) => void;
  transcript: (e: { sessionId: string; who: 'worker' | 'agent'; text: string; lang?: string; at: string }) => void;
  tool_call: (e: { sessionId: string; name: string; args: unknown; result: unknown; ok: boolean; latencyMs: number; sources?: SourceRef[]; at: string }) => void;
  pending_action: (e: { sessionId: string; id: string; tool: string; summary: string; expiresInS: number }) => void;
  action_committed: (e: { sessionId: string; id: string; tool: string; record: unknown }) => void;
  action_cancelled: (e: { sessionId: string; id: string }) => void;
  turn_metric: (e: { sessionId: string; voiceMs: number | null; toolMs: number | null; interrupted: boolean; at: string }) => void;
  usage: (e: { minutesToday: number; cap: number }) => void;
  notification: (e: { sessionId?: string; channel: string; to: string; text: string }) => void;
  /** A business record changed (dashboard action, voice commit, stock movement): refresh views. */
  record_updated: (e: { kind: string; id: string; action: string; by?: string; at: string }) => void;
  /** System event log line (also stored in ops.event_log). */
  log_event: (e: { id: number; at: string; level: string; category: string; message: string; sessionId?: string | null; userId?: string | null; ref?: string | null }) => void;
  photo: (e: { sessionId: string; id: string; machineId?: string | null; at: string }) => void;
}

// Client -> server.
export interface ClientEvents {
  join: (room: string) => void;
  transcript: (e: { sessionId: string; who: 'worker' | 'agent'; text: string; lang?: string }) => void;
}
