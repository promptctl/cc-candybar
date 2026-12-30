#!/bin/sh
set -eu
cd "$(dirname "$0")"
if [ -n "${CANDYMOTION_STUDY_TSC:-}" ]; then
  "$CANDYMOTION_STUDY_TSC" --project tsconfig.json
elif command -v tsc >/dev/null 2>&1; then
  tsc --project tsconfig.json
else
  npx --offline --package typescript tsc --project tsconfig.json
fi
node --test headless.test.mjs
