import type { ClientEvents, ServerEvents } from '@saathi/shared';
import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import type { Emit } from '../tools/registry.js';

let io: Server<ClientEvents, ServerEvents> | null = null;

export function initRealtime(http: HttpServer, corsOrigin: string | string[]) {
  io = new Server<ClientEvents, ServerEvents>(http, { cors: { origin: corsOrigin }, destroyUpgrade: false }); // /live upgrades are handled by the Live proxy
  io.on('connection', (s) => {
    s.on('join', (room) => {
      if (room === 'control-room' || /^session:[0-9a-f-]{36}$/.test(room)) s.join(room);
    });
    // Captions from the technician app, re-broadcast to the control room.
    s.on('transcript', (e) => {
      if (!e?.sessionId || typeof e.text !== 'string') return;
      emitFor(e.sessionId)('transcript', { ...e, text: e.text.slice(0, 2000), at: new Date().toISOString() });
    });
  });
  return io;
}

/** Emitter scoped to one session: goes to that session's room and the control room. */
export function emitFor(sessionId: string): Emit {
  return (event, payload) => {
    io?.to(['control-room', `session:${sessionId}`]).emit(event, ...([payload] as any));
  };
}
export function emitGlobal(): Emit {
  return (event, payload) => {
    io?.to('control-room').emit(event, ...([payload] as any));
  };
}
