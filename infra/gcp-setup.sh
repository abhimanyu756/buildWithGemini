#!/usr/bin/env bash
# Phase 0 GCP setup for project buildwithgemini-516813. Run it yourself; enabling APIs is free, the budget only alerts.
set -euo pipefail
PROJECT=${GCP_PROJECT_ID:-buildwithgemini-516813}
BILLING=${BILLING_ACCOUNT:-011278-7B1585-78CC73}

gcloud services enable --project "$PROJECT" \
  generativelanguage.googleapis.com run.googleapis.com sqladmin.googleapis.com storage.googleapis.com \
  secretmanager.googleapis.com artifactregistry.googleapis.com cloudbuild.googleapis.com billingbudgets.googleapis.com

# Budget alerts at 25/50/75/90 % of USD 100. Budgets ALERT; they do not cap spend.
gcloud billing budgets create --billing-account="$BILLING" --display-name="saathi-100" \
  --filter-projects="projects/$PROJECT" --budget-amount=100USD \
  --threshold-rule=percent=0.25 --threshold-rule=percent=0.5 --threshold-rule=percent=0.75 --threshold-rule=percent=0.9

echo
echo "Next: create a Gemini API key in Google AI Studio (https://aistudio.google.com/apikey) and pick project $PROJECT,"
echo "so usage bills to the credited account. Put it in .env as GEMINI_API_KEY. Then: npm run smoke:live"
