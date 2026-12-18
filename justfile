# Full local deploy: build the bundle and stage the native render-path
# binary. After this, a statusline launcher pointing at the checkout
# renders HEAD. On a machine without cargo, `pnpm install && pnpm build &&
# node dist/index.mjs record-host-bundle` is a complete (node-entry) deploy.
# The last step records this checkout as the host's bundle only when the
# statusLine's client, asked, names it, so a worktree's deploy never moves
# the host.
deploy:
    pnpm install
    pnpm build
    just install-rust
    node dist/index.mjs record-host-bundle

# Build the native render-path client and stage it at bin/cc-candybar-native.
# The committed bin/cc-candybar node shim stays untouched — the native binary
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

# Launch Claude with this checkout's statusline on the existing daemon.
# The checkout gets its own renderer name and Claude keeps its global settings.
claude:
    pnpm build
    CC_CANDYBAR_NAME="checkout-$(node -p 'require("node:crypto").createHash("sha256").update(process.cwd()).digest("hex").slice(0,12)')" claude --settings "$(node -p 'JSON.stringify({statusLine:{type:"command",command:JSON.stringify(process.cwd()+"/bin/cc-candybar"),refreshInterval:1}})')"
