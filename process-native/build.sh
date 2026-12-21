#!/bin/sh
set -eu
target=$1
headers=$(node -p 'require("node:path").resolve(process.execPath, "../../include/node")')
mkdir -p "$(dirname "$target")"
stage=$(mktemp -d "$(dirname "$target")/.process.XXXXXX")
trap 'rm -rf "$stage"' EXIT
# Node-API keeps this universal library usable across supported Node versions.
xcrun clang -arch arm64 -arch x86_64 -mmacosx-version-min=12.0 \
  -Wall -Werror -DNAPI_VERSION=8 -I"$headers" -bundle -undefined dynamic_lookup \
  "$(dirname "$0")/darwin.c" -o "$stage/process.node"
node - "$stage/process.node" <<'NODE'
const mod = require(require("node:path").resolve(process.argv[2]));
const {parent, start} = mod.info(process.pid);
if (parent !== process.ppid || !(start > 0) || !(mod.footprint() > 0))
  throw Error("Could not read process identity and physical memory");
NODE
mv "$stage/process.node" "$target"
