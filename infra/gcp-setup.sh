#!/usr/bin/env bash
# Phase 0 GCP setup for project buildwithgemini-516813. Run it yourself; enabling APIs is free, the budget only alerts.
set -euo pipefail
PROJECT=${GCP_PROJECT_ID:-buildwithgemini-516813}
BILLING=${BILLING_ACCOUNT:-011278-7B1585-78CC73}
# The amount must be in the billing account's currency (this account is INR). ~USD 100.
BUDGET=${BUDGET_AMOUNT:-9000INR}

gcloud services enable --project "$PROJECT" \
  generativelanguage.googleapis.com run.googleapis.com sqladmin.googleapis.com storage.googleapis.com \
  secretmanager.googleapis.com artifactregistry.googleapis.com cloudbuild.googleapis.com billingbudgets.googleapis.com \
  aiplatform.googleapis.com

# Budget alerts at 25/50/75/90 % of $BUDGET (~USD 100). Budgets ALERT; they do not cap spend.
# --billing-project: bill the Budgets API call to this project, not the machine's default gcloud project.
if gcloud billing budgets list --billing-account="$BILLING" --billing-project="$PROJECT" \
     --format='value(displayName)' | grep -qx 'saathi-100'; then
  echo "Budget saathi-100 already exists; skipping."
else
gcloud billing budgets create --billing-account="$BILLING" --billing-project="$PROJECT" --display-name="saathi-100" \
  --filter-projects="projects/$PROJECT" --budget-amount="$BUDGET" \
  --threshold-rule=percent=0.25 --threshold-rule=percent=0.5 --threshold-rule=percent=0.75 --threshold-rule=percent=0.9
fi

echo
echo "Done. The app uses Vertex AI via ADC (GOOGLE_GENAI_USE_VERTEXAI=true in .env). Check with: npm run smoke:live"
 