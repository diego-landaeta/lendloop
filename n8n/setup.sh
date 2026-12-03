#!/usr/bin/env bash
# Start n8n + Mailpit and import the LendLoop credential stub and workflows.
# Idempotent: re-running re-imports the same workflow ids.
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ ! -f n8n/.env ]]; then
  echo "n8n/.env not found. Run: cp n8n/.env.example n8n/.env and fill in the secrets." >&2
  exit 1
fi

# Refuse to start with the placeholder or weak secrets from .env.example.
for var in N8N_ENCRYPTION_KEY LENDLOOP_TO_N8N_SECRET N8N_TO_LENDLOOP_SECRET; do
  value=$(grep -E "^${var}=" n8n/.env | tail -n1 | cut -d= -f2-)
  if [[ -z "$value" || "$value" == replace-with-* || ${#value} -lt 32 ]]; then
    echo "n8n/.env: $var is missing, a placeholder or shorter than 32 characters." >&2
    echo "Generate one with: openssl rand -hex 32" >&2
    exit 1
  fi
done
lt=$(grep -E "^LENDLOOP_TO_N8N_SECRET=" n8n/.env | tail -n1 | cut -d= -f2-)
tl=$(grep -E "^N8N_TO_LENDLOOP_SECRET=" n8n/.env | tail -n1 | cut -d= -f2-)
if [[ "$lt" == "$tl" ]]; then
  echo "n8n/.env: use a different secret for each direction." >&2
  exit 1
fi

docker compose up -d

echo "Waiting for n8n..."
for _ in $(seq 1 60); do
  curl -fsS http://localhost:5678/healthz >/dev/null 2>&1 && break
  sleep 2
done

# SMTP credential pointing at the local Mailpit container. It holds no secret
# (Mailpit accepts any login); in production create a real SMTP credential in
# the n8n UI instead. The workflows reference it only by id/name.
docker compose exec -T n8n sh -c 'cat > /tmp/lendloop-cred.json' <<'JSON'
[{"id":"lendloopSmtp0001","name":"LendLoop SMTP","type":"smtp",
  "data":{"host":"mailpit","port":1025,"secure":false,"disableStartTls":true}}]
JSON
docker compose exec -T n8n n8n import:credentials --input=/tmp/lendloop-cred.json
docker compose exec -T n8n rm -f /tmp/lendloop-cred.json

# 00-error-alert.json sorts first, so the error workflow exists before the
# workflows that reference it.
docker compose exec -T n8n n8n import:workflow --separate --input=/workflows

cat <<'MSG'

Imported. Next steps:
  1. Open http://localhost:5678 and create the local owner account.
  2. Open "LendLoop – Loan event notifications" and "LendLoop – Overdue reminders"
     and activate (publish) them. The error workflow does not need activating.
  3. Sent emails appear in Mailpit: http://localhost:8025
MSG
