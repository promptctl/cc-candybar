#!/bin/sh
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
swiftc -typecheck "$here"/*.swift
swiftc -o "$work/expectations" "$here/Geometry.swift" "$here/AdapterGeometry.swift" "$here/PanelOrder.swift" "$here/TabQuestion.swift" "$here/tests/main.swift"
"$work/expectations"

# Also exercise AppKit's cross-process window ordering on a Mac with a window
# server (including a locked desktop). This opens only test-owned windows.
if [ "${1:-}" = --window-server ]; then
    swiftc -o "$work/fixture" "$here/PanelOrder.swift" "$here/tests/stacking/main.swift"
    # Sibling sessions run one helper executable, distinct from the target app.
    cp "$work/fixture" "$work/panel-helper"
    "$work/fixture" "$work/panel-helper"
fi
