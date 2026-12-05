# ShopFloor Saathi

Read `docs/IMPLEMENTATION.md` before working, and follow the current phase. Log decisions in `docs/DECISIONS.md`.

- Local Postgres (pgvector) runs on host port **5433** (`npm run db:up`), because 5432 is used by a local Homebrew Postgres.
- GCP project: `buildwithgemini-516813`. Always pass `--project`; the machine's default gcloud project is a different one.
- Never spend cloud money silently (see Section 0.3 of the spec).
