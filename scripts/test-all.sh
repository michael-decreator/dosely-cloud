#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
echo 'Installing test dependencies...'
npm install --no-audit --no-fund
npm test
cd frontend
npm install --no-audit --no-fund
# Synthetic configuration is used ONLY for tests; do not deploy this test build.
VITE_SUPABASE_URL=https://example.supabase.co VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_demo_only npm test
VITE_SUPABASE_URL=https://example.supabase.co VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_demo_only npm run build
rm -rf dist
echo 'Local checks passed. Follow README for real staging setup. No cloud changes were made.'
