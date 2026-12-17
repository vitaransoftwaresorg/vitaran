#!/usr/bin/env bash
# Pull-based production deploy agent.
# Runs on the VPS (systemd timer). Avoids inbound SSH from GitHub Actions,
# which intermittently times out from some runner IP ranges.
set -euo pipefail

ROOT="/srv/apps/vitaranlearning"
STATUS_DIR="/var/lib/vitaranlearning"
STATUS_FILE="${STATUS_DIR}/deploy-status.json"
LOCK_FILE="/tmp/vitaranlearning-deploy.lock"
LOG_TAG="vitaran-deploy-agent"

export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
# shellcheck disable=SC1091
. "$NVM_DIR/nvm.sh"

mkdir -p "$STATUS_DIR"

exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  logger -t "$LOG_TAG" "skip: deploy already running"
  exit 0
fi

cd "$ROOT"

git fetch origin main --quiet
LOCAL="$(git rev-parse HEAD)"
REMOTE="$(git rev-parse origin/main)"

write_status() {
  local sha="$1"
  local state="$2"
  local detail="${3:-}"
  printf '%s\n' "{
  \"sha\": \"${sha}\",
  \"state\": \"${state}\",
  \"detail\": $(printf '%s' "$detail" | python3 -c 'import json,sys; print(json.dumps(sys.stdin.read()))'),
  \"updatedAt\": \"$(date -u +%Y-%m-%dT%H:%M:%SZ)\"
}" >"${STATUS_FILE}.tmp"
  mv -f "${STATUS_FILE}.tmp" "$STATUS_FILE"
  chmod 644 "$STATUS_FILE"
}

if [ "$LOCAL" = "$REMOTE" ]; then
  if [ ! -f "$STATUS_FILE" ] || ! grep -q "\"sha\": \"$LOCAL\"" "$STATUS_FILE" || ! grep -q '"state": "ready"' "$STATUS_FILE"; then
    write_status "$LOCAL" "ready" "already on origin/main"
  fi
  exit 0
fi

logger -t "$LOG_TAG" "deploying ${LOCAL} → ${REMOTE}"
write_status "$REMOTE" "deploying" "from ${LOCAL}"

chmod +x "$ROOT/scripts/vps-deploy.sh"
# vps-deploy.sh takes the same lock. Release this one first or the child waits forever.
flock -u 9
if ! "$ROOT/scripts/vps-deploy.sh"; then
  write_status "$(git rev-parse HEAD)" "failed" "vps-deploy.sh exited non-zero"
  logger -t "$LOG_TAG" "deploy failed"
  exit 1
fi

FINAL="$(git rev-parse HEAD)"
write_status "$FINAL" "ready" "deployed"
logger -t "$LOG_TAG" "deployed ${FINAL}"
