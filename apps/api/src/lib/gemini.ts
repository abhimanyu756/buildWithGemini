import { GoogleGenAI } from '@google/genai';
import { env } from '../config.js';

// Two backends:
//  - Vertex AI (GOOGLE_GENAI_USE_VERTEXAI=true): ADC auth, billed to the GCP project. No ephemeral tokens,
//    so the browser talks to Gemini Live through our WebSocket proxy (live/proxy.ts).
//  - Gemini Developer API (API key): browser connects directly with an ephemeral token (v1alpha only).
export const isVertex = () => env.GOOGLE_GENAI_USE_VERTEXAI;

let liveClient: GoogleGenAI | null = null;
let stdClient: GoogleGenAI | null = null;

function vertexClient() {
  return new GoogleGenAI({ vertexai: true, project: env.GCP_PROJECT_ID, location: env.GCP_LOCATION });
}
function need() {
  if (!isVertex() && !env.GEMINI_API_KEY) throw new Error('Set GOOGLE_GENAI_USE_VERTEXAI=true (ADC) or GEMINI_API_KEY');
}
/** Client for Live sessions (and, on the Gemini API, ephemeral tokens which are v1alpha-only). */
export function genaiLive(): GoogleGenAI {
  need();
  liveClient ??= isVertex() ? vertexClient() : new GoogleGenAI({ apiKey: env.GEMINI_API_KEY, httpOptions: { apiVersion: 'v1alpha' } });
  return liveClient;
}
/** Client for embeddings and Flash. */
export function genai(): GoogleGenAI {
  need();
  stdClient ??= isVertex() ? vertexClient() : new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
  return stdClient;
}
export const hasGemini = () => isVertex() || Boolean(env.GEMINI_API_KEY);
