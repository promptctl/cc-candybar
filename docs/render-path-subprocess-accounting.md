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

Native panel placement shares the host's existing `frames.visibility`
connection per tmux server. Opening another session or moving its panel uses
the same observation. The `bar-pane.tmux` category belongs to a separate
physical strip. Git, foreground process checks and other fact reads have
their own launch sites and can still occur during a poll.
