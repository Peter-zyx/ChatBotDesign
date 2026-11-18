#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if [ ! -f .runtime/siwc/packages/local/dist/index.js ]; then
  echo 'First run: npm run setup'
  read -r -p 'Press Enter to close.'
  exit 1
fi
if curl -fsS http://localhost:8787/bootstrap >/dev/null 2>&1; then
  open -a 'Google Chrome' http://localhost:8787 2>/dev/null || open http://localhost:8787
  exit 0
fi
node server.mjs &
MINIMATE_SERVER_PID=$!
trap 'kill "$MINIMATE_SERVER_PID" 2>/dev/null || true' EXIT
for i in {1..40}; do
  if curl -fsS http://localhost:8787/bootstrap >/dev/null 2>&1; then break; fi
  sleep 0.25
done
open -a 'Google Chrome' http://localhost:8787 2>/dev/null || open http://localhost:8787
wait "$MINIMATE_SERVER_PID"
