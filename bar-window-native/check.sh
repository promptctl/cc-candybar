#!/bin/sh
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
# Compile the production helper against one entry point. The entry point stands in
# for the helper's own main.swift; the swiftc arguments before it come first, and
# every other production source follows it.
helper_with() {
    entry="$1"
    shift
    set -- "$@" "$entry"
    for source in "$here"/*.swift; do
        if [ "$source" != "$here/main.swift" ]; then set -- "$@" "$source"; fi
    done
    swiftc -target "$(uname -m)-apple-macos12.0" "$@"
}
# Compile the helper with its test entry point and leave the desktop alone.
check_helper() {
    helper_with "$here/tests/main.swift" "$here/tests/TestDisplay.swift" -o "$work/expectations"
    "$work/expectations"
}
swiftc -target "$(uname -m)-apple-macos12.0" -typecheck "$here"/*.swift
# The direct-panel harness and its #if DIRECT_PANEL_TEST block compile only with that
# flag, which no other step defines. This typecheck is the only compile check of them.
helper_with "$here/tests/direct-panel/main.swift" -typecheck -D DIRECT_PANEL_TEST
swiftc -o "$work/wire" "$here/WindowWire.generated.swift" "$here/tests/window-wire/main.swift"
"$work/wire"
check_helper

# Exercise the actual staged JS bridge with a private Unix socket on macOS.
if [ "${1:-}" = --relay ]; then
    page="${2:?usage: check.sh --relay <built bar-window directory>}"
    swiftc -o "$work/renderer" "$here"/*.swift
    python3 "$here/tests/relay/run.py" "$work/renderer" "$page"
fi
