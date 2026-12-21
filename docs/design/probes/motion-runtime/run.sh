#!/bin/sh
# Reruns every measured cell of docs/design/motion-runtime.md and leaves the
# reports in a fresh temporary directory. Opens no visible window: the frames
# probe's only on-display window has alpha 0 and ignores the mouse.
# Needs Google Chrome, Xcode's swiftc, Playwright's cached WebKit build 2388,
# and `pnpm install && pnpm build` at the repository root.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../../.." && pwd)
work=$(mktemp -d)
cp -R "$here/consumer" "$work/consumer"
pnpm --dir "$work/consumer" install --frozen-lockfile
pnpm --dir "$work/consumer" exec tsc -p tsconfig.json
pnpm --dir "$work/consumer" exec node build.mjs "$work/out"
# Expected to fail: plain esbuild has no loader for an imported .wasm.
if pnpm --dir "$work/consumer" exec esbuild src/wasm-import.ts --bundle --format=esm --outfile="$work/wasm-import.js" 2>"$work/wasm-import.err"; then
  echo "plain esbuild bundled the non-compat package; update motion-runtime.md" >&2
fi
pnpm --dir "$work/consumer" exec node drive.mjs "$work/out" >"$work/browsers.json"
(cd "$repo" && MOTION_PROBE_OUT="$work/out" ./node_modules/.bin/jest --config jest.process.config.js \
  --roots '<rootDir>/docs/design/probes/motion-runtime' --testMatch '**/*.probe.ts')
swiftc -o "$work/frames" "$here/webkit/frames.swift"
"$work/frames" "$work/out/iife/page.js" >"$work/frames.json"
swiftc -o "$work/loading" "$here/webkit/loading.swift"
"$work/loading" "$work/out/esm" >"$work/loading.json"
echo "reports in $work: out/sizes.json browsers.json out/embedded.json frames.json loading.json"
