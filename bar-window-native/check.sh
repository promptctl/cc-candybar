#!/bin/sh
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
# Compile the helper with its test entry point and leave the desktop alone.
check_helper() {
    set -- "$here/tests/main.swift" "$here/tests/TestDisplay.swift"
    for source in "$here"/*.swift; do
        if [ "$source" != "$here/main.swift" ]; then set -- "$@" "$source"; fi
    done
    swiftc -target "$(uname -m)-apple-macos12.0" -o "$work/expectations" "$@"
    "$work/expectations"
}
swiftc -target "$(uname -m)-apple-macos12.0" -typecheck "$here"/*.swift
swiftc -o "$work/wire" "$here/WindowWire.generated.swift" "$here/tests/window-wire/main.swift"
"$work/wire"
check_helper

# The cross-process stacking check opens windows during pnpm test:webkit.
if [ "${1:-}" = --window-server ]; then
    swiftc -o "$work/fixture" "$here/PanelOrder.swift" "$here/WindowWire.generated.swift" "$here/tests/TestDisplay.swift" "$here/tests/stacking/main.swift"
    # Sibling sessions run one helper executable, distinct from the target app.
    cp "$work/fixture" "$work/panel-helper"
    "$work/fixture" "$work/panel-helper"
    shift
fi

# Exercise the actual staged JS bridge with a private Unix socket on macOS.
if [ "${1:-}" = --relay ]; then
    page="${2:?usage: check.sh --relay <built bar-window directory>}"
    swiftc -o "$work/renderer" "$here"/*.swift
    python3 "$here/tests/relay/run.py" "$work/renderer" "$page"
fi
