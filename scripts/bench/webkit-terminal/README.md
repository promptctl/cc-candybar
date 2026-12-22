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
pnpm exec tsx scripts/bench/webkit-terminal/run.ts --workload workload.json --panels none --warmup 60
```

`run.ts` stages a private copy of `dist/bar-window` (or `--dist`), builds the direct-panel helper (or reuses `--helper`), and serves the renderer over its own socket. Each session asks for one statusline a second, the sessions evenly spaced, and the driver sends one input at a time, as the host's mailbox does. `--panels` chooses what the opener page holds: `none`; `ready`, one session's panel shown; `sized`, every session's panel attached and sized but never shown; `shown`, every session's panel shown. No panel is placed on a display, because the helper has no terminal to place one over. `--engine node` sends the same lines to the Node renderer process as a control.

The report holds CPU time by process over the measured window (the helper, and the opener's and renderer's WebContent processes), reply latency from a statusline's context to its request's answer, the renderer's own turn time, failures, and how many distinct frames each session drew. WebKit's GPU and networking services aren't counted, and the driver stands in for the host.

Warm up for at least a minute. JavaScriptCore is still compiling after a few seconds, and a 5 s warmup read about twice the renderer CPU of a 60 s one on the many-panel case.
