# Render-path subprocess accounting

Run `cc-candybar daemon-stats` and read the `subprocesses` section. It shows
how many spawn attempts the daemon has recorded, how many it recorded in the
last minute, and their categories. `inFlight` counts metered launch operations
that have started and have yet to end. A detached child can outlive that
operation. Use the category to see which work attempted a spawn.
[Stats output](../src/daemon/client-stats.ts)

## Where processes start

Node runtime code requests a process through the launcher. The launcher applies
its policy. The daemon supplies its stats handle to record launches by category.
The system spawner starts the child. ESLint restricts the runtime's `node:child_process`
import to that adapter.
[Launcher](../src/proc/launch.ts) · [System spawner](../src/proc/spawner.ts) · [Import rule](../eslint.config.mjs)

Each request names a category from `LAUNCH_CATEGORIES`. To see the current count
and names, run this from the repository root with the project dependencies installed.
[Category declarations](../src/proc/launcher.ts)

```sh
pnpm exec tsx -e 'import { LAUNCH_CATEGORIES as categories } from "./src/proc/launcher.ts"; console.log(categories.length, categories.join(", "))'
```

The git spawn budget suite counts git invocations for a repository read on a
cache miss.
[Git spawn budget tests](../test/integration/git-spawn-budget.test.ts)

## What a startup count includes

The managed native statusline client sends a warm poll directly to the daemon.
If no daemon is available it can start one. On the default socket the host
checks process start times while acquiring its lease. The released macOS
build reads the kernel through a universal Node-API module. Linux reads
procfs. Both produce the same UTC start token as older leases. A macOS
source checkout without the built module uses the command probes. Build
it with `just install-process-reader` or as part of `just build`.

The initial macOS memory sample reads the host's physical footprint
directly. Later samples still include the renderer and its WebKit processes.
The process launcher's independent `awk` guard starts with the first renderer.
It watches a pipe and can kill orphaned process groups even if a renderer
is stopped when the daemon dies. That launch precedes metered work.
Count service and renderer starts, early probes and descendants separately
when measuring a cold invocation. A local backup can reach the terminal while
the renderer is still starting. Verify the configured output and renderer
identity before counting a fast answer.

To confirm which session owns a pane, Candybar needs the terminal's
foreground group and the parent chain from the reported process to the
pane root. The macOS module reads these together with `KERN_PROC_TTY`.
If the read fails or exceeds 128 processes, ownership stays unconfirmed
until another report. Linux and source builds without the module use
`ps` in the `process-fingerprint` category. They group nearby reports
for 75 ms and wait for any previous scan to finish. Each group gets a
snapshot taken after its last request.

Native panel placement shares the host's existing `frames.visibility`
connection per tmux server. Opening another session or moving its panel uses
the same observation. The `bar-pane.tmux` category belongs to a separate
physical strip.

A session's first poll can read Git, tmux names and configured shell values
that the daemon already holds. A missing value stays pending. An idle repo
that changed under its watch stays pending too, so its old PR link cannot
appear on the new branch. The renderer can select the right feed immediately.
The collector takes command references and starts new tmux observation after
the first delivered reply. If every initial client goes away, it does so
when the last attempt settles, using the latest configuration. This also
lets a subscribed display update without waiting for a second poll.

An explicit launch that warms a session before it has a client still fetches
its facts. A new renderer engine can still require its own service. Ordinary
polls, watches and refresh timers can still cause commands to run. Separate
those costs from work started to serve a session's first request.
