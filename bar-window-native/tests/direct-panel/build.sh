#!/bin/sh
# The tests stage the same helper in isolated bundles. Only terminal discovery
# and the probe use fixture sources. The panel and its relay are production Swift.
set -eu
output="${1:?usage: build.sh <output-binary>}"
fixture_dir="$(cd "$(dirname "$0")" && pwd)"
native_dir="$(cd "$fixture_dir/../.." && pwd)"
bench_dir="$native_dir/../scripts/bench/visible-window/native"
set --
for source in "$native_dir"/*.swift; do
    case "${source##*/}" in
        main.swift) continue ;;
    esac
    set -- "$@" "$source"
done
exec swiftc -D DIRECT_PANEL_TEST -o "$output" "$@" "$native_dir/tests/TestDisplay.swift" "$bench_dir/FixtureTerminal.swift" \
    "$bench_dir/MarkerCapture.swift" "$fixture_dir/main.swift"
