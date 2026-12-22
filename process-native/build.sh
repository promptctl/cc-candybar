#!/bin/sh
set -eu
target=$1
headers=$(node -p 'require("node:path").resolve(process.execPath, "../../include/node")')
mkdir -p "$(dirname "$target")"
stage=$(mktemp -d "$(dirname "$target")/.process.XXXXXX")
trap 'rm -rf "$stage"' EXIT
# Node-API keeps this universal library usable across supported Node versions.
src=$(dirname "$0")
sh "$src/libgit2.sh" "$stage"
set -- -arch arm64 -arch x86_64 -mmacosx-version-min=12.0 \
  -O2 -Wall -Werror -DNAPI_VERSION=8 -I"$headers"
xcrun clang "$@" -c "$src/darwin.c" -o "$stage/darwin.o"
xcrun clang++ "$@" -std=c++17 -I"$stage/git/include" -bundle -undefined dynamic_lookup \
  "$stage/darwin.o" "$src/reading.cc" "$src/checkout.cc" "$src/services.cc" \
  -Wl,-sectcreate,__TEXT,__git2_license,"$stage/git/COPYING" \
  "$stage/static/libgit2.a" -lz -liconv -o "$stage/process.node"
for arch in arm64 x86_64; do lipo "$stage/process.node" -verify_arch "$arch"; done
otool -arch all -L "$stage/process.node" > "$stage/dependencies"
if grep -E '^[[:space:]]' "$stage/dependencies" | grep -Ev '^[[:space:]]+(/usr/lib/|/System/Library/)'; then
  echo "Unexpected runtime dependency in process reader" >&2
  exit 1
fi
HOME="$(cd "$stage" && pwd)" XDG_CONFIG_HOME="$(cd "$stage" && pwd)" \
  node "$src/../scripts/check-process-reader.cjs" "$stage"
mv "$stage/process.node" "$target"
