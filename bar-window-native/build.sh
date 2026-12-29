#!/bin/sh
# An unchanged helper keeps its Accessibility identity on updates.
set -eu
# Hash and compile the Swift sources in the same order on build and release hosts.
export LC_ALL=C
out="${1:?usage: build.sh <output-binary> [--shatter-timing]}"
case "${2:-}" in
    --shatter-timing) set -- -D SHATTER_TIMING ;;
    "") set -- ;;
    *) echo "Unknown build mode: $2" >&2; exit 64 ;;
esac
here="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$(dirname "$out")"
work="$(mktemp -d "$(dirname "$out")/.bar-window.XXXXXX")"
trap 'rm -rf "$work"' EXIT
(cd "$here" && shasum -a 256 ./*.swift build.sh renderer.entitlements) > "$work/inputs"
printf '%s\n' "$@" >> "$work/inputs"
shasum -a 256 < "$work/inputs" > "$work/digest-line"
cut -d ' ' -f 1 "$work/digest-line" > "$work/source"
adapter="$(dirname "$out")/terminal-adapters/kitty_geometry.py"
mkdir -p "$(dirname "$adapter")"
if ! cmp -s "$here/../resources/terminal-adapters/kitty_geometry.py" "$adapter"; then
    cp "$here/../resources/terminal-adapters/kitty_geometry.py" "$work/kitty_geometry.py"
    mv -f "$work/kitty_geometry.py" "$adapter"
fi
if [ -x "$out" ] && cmp -s "$work/source" "$out.source" && codesign --verify "$out" 2>/dev/null; then
    exit 0
fi
build_slice() {
    arch=$1
    shift
    swiftc -O "$@" -module-name CCCandybarWindow -target "${arch}-apple-macos12.0" \
        -o "$work/$arch" "$here"/*.swift
}
# [LAW:no-ambient-temporal-coupling] Compile the independent slices together.
# Both must finish before lipo reads them or the exit trap removes their files.
build_slice arm64 "$@" &
arm=$!
build_slice x86_64 "$@" &
intel=$!
status=0
wait "$arm" || status=$?
wait "$intel" || status=$?
if [ "$status" -ne 0 ]; then exit "$status"; fi
lipo -create "$work/arm64" "$work/x86_64" -output "$work/helper"
# JavaScriptCore otherwise interprets the packaged renderer on Apple silicon.
codesign --force --sign - --identifier com.cccandybar.window --timestamp=none \
    --entitlements "$here/renderer.entitlements" "$work/helper"
codesign --verify "$work/helper"
chmod 0755 "$work/helper"
# A valid signature alone cannot prove the loader can execute the image.
if "$work/helper" 2>"$work/usage"; then
    exit 1
else
    test "$?" -eq 64
    grep -q '^usage: cc-candybar-window' "$work/usage"
fi
mv -f "$work/helper" "$out"
mv -f "$work/source" "$out.source"
