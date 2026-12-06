#!/usr/bin/env bash
# Load Cloud SQL through a temporary Cloud SQL Auth Proxy (Docker): migrate, seed, copy the local embedding
# cache, then ingest. Ingest finds every embedding in the cache, so it makes no Vertex calls.
#   MIGRATE_ONLY=1 ./infra/load-data.sh   apply new migrations, keep the cloud data
set -euo pipefail
cd "$(dirname "$0")/.."
PROJECT=${GCP_PROJECT_ID:-buildwithgemini-516813}
REGION=${GCP_REGION:-asia-south1}
CONN="$PROJECT:$REGION:saathi-db"
PORT=5434
ADC="$HOME/.config/gcloud/application_default_credentials.json"

docker rm -f saathi-sql-proxy >/dev/null 2>&1 || true
docker run -d --name saathi-sql-proxy -p 127.0.0.1:$PORT:5432 \
  -v "$ADC:/creds.json:ro" -e GOOGLE_APPLICATION_CREDENTIALS=/creds.json \
  gcr.io/cloud-sql-connectors/cloud-sql-proxy:2 --address 0.0.0.0 --port 5432 --quota-project "$PROJECT" "$CONN" >/dev/null
trap 'docker rm -f saathi-sql-proxy >/dev/null 2>&1' EXIT

PASS=$(gcloud secrets versions access latest --secret db-password --project "$PROJECT")
export DATABASE_URL="postgres://saathi:$PASS@127.0.0.1:$PORT/saathi"
unset PASS
for i in $(seq 1 30); do psql "$DATABASE_URL" -qtAc 'select 1' >/dev/null 2>&1 && break; sleep 1; done

npm run -s db:migrate
if [ "${MIGRATE_ONLY:-0}" = 1 ]; then echo "migrations applied (MIGRATE_ONLY: data left as is)"; exit 0; fi
npm run -s seed
# Embedding cache: local -> Cloud SQL (local is a superset, so replace)
psql "$DATABASE_URL" -qc 'TRUNCATE kb.embedding_cache'
docker compose exec -T db psql -U saathi -d saathi -qc '\copy kb.embedding_cache TO STDOUT' \
  | psql "$DATABASE_URL" -qc '\copy kb.embedding_cache FROM STDIN'
npm run -s ingest
psql "$DATABASE_URL" -tAc "select 'chunks='||count(*)||' embedded='||count(embedding) from kb.chunks"
