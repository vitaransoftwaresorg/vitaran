#!/usr/bin/env bash
# Production deploy on the VPS (GitHub Actions SSH or manual).
# Live PM2 keeps serving .next/dist while we build into *.ready, then we swap.
set -euo pipefail

ROOT="/srv/apps/vitaranlearning"
WEB_BUILD="${HOME}/vitaran-frontend-build"
WEB_PORT_DEFAULT=3001

export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
# shellcheck disable=SC1091
. "$NVM_DIR/nvm.sh"

env_get() {
  local file="$1" key="$2" default="${3:-}" value=""
  if [ -f "$file" ]; then
    value="$(grep -E "^${key}=" "$file" | tail -1 | cut -d= -f2- | tr -d '\r' | sed -e 's/^["'\'']//' -e 's/["'\'']$//' || true)"
  fi
  printf '%s' "${value:-$default}"
}

checksum() { sha256sum "$1" | awk '{print $1}'; }

lock_changed() {
  local lock="$1" stamp="$2"
  [ ! -f "$stamp" ] && return 0
  [ "$(checksum "$lock")" != "$(cat "$stamp")" ]
}

atomic_cutover() {
  local live="$1" ready="$2" prev="$3"
  rm -rf "$prev"
  [ -e "$live" ] && mv "$live" "$prev"
  mv "$ready" "$live"
}

rollback_dir() {
  local live="$1" prev="$2"
  if [ -d "$prev" ]; then
    rm -rf "$live"
    mv "$prev" "$live"
    echo "Restored $(basename "$live")"
  fi
}

wait_http() {
  local url="$1" label="$2" expect_substr="${3:-}" i code body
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
  echo "Rolling back API + web" >&2
  rollback_dir "$ROOT/backend/dist" "$ROOT/backend/dist.prev"
  rollback_dir "$ROOT/frontend/.next" "$ROOT/frontend/.next.prev"
  pm2 startOrReload "$ROOT/ecosystem.config.cjs" --only vitaranlearning-api --update-env
  pm2 startOrReload "$ROOT/ecosystem.config.cjs" --only vitaranlearning-web --update-env
}

cd "$ROOT"
git fetch origin main
git reset --hard origin/main
git clean -fd -e backend/.env -e frontend/.env.production -e backend/data \
  -e backend/dist.prev -e backend/dist.ready \
  -e frontend/.next.prev -e frontend/.next.ready
rm -f frontend/.env.local
# leftover experimental stage dirs
rm -rf .deploy-stage "$HOME/vitaranlearning-stage" "$WEB_BUILD" || true

if [ ! -f frontend/.env.production ] || [ ! -f backend/.env ]; then
  echo "Missing production env" >&2
  exit 1
fi

API_PORT="${API_PORT:-$(env_get "$ROOT/backend/.env" PORT)}"
WEB_PORT="${WEB_PORT:-$(env_get "$ROOT/frontend/.env.production" PORT "$WEB_PORT_DEFAULT")}"
[ -n "$API_PORT" ] || { echo "backend/.env missing PORT" >&2; exit 1; }

DEPLOY_ID="$(git rev-parse --short HEAD)"
echo "Deploying ${DEPLOY_ID}"
echo "Health targets: api=127.0.0.1:${API_PORT}/health web=127.0.0.1:${WEB_PORT}/"

echo "==> Backend deps"
cd "$ROOT/backend"
# First deploy after this stamp exists: trust current node_modules, avoid a risky npm ci.
if [ ! -f .package-lock.sha ] && [ -d node_modules ]; then
  checksum package-lock.json >.package-lock.sha
fi
if [ ! -d node_modules ] || lock_changed package-lock.json .package-lock.sha; then
  echo "package-lock changed — npm ci (brief; live keeps old dist open)"
  npm ci --no-fund --no-audit
  checksum package-lock.json >.package-lock.sha
else
  echo "package-lock unchanged — skip npm ci"
fi
npx prisma generate
npx prisma migrate deploy

echo "==> Backend build → dist.ready"
rm -rf dist.ready
npx tsc --outDir dist.ready
test -f dist.ready/server.js

echo "==> Frontend deps"
cd "$ROOT/frontend"
if [ ! -f .package-lock.sha ] && [ -d node_modules ]; then
  checksum package-lock.json >.package-lock.sha
fi
if [ ! -d node_modules ] || lock_changed package-lock.json .package-lock.sha; then
  echo "package-lock changed — npm ci (brief; live keeps old .next open)"
  npm ci --no-fund --no-audit
  checksum package-lock.json >.package-lock.sha
else
  echo "package-lock unchanged — skip npm ci"
fi

echo "==> Frontend build in ${WEB_BUILD} (live .next untouched)"
# Custom distDir breaks App Router on this Next version — build a sibling tree
# with the normal .next output, then move it into place as .next.ready.
rm -rf "$WEB_BUILD"
mkdir -p "$WEB_BUILD"
rsync -a \
  --exclude node_modules \
  --exclude .next \
  --exclude .next.ready \
  --exclude .next.prev \
  --exclude .package-lock.sha \
  "$ROOT/frontend/" "$WEB_BUILD/"
ln -s "$ROOT/frontend/node_modules" "$WEB_BUILD/node_modules"
cd "$WEB_BUILD"
NEXT_DEPLOYMENT_ID="$DEPLOY_ID" NODE_ENV=production npm run build
test -f .next/BUILD_ID
rm -rf "$ROOT/frontend/.next.ready"
mv .next "$ROOT/frontend/.next.ready"
cd "$ROOT"
rm -rf "$WEB_BUILD"

echo "==> Cutover"
atomic_cutover backend/dist backend/dist.ready backend/dist.prev
atomic_cutover frontend/.next frontend/.next.ready frontend/.next.prev

chmod +x scripts/vps-deploy.sh
pm2 startOrReload ecosystem.config.cjs --only vitaranlearning-api --update-env
pm2 startOrReload ecosystem.config.cjs --only vitaranlearning-web --update-env
pm2 save

if ! wait_http "http://127.0.0.1:${API_PORT}/health" "api" '"backend":"ok"'; then
  rollback_all
  exit 1
fi
if ! wait_http "http://127.0.0.1:${WEB_PORT}/" "web"; then
  rollback_all
  exit 1
fi

pm2 status vitaranlearning-api vitaranlearning-web
echo "Deploy ${DEPLOY_ID} live"
