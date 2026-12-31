#!/bin/sh
# [LAW:one-way-deps] Build the historical package outside the checkout.
# The trials can see the installed exports and the pinned Rapier fork.
set -eu
src=$(CDPATH= cd "$(dirname "$0")" && pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
base=c3433c2a03da03cc381c05815b29174862e49481
mkdir "$scratch/build" "$scratch/consumer"
git archive --output="$scratch/v2.tar" "$base:packages/motion-v2"
tar -xf "$scratch/v2.tar" -C "$scratch/build"
cp "$src"/*.ts "$scratch/consumer/"
cd "$scratch/build"
npm install --ignore-scripts --no-fund --no-audit --prefer-offline --save-exact typescript@5.9.3
npm pack --silent --pack-destination ../consumer
cd ../consumer
printf '%s\n' '{"private":true,"type":"module"}' > package.json
npm install --ignore-scripts --no-fund --no-audit --prefer-offline --save-exact \
  ./promptctl-candymotion-0.1.0.tgz @promptctl/rapier2d-compat@0.21.0-promptctl.10 \
  typescript@5.9.3 @types/node@22.20.8
node_modules/.bin/tsc --strict --target es2023 --module nodenext --rewriteRelativeImportExtensions \
  --noEmitOnError --outDir out ./*.ts
node --test --test-concurrency=1 "$@" out/*.test.js
