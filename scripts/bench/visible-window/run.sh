#!/bin/bash
# Run from the checkout whose built daemon and page will be measured.
set -euo pipefail
if [[ $# -lt 1 || $# -gt 2 ]]; then
  echo "usage: $0 NEW_RESULT_DIRECTORY [SECONDS_PER_CASE]" >&2
  exit 64
fi
cd "$(dirname "$0")/../../.."
mkdir "$1"
out=$(cd "$1" && pwd)
scratch=$(mktemp -d /tmp/candybar-visible.XXXXXX)
trap 'rm -rf "$scratch"' EXIT
macos=$(sw_vers -productVersion)
if (( ${macos%%.*} < 14 )); then
  echo "the native display-link benchmark needs macOS 14 or newer" >&2
  exit 1
fi
# Keep the baseline reproducible, including new fixture sources. Limit the
# snapshot to the build and benchmark inputs so unrelated checkout files
# never enter the results or Git's object database.
GIT_INDEX_FILE="$scratch/index" git read-tree HEAD
GIT_INDEX_FILE="$scratch/index" git add -A -- src resources bar-window-native patches \
  scripts/bench scripts/bar-web scripts/lib scripts/import-zones.mjs \
  package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json tsconfig.browser.json tsdown.config.ts
GIT_INDEX_FILE="$scratch/index" git diff --cached --binary HEAD >"$out/working.patch"
native=()
for file in bar-window-native/*.swift; do
  if [[ $file != */main.swift ]]; then native+=("$file"); fi
done
swiftc -O -target "$(uname -m)-apple-macos14.0" -o "$scratch/panel" "${native[@]}" bar-window-native/tests/TestDisplay.swift scripts/bench/visible-window/native/*.swift
pnpm build >"$out/build.log" 2>&1
cp -R dist/bar-window "$scratch/page"
cp scripts/bar-web/bench/marker.js "$scratch/page/"
sed -i '' 's|</head>|<script defer src="marker.js"></script></head>|' "$scratch/page/index.html"
git rev-parse HEAD >"$out/revision"
system_profiler SPDisplaysDataType >"$out/displays.txt"
{ pmset -g batt; pmset -g custom; } >"$out/power.txt"
uptime >"$out/load-before.txt"
sw_vers >"$out/os.txt"
# Isolated daemon sockets must fit sockaddr_un even under a long macOS TMPDIR.
status=0
TMPDIR=/tmp caffeinate -di node --require ./scripts/lib/version-stamp.cjs --import tsx \
  scripts/bench/visible-window/run.ts "$scratch" "$out" "${2:-30}" || status=$?
uptime >"$out/load-after.txt"
if [[ -f "$out/all/stats.json" ]]; then
  python3 scripts/bench/visible-window/report.py "$out" || status=1
fi
exit "$status"
