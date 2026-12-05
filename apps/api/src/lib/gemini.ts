import { GoogleGenAI } from '@google/genai';
import { env } from '../config.js';

let liveClient: GoogleGenAI | null = null;
let stdClient: GoogleGenAI | null = null;

function need() {
  if (!env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY is not set');
}
/** Client for ephemeral tokens / Live API: these are v1alpha-only (per @google/genai Tokens.create docs). */
export function genaiLive(): GoogleGenAI {
  need();
  liveClient ??= new GoogleGenAI({ apiKey: env.GEMINI_API_KEY, httpOptions: { apiVersion: 'v1alpha' } });
  return liveClient;
}
/** Client for embeddings and Flash (default API version). */
export function genai(): GoogleGenAI {
  need();
  stdClient ??= new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
  return stdClient;
}
export const hasGemini = () => Boolean(env.GEMINI_API_KEY);
