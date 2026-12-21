# cc-candybar native render client

Tiny Rust binary that replaces `node dist/index.mjs` on the statusline render
hot path. Distributed via per-platform npm packages
(`@promptctl/cc-candybar-<platform>`) declared as `optionalDependencies` of
the main package. The installer places the matching binary at
`bin/cc-candybar` in the user's runtime directory.

## What it does

- **Render path** (default, when stdin has hook data): sends a framed
  `RenderRequest` to the daemon's Unix socket at `/tmp/cc-candybar-<uid>/socket`
  and prints the response. While the daemon starts, the client shows the last
  good frame or `Candybar · waiting for daemon…`. On timeout, it prints
  `Candybar timed out` and a command for reading the daemon log, below the
  last good frame if available. The next successful response replaces both.
  A failure's line stands under a backup row drawn from the hook itself
  (directory, model, context used, whichever the hook holds) wherever no last
  good frame is shown: with none saved, on a host start that was refused, and
  on a render the host refused.
- **Subcommands** (`install`, `daemon`, `daemon-stats`, `url-handle`,
  `install-url-handler`, `--help`): `execvp`s `node <bin>/../dist/index.mjs`
  and forwards argv. The binary stays minimal; complex logic lives in TS.

The render exchange has one 150 ms deadline covering connection, request,
response and any compatibility retry. The client waits for socket readiness
when a partial frame stalls and reads a buffered reply even after the peer
closes. The wire format matches the TypeScript client.
`scripts/check-protocol.mjs` (run in `prepublishOnly`) fails the publish if
`PROTOCOL_VERSION` ever drifts between this crate and `src/daemon/foundations/protocol.ts`.

## Build

```sh
cd rust-client
cargo build --release
# Binary at: target/release/cc-candybar (~365 KB stripped on aarch64-apple-darwin)
```

From a source checkout, `just deploy` builds and installs the full runtime.
`just install-rust` only builds `bin/cc-candybar-native` in the checkout.
Existing statusline commands that name that path forward to the installed
client. Use an isolated `CC_CANDYBAR_SOCKET` for local client tests.

To test locally with the binary in its production layout (so the
`<bin>/../dist/index.mjs` resolution works):

```sh
mkdir -p /tmp/cc-cb/bin
cp rust-client/target/release/cc-candybar /tmp/cc-cb/bin/
ln -s "$PWD/dist" /tmp/cc-cb/dist
echo '{"session_id":"x","workspace":{"project_dir":"'$PWD'"},"model":{"id":"x","display_name":"x"}}' \
  | /tmp/cc-cb/bin/cc-candybar
```

## Why Rust

The render path runs on every Claude Code statusline refresh — observed at
~9 req/s sustained. Node's startup (~85 ms) is the dominant cost; the
daemon itself responds in ~5 ms. Replacing the relay process with a native
binary drops end-to-end latency from ~100 ms to ~40 ms (measured on
`aarch64-apple-darwin`). Rust was chosen over Go for binary size (~370 KB
vs ~3 MB) since this lands in every user's `node_modules` four times over.

## Source layout

```
rust-client/
├── Cargo.toml          opt-level=z, LTO, strip — minimum size
├── Cargo.lock          committed (binary crate, reproducible builds)
└── src/
    └── main.rs         single file, ~250 lines
```
