#!/usr/bin/env bash
# Production deploy on the VPS (called by the pull-agent timer / manual SSH).
# Safe for a live app: migrate deploy only, no reset/seed, no teacher-resource re-import.
set -euo pipefail

ROOT="/srv/apps/vitaranlearning"
LOCK_FILE="/tmp/vitaranlearning-deploy.lock"
cd "$ROOT"

# GitHub Actions SSH and the VPS pull-agent must not build at the same time.
exec 8>"$LOCK_FILE"
echo "Waiting for any in-progress deploy to finish."
flock 8

export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
# shellcheck disable=SC1091
. "$NVM_DIR/nvm.sh"
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${PATH:-}"

# Match origin/main exactly. Keep durable env + OMR temp data.
git fetch origin main
git reset --hard origin/main
git clean -fd -e backend/.env -e frontend/.env.production -e backend/data
rm -f frontend/.env.local

if [ ! -f frontend/.env.production ] || [ ! -f backend/.env ]; then
  echo "Missing production env (frontend/.env.production and/or backend/.env)" >&2
  exit 1
fi

# Avoid npm ENOTEMPTY races on this host by replacing node_modules atomically.
# Rename beside the app. Moving to /tmp crosses filesystems, so mv copies every
# file and then unlinks the source; those unlinks fail once a second deploy
# (or the same walk) has already removed the path.
fresh_npm_ci() {
  local dir="$1"
  local stamp bak
  stamp="$(date +%s)-$$"
  bak="node_modules.bak-${stamp}"
  cd "$dir"
  if [ -d node_modules ]; then
    rm -rf "$bak"
    mv node_modules "$bak"
  fi
  npm ci
  rm -rf "$bak"
  cd "$ROOT"
}

fresh_npm_ci "$ROOT/backend"
cd "$ROOT/backend"
# postinstall already runs prisma generate; migrate does not need a second generate.
npx prisma migrate deploy
# Teacher resources live in PostgreSQL + object storage. Do not re-import on every deploy.
# Manual one-off: npm run db:import-teacher-resources
npm run build

fresh_npm_ci "$ROOT/frontend"
cd "$ROOT/frontend"
# A crashed or overlapping build leaves .next/lock and the next build refuses to start.
next_lock="$ROOT/frontend/.next/lock"
if [ -e "$next_lock" ]; then
  if pgrep -f "[n]ext build" >/dev/null 2>&1; then
    echo "Waiting for the other next build to exit."
    while pgrep -f "[n]ext build" >/dev/null 2>&1; do
      sleep 5
    done
  fi
  echo "Removing stale Next.js build lock."
  rm -rf "$next_lock"
fi
npm run build

cd "$ROOT"
pm2 startOrReload ecosystem.config.cjs --only vitaranlearning-api --update-env
pm2 startOrReload ecosystem.config.cjs --only vitaranlearning-web --update-env
pm2 save
pm2 status vitaranlearning-api vitaranlearning-web
