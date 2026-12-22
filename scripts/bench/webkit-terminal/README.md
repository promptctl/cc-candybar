# WebKit terminal comparison

What the WebKit renderer costs to answer terminal statuslines, on a fixed workload, for comparing one build with another. It reports and judges nothing: no threshold, no gate, and no test runs it.

## Record the workload

```sh
pnpm build
pnpm exec tsx scripts/bench/webkit-terminal/record.ts --out workload.json
```

An isolated daemon draws 19 sessions on a Node renderer, and `cc-candybar record` keeps the renderer turns its host sends: the boot, a start that holds every session, then each session's context, request and effect receipt. A recorded workload replays only on builds whose renderer wire reads it. When the wire changes, record again with the older build and replay that file on both builds, so the two builds answer the same lines. The file holds the recording shell's PATH and home directory.

## Replay it

```sh
pnpm exec tsx scripts/bench/webkit-terminal/run.ts --workload workload.json --panels none
```

`run.ts` stages a private copy of `dist/bar-window` (or `--dist`), builds the direct-panel helper (or reuses `--helper`), and serves the renderer over its own socket. Each session asks for one statusline a second, the sessions evenly spaced, and the driver sends one input at a time, as the host's mailbox does. `--panels` chooses what the opener page holds: `none`; `ready`, one session's panel shown; `sized`, every session's panel attached and sized but never shown; `shown`, every session's panel shown. No panel is placed on a display, because the helper has no terminal to place one over. `--engine node` sends the same lines to the Node renderer process as a control.

The report holds CPU time by process over the measured window (the helper, and the opener's and renderer's WebContent processes), reply latency from a statusline's context to its request's answer, the renderer's own turn time, failures, and the distinct frames each session drew, so two builds' reports compare session by session. WebKit's GPU and networking services aren't counted, and the driver stands in for the host.

The warmup defaults to a minute. JavaScriptCore is still compiling hot code after a few seconds: at zero panels a 5 s warmup read about a tenth more renderer CPU than a 60 s one.

The renderer page settles into one of two garbage-collection regimes and keeps it for the whole run: Eden collections alone, or Eden collections plus JavaScriptCore's timer-driven full collections, marked in parallel on its heap helper threads. Either build lands in either regime. On this workload they differ by about 2 CPU-s per 20 s of renderer time, and the full-collection regime also raises reply p95. A single run per build therefore compares regimes, not builds: alternate the builds over several runs each, and compare runs in the same regime.

## The host's share

```sh
pnpm exec tsx scripts/bench/webkit-terminal/host.ts --workload workload.json --out host-report
```

The replay has no host, so `host.ts` asks the workload's sessions for the same bar from the isolated daemon the workload is recorded from, at the same pace, and reports the daemon's CPU and each process it started. The daemon runs from this checkout's source, so a build's host is measured from that build's checkout.
