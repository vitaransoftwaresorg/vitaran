#!/usr/bin/env bash
# Production deploy on the VPS (called by the local deploy agent / manual SSH).
# Safe for a live app: migrate deploy only, no reset/seed, no teacher-resource re-import.
set -euo pipefail

ROOT="/srv/apps/vitaranlearning"
cd "$ROOT"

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
fresh_npm_ci() {
  local dir="$1"
  local stamp bak
  stamp="$(date +%s)-$$"
  bak="/tmp/vitaran-nm-${dir##*/}-${stamp}.bak"
  cd "$dir"
  if [ -d node_modules ]; then
    mv node_modules "$bak" || true
  fi
  npm ci
  rm -rf "$bak" >/dev/null 2>&1 || true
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
npm run build

cd "$ROOT"
pm2 startOrReload ecosystem.config.cjs --only vitaranlearning-api --update-env
pm2 startOrReload ecosystem.config.cjs --only vitaranlearning-web --update-env
pm2 save
pm2 status vitaranlearning-api vitaranlearning-web
