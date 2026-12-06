export type Role = 'technician' | 'operator' | 'quality' | 'stores' | 'supervisor' | 'ehs';
export type Lang = 'auto' | 'hi' | 'ta' | 'kn' | 'mr' | 'en';

export interface SessionRequest {
  userId: string;
  machineId?: string;
  lang?: Lang;
  resumeHandle?: string;
  sessionId?: string; // pass when reconnecting, to keep the same session row
}

export interface SessionResponse {
  token: string;
  sessionId: string;
  model: string;
  expiresAt: string;
  remainingMinutes: number;
  idleTimeoutS: number;
}

export interface SourceRef {
  citation: string;
  sourceType: string;
  language?: string | null;
  date?: string | null;
  snippet: string;
  score: number;
  unverified?: boolean;
  /** For opening the source: kb.documents id and kb.chunks id. */
  docId?: string;
  chunkId?: number;
}

export interface ToolCallResult {
  ok: boolean;
  result?: unknown;
  error?: string;
  latencyMs: number;
}

export interface MachineInfo { id: string; name: string; model: string; line: string }
export interface UserInfo { id: string; name: string; role: Role; languages: string[] }
