#!/usr/bin/env bash
# Phase 7 — ASK BEFORE RUNNING: creates billable resources (Cloud SQL ~ USD 0.30-0.50/day at the smallest tier).
set -euo pipefail
PROJECT=${GCP_PROJECT_ID:-buildwithgemini-516813}
REGION=${GCP_REGION:-asia-south1}
INSTANCE=saathi-db

# 1. Cloud SQL (smallest shared-core), Postgres 16
gcloud sql instances create $INSTANCE --project $PROJECT --region $REGION --database-version POSTGRES_16 \
  --tier db-f1-micro --storage-size 10 --storage-type HDD --edition ENTERPRISE --no-backup
gcloud sql databases create saathi --instance $INSTANCE --project $PROJECT
gcloud sql users create saathi --instance $INSTANCE --project $PROJECT --password "$(openssl rand -hex 16 | tee /tmp/saathi-db-pass)"
# Then via Cloud SQL Auth Proxy from local: npm run db:migrate && npm run seed && restore the kb schema dump (no re-embedding):
#   pg_dump -h localhost -p 5433 -U saathi -n kb saathi > kb.sql ; psql "<proxy url>" -f kb.sql

# 2. Secrets
printf '%s' "$GEMINI_API_KEY" | gcloud secrets create gemini-key --project $PROJECT --data-file=-
printf 'postgres://saathi:%s@/saathi?host=/cloudsql/%s:%s:%s' "$(cat /tmp/saathi-db-pass)" $PROJECT $REGION $INSTANCE | gcloud secrets create db-url --project $PROJECT --data-file=-

# 3. Deploy (one service, API serves the web build)
cp infra/Dockerfile ./Dockerfile
gcloud run deploy saathi --project $PROJECT --source . --region $REGION --allow-unauthenticated \
  --set-secrets GEMINI_API_KEY=gemini-key:latest,DATABASE_URL=db-url:latest \
  --set-env-vars GEMINI_LIVE_MODEL=${GEMINI_LIVE_MODEL:-gemini-3.8-live},CORS_ORIGIN='*' \
  --add-cloudsql-instances $PROJECT:$REGION:$INSTANCE --min-instances 0 --max-instances 2 \
  --memory 512Mi --cpu 1 --session-affinity
rm ./Dockerfile
