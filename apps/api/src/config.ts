import { z } from 'zod';

const Env = z.object({
  GEMINI_API_KEY: z.string().default(''),
  // Vertex AI mode: auth via Application Default Credentials (gcloud locally, service account on Cloud Run).
  GOOGLE_GENAI_USE_VERTEXAI: z.string().default('false').transform((v) => v === 'true' || v === '1'),
  GCP_PROJECT_ID: z.string().default('buildwithgemini-516813'),
  GCP_LOCATION: z.string().default('us-central1'),
  GEMINI_LIVE_MODEL: z.string().default('gemini-3.8-live'),
  GEMINI_FLASH_MODEL: z.string().default('gemini-3.8-flash'),
  GEMINI_EMBED_MODEL: z.string().default('gemini-embedding-001'),
  EMBED_DIM: z.coerce.number().default(768),
  LIVE_VOICE_NAME: z.string().default(''),
  DAILY_LIVE_MINUTES_CAP: z.coerce.number().default(60),
  IDLE_SESSION_TIMEOUT_S: z.coerce.number().default(90),
  PORT: z.coerce.number().default(8080),
  DATABASE_URL: z.string().default('postgres://saathi:saathi@localhost:5433/saathi'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  PENDING_ACTION_TTL_S: z.coerce.number().default(120),
  RETRIEVAL_MIN_SCORE: z.coerce.number().default(0.015),
  NODE_ENV: z.string().default('development'),
});

export const env = Env.parse(process.env);
export type Env = typeof env;
