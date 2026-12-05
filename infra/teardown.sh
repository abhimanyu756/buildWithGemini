#!/usr/bin/env bash
# Delete everything Phase 7 created. Stopping Cloud SQL still bills storage — delete it.
set -euo pipefail
PROJECT=${GCP_PROJECT_ID:-buildwithgemini-516813}
REGION=${GCP_REGION:-asia-south1}
DRY=${DRY_RUN:-1}
run() { if [ "$DRY" = 1 ]; then echo "[dry-run] $*"; else "$@"; fi; }
run gcloud run services delete saathi --project $PROJECT --region $REGION --quiet
run gcloud sql instances delete saathi-db --project $PROJECT --quiet
run gcloud secrets delete gemini-key --project $PROJECT --quiet
run gcloud secrets delete db-url --project $PROJECT --quiet
run gcloud artifacts repositories delete cloud-run-source-deploy --location $REGION --project $PROJECT --quiet
[ -n "${GCS_BUCKET:-}" ] && run gcloud storage rm -r "gs://$GCS_BUCKET"
echo "Done. (DRY_RUN=0 to actually delete.)"
