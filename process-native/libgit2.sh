#!/bin/sh
set -eu
# [LAW:one-source-of-truth] Both just deploy and the attested Mac build use
# this exact source. Only the static library travels in the Node-API module.
stage=$1
version=1.9.7
sha256=1a4fbe7589e814777ae76b64734ad80f4ecad22cd33a22682a2aaea4ae5375e7
curl -fsSL --retry 2 --connect-timeout 10 --max-time 60 \
  "https://github.com/libgit2/libgit2/archive/refs/tags/v$version.tar.gz" -o "$stage/git.tar.gz"
(cd "$stage" && echo "$sha256  git.tar.gz" | shasum -a 256 -c -)
mkdir "$stage/git"
tar xzf "$stage/git.tar.gz" --strip-components 1 -C "$stage/git"
cmake -S "$stage/git" -B "$stage/static" \
  '-DCMAKE_OSX_ARCHITECTURES=arm64;x86_64' -DCMAKE_OSX_DEPLOYMENT_TARGET=12.0 \
  -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DBUILD_CLI=OFF -DBUILD_TESTS=OFF \
  -DUSE_HTTPS=OFF -DUSE_SSH=OFF -DREGEX_BACKEND=regcomp_l
cmake --build "$stage/static" --parallel 3 --target libgit2package
