#!/usr/bin/env bash
# The Mac apps' manifest: the key their build was saved under, then each
# file's sha256 and the name it ships under. The build attests it and every
# reader checks it, so the attestation binds the key and the bytes together.
# [LAW:one-source-of-truth] One script writes it for the build and its
# readers, so they agree on every byte.
#
#   manifest.sh <key> <file>...
set -euo pipefail
key=$1
shift
printf '%s\n' "$key"
for file in "$@"; do
  sum=$(shasum -a 256 "$file")
  printf '%s  %s\n' "${sum%% *}" "$(basename "$file")"
done
