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

The macOS build uses [libgit2 1.9.7](https://github.com/libgit2/libgit2/tree/v1.9.7)
on the native work queue. The [build](../process-native/libgit2.sh) checks
the archive digest and links the library statically. The module includes
the [libgit2 license](https://github.com/libgit2/libgit2/blob/v1.9.7/COPYING).
The portable reader uses the Git CLI. The spawn budget suite counts
its invocations per cache miss.
[Git spawn budget tests](../test/integration/git-spawn-budget.test.ts)

## What a startup count includes

The managed native statusline client sends a warm poll directly to the daemon.
If no daemon is available it can start one. On the default socket the host
checks process start times while acquiring its lease. The released macOS
build reads the kernel through a universal Node-API module. Linux reads
procfs. Both produce the same UTC start token as older leases. A macOS
source checkout without the built module uses the command probes. Build
it with `just install-process-reader` or as part of `just build`.

The macOS reader samples each process's physical footprint with
`proc_pid_rusage`. It checks WebKit service ownership before and after
sampling. If macOS cannot provide the extension host, the daemon logs the
failure and consults the helper’s launchd domain through `launchctl`.
A checkout without the native module also uses `footprint`.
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
until another report. On Linux the daemon groups requests for 75 ms,
then reads the foreground group, controlling device and ancestry from
`/proc/<pid>/stat` in batches of 16 files. A closed terminal drops out of
that scan. Each group gets a snapshot taken after its last request.
A source build without a kernel reader still uses `ps` under
`process-fingerprint`.

## What a live poll can start

The daemon shares one `frames.visibility` control client per referenced
tmux socket. The client opens on demand and closes with its last user.
This is an attached client even for a terminal-only bar. It counts in
`session_attached` and runs `client-attached` hooks. It ignores window
sizing, receives no pane output and leaves the session environment alone.

The 30-second name refresh and fresh managed-pane searches use that
connection. Only visibility users subscribe to the layout. tmux resolves
the session name for a linked pane. A failed search leaves ownership
unknown. Only a successful empty result establishes that a strip is
missing. Explicit splits and retirements still run guarded commands
under `lane.tmux`. The separate physical strip has its own
`bar-pane.tmux` work.

On a first poll or a change of repository, pane or shell input, the
renderer can use facts that the daemon already holds. A missing value
stays pending, as does a repository that changed while idle, so its old
PR link cannot appear on the new branch. Existing references remain
active. The daemon takes new command references and starts observation
of a new server once the latest reply reaches its client or the last
attempt ends. Subscribed displays can then update without another poll.

A launch that explicitly warms a session can fetch its facts before a
client connects. The installed Mac reader watches working files, Git
operation markers, HEAD, the index and relevant refs. It batches file saves
until 1.5 seconds of quiet or 30 seconds of continuous writes. A healthy
watch has a five-minute recovery read. The portable reader, home-directory
checkouts and failed watches keep the 30-second period.

On macOS the native checkout supplies the branch or explicit PR number
for a GitHub API request. With no `GH_TOKEN` or `GITHUB_TOKEN`, the first
lookup shares one `gh auth token` call across checkouts. A change to the
CLI account file or a rejected token invalidates that credential. The
portable reader uses `gh pr view`. GitLab uses `glab`. Renderer startup
and configured shell commands can still start processes. Use request
delivery times alongside the counters to distinguish them.

## Checking the change

In a 100-second recording of v1.308.0, 29 active sessions produced
3,002 plain replies, 168 `lane.tmux` launches and 90 `tmux` launches.
One session reported alternating source panes each second. Each return
required fresh discovery. To compare releases, take two snapshots on the
same daemon PID spanning at least three name refreshes.

```sh
cc-candybar daemon-stats --json | jq '{pid, version, requests, launches: .subprocesses.byCategory, tasksThrew}'
```

Check the deltas for `tmux`, `lane.tmux`, `frames.visibility` and
`process-fingerprint` alongside missed replies. A stable server with no
strip mutations should have zero launches in all four categories.
A newly referenced server or a reconnect can add a control client.
The [held-delivery test](../test/integration/daemon-window-lane-e2e.test.ts)
changes the working directory and tmux server during overlapping polls.
The [private-server test](../test/integration/tmux-server-observer.test.ts)
checks names, discovery and connection lifetime against tmux.
