import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { env } from './config.js';
import { pool } from './db/client.js';
import { adminRouter } from './routes/admin.js';
import { kbRouter } from './routes/kb.js';
import { logsRouter } from './routes/logs.js';
import { photosRouter } from './routes/photos.js';
import { ticketsRouter } from './routes/tickets.js';
import { sessionRouter } from './routes/session.js';
import { toolsRouter } from './routes/tools.js';

export function createApp() {
  const app = express();
  app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
  app.use(cors({ origin: env.CORS_ORIGIN.split(',') }));
  app.use('/api/photos', express.json({ limit: '4mb' })); // camera photos; everything else stays small
  app.use(express.json({ limit: '256kb' }));

  // /healthz locally; /api/health on Cloud Run, whose front end reserves /healthz.
  app.get(['/healthz', '/api/health'], async (_req, res) => {
    await pool.query('SELECT 1');
    res.json({ ok: true, model: env.GEMINI_LIVE_MODEL, backend: env.GOOGLE_GENAI_USE_VERTEXAI ? 'vertex' : env.GEMINI_API_KEY ? 'gemini-api' : 'none' });
  });
  app.use('/api', sessionRouter, toolsRouter, adminRouter, ticketsRouter, logsRouter, kbRouter, photosRouter);

  // Production: serve the built web app from the same origin (single Cloud Run service).
  const web = fileURLToPath(new URL('../../web/dist/', import.meta.url));
  if (existsSync(web)) {
    app.use(express.static(web));
    app.get(/^\/(?!api|socket\.io|healthz|live).*/, (_req, res) => res.sendFile(web + 'index.html'));
  }
  return app;
}
