import type { ClientEvents, ServerEvents } from '@saathi/shared';
import { io, type Socket } from 'socket.io-client';

const url = import.meta.env.DEV ? undefined : ((import.meta.env.VITE_API_BASE as string) || undefined);
export const socket: Socket<ServerEvents, ClientEvents> = url ? io(url) : io();
