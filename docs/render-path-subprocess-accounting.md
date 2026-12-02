# Render-path subprocess accounting

Run `cc-candybar daemon-stats` and read the `subprocesses` section. It shows
the daemon's total launches, children in flight, launches in the last minute,
and activity by category. Use the category to identify which work started a
process. A change in the total alone cannot attribute a launch to a draw.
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
