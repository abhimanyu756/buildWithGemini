import { createServer } from 'node:http';
import { createApp } from './app.js';
import { env } from './config.js';
import { log } from './lib/log.js';
import { attachLiveProxy } from './live/proxy.js';
import { isVertex } from './lib/gemini.js';
import { initRealtime } from './realtime/events.js';
import { backfillWorkOrders, embedMissingChunks } from './systems/knowledge.js';
import { sweepExpired } from './tools/pending.js';

const http = createServer(createApp());
initRealtime(http, env.CORS_ORIGIN.split(','));
attachLiveProxy(http);
setInterval(() => sweepExpired().catch((e) => log.warn({ err: e.message }, 'sweeper failed')), 30_000);
backfillWorkOrders()
  .then((n) => n && log.info(`indexed ${n} work orders into the knowledge base`))
  .catch((e) => log.warn({ err: e.message }, 'work order backfill failed'))
  .finally(() => embedMissingChunks().catch(() => {}));
http.listen(env.PORT, () => log.info(`api on :${env.PORT} (live model ${env.GEMINI_LIVE_MODEL}, backend ${isVertex() ? `vertex ${env.GCP_PROJECT_ID}/${env.GCP_LOCATION} via /live proxy` : env.GEMINI_API_KEY ? 'gemini api, direct' : 'NOT configured'})`));
