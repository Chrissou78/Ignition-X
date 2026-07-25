#!/usr/bin/env bash
# Deploy script run ON THE SERVER — either manually via SSH or by the
# deploy.yml GitHub Actions workflow. Assumes PM2 is already managing
# "hoodxchange-frontend" (and optionally "hoodxchange-indexer").
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$REPO_DIR"

echo "==> Fetching latest main"
git fetch origin main
# Hard reset rather than pull: this checkout is a deploy target, never
# hand-edited, so there's nothing local worth merging — and reset avoids
# a deploy ever failing on a diverged/conflicting working tree.
git reset --hard origin/main

echo "==> Building frontend"
cd "$REPO_DIR/frontend"
npm ci
# The VPS's default V8 heap limit isn't enough for a full Next.js build
# (type-checking in particular) — bump it rather than let the build worker
# OOM-crash partway through.
NODE_OPTIONS="--max-old-space-size=4096" npm run build

echo "==> Restarting frontend (PM2)"
pm2 restart hoodxchange-frontend --update-env

# Indexer is a separate long-running process (no build step — runs .ts
# directly via tsx) — only restart it if it's actually registered with
# PM2 on this box, so this script also works on a frontend-only server.
if pm2 describe hoodxchange-indexer > /dev/null 2>&1; then
  echo "==> Restarting indexer (PM2)"
  cd "$REPO_DIR/indexer"
  npm ci
  pm2 restart hoodxchange-indexer --update-env
fi

pm2 save
echo "==> Deploy complete: $(git rev-parse --short HEAD)"
