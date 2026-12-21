# Install the checked-out commit, including the Mac app.
deploy:
    #!/bin/sh
    set -eu
    # [LAW:no-ambient-temporal-coupling] A legacy host can still be running
    # out of this checkout. Leave its files alone until install can roll back.
    stage=$(mktemp -d "${TMPDIR:-/tmp}/candybar-deploy.XXXXXX")
    trap 'rm -rf "$stage"' EXIT
    commit=$(git rev-parse HEAD)
    echo "Deploying $commit"
    git archive -o "$stage/source.tar" "$commit"
    tar -xf "$stage/source.tar" -C "$stage"
    (cd "$stage" && just build)
    CC_CANDYBAR_DEPLOY_CHECKOUT="$PWD" node "$stage/dist/index.mjs" install

# Build all local artifacts without changing the installed runtime.
build:
    pnpm install --frozen-lockfile
    pnpm build
    just install-rust
    if [ "$(uname -s)" = Darwin ]; then just install-process-reader install-bar-window install-url-handler; fi

install-process-reader:
    ./process-native/build.sh bin/cc-candybar-process.node

# Build the native render-path client and stage it at bin/cc-candybar-native.
# The committed bin/cc-candybar launcher stays untouched — the native binary
# is a separate, gitignored artifact. CI stages release binaries into the
# per-platform npm packages instead (see .github/workflows/release.yml).
# The build is stamped with the digest of the crate's source (Cargo.toml,
# Cargo.lock, src/), so the bench can match the binary to the source it was
# built from. `cargo metadata` settles Cargo.lock before the digest is taken,
# and `--locked` refuses a build that would change it after.
install-rust:
    cd rust-client && cargo metadata --format-version 1 >/dev/null && digest="$(../node_modules/.bin/tsx ../scripts/crate-digest.ts .)" && CC_CANDYBAR_RUST_SOURCE="$digest" cargo build --release --locked
    ./node_modules/.bin/tsx scripts/stage-executable.ts rust-client/target/release/cc-candybar bin/cc-candybar-native
    @file bin/cc-candybar-native
    @echo "Native binary staged at bin/cc-candybar-native."

# Build the URL handler app binary (url-handler/) and stage it at
# bin/cc-candybar-url-handler-native, where `cc-candybar install` run from this
# checkout wraps it in the app bundle. CI builds the release copy into the
# darwin npm packages instead (see .github/workflows/release.yml).
install-url-handler:
    ./url-handler/build.sh bin/cc-candybar-url-handler-native
    @echo "URL handler binary staged at bin/cc-candybar-url-handler-native."

# Compile the macOS terminal geometry and panel helper for a checkout.
install-bar-window:
    ./bar-window-native/build.sh bin/cc-candybar-window
