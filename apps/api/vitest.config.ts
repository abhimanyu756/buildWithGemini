import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { fileParallelism: false, testTimeout: 15000, env: { DATABASE_URL: process.env.DATABASE_URL ?? 'postgres://saathi:saathi@localhost:5433/saathi', GEMINI_API_KEY: '' } } });
