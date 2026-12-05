#!/usr/bin/env bash
# Phase 7: deploy to Cloud Run + Cloud SQL. Creates billable resources:
#   Cloud SQL db-f1-micro (~INR 30-40/day while it exists), Cloud Run (scales to zero), Artifact Registry (pennies).
# Idempotent: re-running skips what exists and redeploys the service.
#   ./infra/deploy.sh            everything
#   SKIP_DATA=1 ./infra/deploy.sh   redeploy code only
set -euo pipefail
cd "$(dirname "$0")/.."
PROJECT=${GCP_PROJECT_ID:-buildwithgemini-516813}
REGION=${GCP_REGION:-asia-south1}          # Cloud Run + Cloud SQL
VERTEX_LOCATION=${GCP_LOCATION:-us-central1} # where gemini-3.8-live is served
INSTANCE=saathi-db
CONN="$PROJECT:$REGION:$INSTANCE"
SA="saathi-run@$PROJECT.iam.gserviceaccount.com"
G="gcloud --project $PROJECT"

# 1. Cloud SQL (smallest shared-core), Postgres 16 (pgvector is available as an extension)
if ! $G sql instances describe $INSTANCE >/dev/null 2>&1; then
  $G sql instances create $INSTANCE --region $REGION --database-version POSTGRES_16 \
    --tier db-f1-micro --storage-size 10 --storage-type HDD --edition ENTERPRISE --no-backup
fi
$G sql databases describe saathi --instance $INSTANCE >/dev/null 2>&1 || $G sql databases create saathi --instance $INSTANCE

# 2. DB password lives only in Secret Manager (never on disk, never printed)
if ! $G secrets describe db-password >/dev/null 2>&1; then
  PASS=$(openssl rand -hex 16)
  printf '%s' "$PASS" | $G secrets create db-password --data-file=- --replication-policy automatic
  $G sql users create saathi --instance $INSTANCE --password "$PASS"
  printf 'postgres://saathi:%s@/saathi?host=/cloudsql/%s' "$PASS" "$CONN" | $G secrets create db-url --data-file=- --replication-policy automatic
  unset PASS
fi

# 3. Runtime service account: Vertex AI (Live + embeddings), Cloud SQL, secrets
$G iam service-accounts describe "$SA" >/dev/null 2>&1 || $G iam service-accounts create saathi-run --display-name "ShopFloor Saathi (Cloud Run)"
for role in roles/aiplatform.user roles/cloudsql.client roles/secretmanager.secretAccessor; do
  $G projects add-iam-policy-binding $PROJECT --member "serviceAccount:$SA" --role $role --condition None >/dev/null
done

# 4. Schema + seed + knowledge base (reuses local embeddings: no re-embedding cost)
[ "${SKIP_DATA:-0}" = 1 ] || ./infra/load-data.sh

# 5. Deploy: one service, the API serves the web build. ONE instance: Socket.IO rooms and /live tickets are in memory.
# --timeout 3600: Cloud Run ends requests (incl. WebSockets) at the timeout; default 300 s would cut voice sessions.
cp infra/Dockerfile ./Dockerfile
trap 'rm -f ./Dockerfile' EXIT
$G run deploy saathi --source . --region $REGION --allow-unauthenticated \
  --service-account "$SA" \
  --set-secrets DATABASE_URL=db-url:latest \
  --set-env-vars "GOOGLE_GENAI_USE_VERTEXAI=true,GCP_PROJECT_ID=$PROJECT,GCP_LOCATION=$VERTEX_LOCATION,GEMINI_LIVE_MODEL=${GEMINI_LIVE_MODEL:-gemini-3.8-live},DAILY_LIVE_MINUTES_CAP=${DAILY_LIVE_MINUTES_CAP:-60},IDLE_SESSION_TIMEOUT_S=${IDLE_SESSION_TIMEOUT_S:-90}" \
  --add-cloudsql-instances "$CONN" --min-instances 0 --max-instances 1 \
  --memory 1Gi --cpu 1 --timeout 3600 --session-affinity

URL=$($G run services describe saathi --region $REGION --format 'value(status.url)')
echo; echo "Deployed: $URL"; curl -fsS "$URL/api/health"; echo
