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

export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
# shellcheck disable=SC1091
. "$NVM_DIR/nvm.sh"

env_get() {
  local file="$1"
  local key="$2"
  local default="${3:-}"
  local value=""
  if [ -f "$file" ]; then
    value="$(grep -E "^${key}=" "$file" | tail -1 | cut -d= -f2- | tr -d '\r' | sed -e 's/^["'\'']//' -e 's/["'\'']$//' || true)"
  fi
  if [ -n "$value" ]; then
    printf '%s' "$value"
  else
    printf '%s' "$default"
  fi
}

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

# Never assume 8080 — another app on this VPS may own that port (returns 400).
API_PORT="${API_PORT:-$(env_get "$ROOT/backend/.env" PORT)}"
WEB_PORT="${WEB_PORT:-$(env_get "$ROOT/frontend/.env.production" PORT 3001)}"
if [ -z "$API_PORT" ]; then
  echo "backend/.env is missing PORT" >&2
  exit 1
fi

DEPLOY_ID="$(git rev-parse --short HEAD)"
echo "Deploying ${DEPLOY_ID} (offline stage build → atomic cutover)"
echo "Health targets: api=127.0.0.1:${API_PORT}/health web=127.0.0.1:${WEB_PORT}/"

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
# Fresh install — leftover stage node_modules can make npm ci fail with ENOTEMPTY.
rm -rf node_modules
npm ci
npx prisma migrate deploy
npm run build
test -f dist/server.js

echo "==> Building web in stage"
cd "$STAGE/frontend"
rm -rf node_modules .next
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
  local expect_substr="${3:-}"
  local i code body
  for i in $(seq 1 45); do
    body="$(mktemp)"
    code="$(curl -sS -o "$body" -w '%{http_code}' --max-time 3 "$url" || echo 000)"
    if [ "$code" = "200" ] && { [ -z "$expect_substr" ] || grep -q "$expect_substr" "$body"; }; then
      rm -f "$body"
      echo "OK ${label} (${code})"
      return 0
    fi
    if [ "$i" -eq 1 ] || [ $((i % 10)) -eq 0 ]; then
      echo "Waiting on ${label}: HTTP ${code} — $(head -c 180 "$body" | tr '\n' ' ')"
    fi
    rm -f "$body"
    sleep 1
  done
  echo "Health check failed: ${label} (${url})" >&2
  return 1
}

rollback_all() {
  echo "Rolling back API + web artifacts" >&2
  rollback_dir "$ROOT/backend/dist" "$ROOT/backend/dist.prev"
  rollback_dir "$ROOT/backend/node_modules" "$ROOT/backend/node_modules.prev"
  rollback_dir "$ROOT/frontend/.next" "$ROOT/frontend/.next.prev"
  rollback_dir "$ROOT/frontend/node_modules" "$ROOT/frontend/node_modules.prev"
  pm2 startOrReload "$ROOT/ecosystem.config.cjs" --only vitaranlearning-api --update-env
  pm2 startOrReload "$ROOT/ecosystem.config.cjs" --only vitaranlearning-web --update-env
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

# Confirm our JSON shape so we don't treat another VPS app on a wrong port as healthy.
if ! wait_http "http://127.0.0.1:${API_PORT}/health" "api" '"backend":"ok"'; then
  echo "API unhealthy on port ${API_PORT}" >&2
  rollback_all
  exit 1
fi

if ! wait_http "http://127.0.0.1:${WEB_PORT}/" "web"; then
  echo "Web unhealthy on port ${WEB_PORT}" >&2
  rollback_all
  exit 1
fi

# Keep one previous release for emergency rollback; drop older stage junk.
rm -rf "$STAGE/backend/node_modules" "$STAGE/frontend/node_modules" "$STAGE/frontend/.next" "$STAGE/backend/dist" || true

pm2 status vitaranlearning-api vitaranlearning-web
echo "Deploy ${DEPLOY_ID} live (build ran offline; cutover + health checks done)"
