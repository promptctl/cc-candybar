#!/bin/sh
# The tests stage the same helper in isolated bundles. Only the probe and the
# terminal-less observer are fixture sources. The panel and its relay are production Swift.
set -eu
output="${1:?usage: build.sh <output-binary>}"
fixture_dir="$(cd "$(dirname "$0")" && pwd)"
native_dir="$(cd "$fixture_dir/../.." && pwd)"
set --
for source in "$native_dir"/*.swift; do
    case "${source##*/}" in
        main.swift) continue ;;
    esac
    set -- "$@" "$source"
done
swiftc -target "$(uname -m)-apple-macos12.0" -D DIRECT_PANEL_TEST -o "$output" "$@" "$fixture_dir"/*.swift
codesign --force --sign - --entitlements "$native_dir/renderer.entitlements" "$output"
