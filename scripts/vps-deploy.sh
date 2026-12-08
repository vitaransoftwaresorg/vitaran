#!/usr/bin/env bash
# Production deploy on the VPS (called from GitHub Actions over SSH).
#
# Live processes keep serving during npm ci / build. We build in a sibling
# staging tree, then swap artifacts and reload PM2 only at cutover — so users
# are not stuck on a black page for the whole deploy.
set -euo pipefail

ROOT="/srv/apps/vitaranlearning"
# Must live under ROOT — deploy user can write here, not necessarily /srv/apps/.
STAGE="${ROOT}/.deploy-stage"
WEB_PORT="${WEB_PORT:-3001}"
API_PORT="${API_PORT:-8080}"

export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
# shellcheck disable=SC1091
. "$NVM_DIR/nvm.sh"

cd "$ROOT"

# Match origin/main on the live tree (source only). Keep durable env + OMR data.
git fetch origin main
git reset --hard origin/main
git clean -fd -e backend/.env -e frontend/.env.production -e backend/data -e .deploy-stage
rm -f frontend/.env.local

if [ ! -f frontend/.env.production ] || [ ! -f backend/.env ]; then
  echo "Missing production env (frontend/.env.production and/or backend/.env)" >&2
  exit 1
fi

DEPLOY_ID="$(git rev-parse --short HEAD)"
echo "Deploying ${DEPLOY_ID} (offline stage build → atomic cutover)"

mkdir -p "$STAGE"

# Mirror source into STAGE without touching live node_modules / .next / dist.
rsync -a --delete \
  --exclude '.git/' \
  --exclude '.deploy-stage/' \
  --exclude 'backend/node_modules/' \
  --exclude 'backend/dist/' \
  --exclude 'backend/data/' \
  --exclude 'frontend/node_modules/' \
  --exclude 'frontend/.next/' \
  --exclude 'frontend/.next.prev/' \
  --exclude 'frontend/.next.ready/' \
  --exclude 'backend/dist.prev/' \
  --exclude 'backend/dist.ready/' \
  --exclude 'backend/node_modules.prev/' \
  --exclude 'frontend/node_modules.prev/' \
  "$ROOT/" "$STAGE/"

cp "$ROOT/backend/.env" "$STAGE/backend/.env"
cp "$ROOT/frontend/.env.production" "$STAGE/frontend/.env.production"

echo "==> Building API in stage"
cd "$STAGE/backend"
npm ci
npx prisma migrate deploy
npm run build
test -f dist/server.js

echo "==> Building web in stage"
cd "$STAGE/frontend"
npm ci
# Bake deployment id so browsers hard-refresh when chunks change after cutover.
NEXT_DEPLOYMENT_ID="$DEPLOY_ID" NODE_ENV=production npm run build
test -f .next/BUILD_ID

atomic_prepare() {
  local live="$1"
  local ready="$2"
  local staged="$3"
  rm -rf "$ready"
  mv "$staged" "$ready"
}

atomic_cutover() {
  local live="$1"
  local ready="$2"
  local prev="$3"
  rm -rf "$prev"
  if [ -e "$live" ]; then
    mv "$live" "$prev"
  fi
  mv "$ready" "$live"
}

rollback_dir() {
  local live="$1"
  local prev="$2"
  if [ -d "$prev" ]; then
    rm -rf "$live"
    mv "$prev" "$live"
    echo "Restored $(basename "$live") from previous release"
  fi
}

wait_http() {
  local url="$1"
  local label="$2"
  local i
  for i in $(seq 1 30); do
    if curl -fsS -o /dev/null --max-time 2 "$url"; then
      echo "OK ${label}"
      return 0
    fi
    sleep 1
  done
  echo "Health check failed: ${label} (${url})" >&2
  return 1
}

echo "==> Staging ready artifacts next to live (processes still on old trees)"
atomic_prepare "$ROOT/backend/dist" "$ROOT/backend/dist.ready" "$STAGE/backend/dist"
atomic_prepare "$ROOT/backend/node_modules" "$ROOT/backend/node_modules.ready" "$STAGE/backend/node_modules"
atomic_prepare "$ROOT/frontend/.next" "$ROOT/frontend/.next.ready" "$STAGE/frontend/.next"
atomic_prepare "$ROOT/frontend/node_modules" "$ROOT/frontend/node_modules.ready" "$STAGE/frontend/node_modules"

echo "==> Cutover"
atomic_cutover "$ROOT/backend/dist" "$ROOT/backend/dist.ready" "$ROOT/backend/dist.prev"
atomic_cutover "$ROOT/backend/node_modules" "$ROOT/backend/node_modules.ready" "$ROOT/backend/node_modules.prev"
atomic_cutover "$ROOT/frontend/.next" "$ROOT/frontend/.next.ready" "$ROOT/frontend/.next.prev"
atomic_cutover "$ROOT/frontend/node_modules" "$ROOT/frontend/node_modules.ready" "$ROOT/frontend/node_modules.prev"

cd "$ROOT"
chmod +x scripts/vps-deploy.sh
pm2 startOrReload ecosystem.config.cjs --only vitaranlearning-api --update-env
pm2 startOrReload ecosystem.config.cjs --only vitaranlearning-web --update-env
pm2 save

if ! wait_http "http://127.0.0.1:${API_PORT}/health" "api"; then
  echo "API unhealthy — rolling back artifacts" >&2
  rollback_dir "$ROOT/backend/dist" "$ROOT/backend/dist.prev"
  rollback_dir "$ROOT/backend/node_modules" "$ROOT/backend/node_modules.prev"
  pm2 startOrReload ecosystem.config.cjs --only vitaranlearning-api --update-env
  exit 1
fi

if ! wait_http "http://127.0.0.1:${WEB_PORT}/" "web"; then
  echo "Web unhealthy — rolling back artifacts" >&2
  rollback_dir "$ROOT/frontend/.next" "$ROOT/frontend/.next.prev"
  rollback_dir "$ROOT/frontend/node_modules" "$ROOT/frontend/node_modules.prev"
  pm2 startOrReload ecosystem.config.cjs --only vitaranlearning-web --update-env
  exit 1
fi

# Keep one previous release for emergency rollback; drop older stage junk.
rm -rf "$STAGE/backend/node_modules" "$STAGE/frontend/node_modules" "$STAGE/frontend/.next" "$STAGE/backend/dist" || true

pm2 status vitaranlearning-api vitaranlearning-web
echo "Deploy ${DEPLOY_ID} live (build ran offline; cutover + health checks done)"
