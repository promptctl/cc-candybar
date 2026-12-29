<div align="center">

# CCCandybar

**Powerline statusline for Claude Code — daemon-backed, config-driven, zero-config-file required.**

![License:MIT](https://img.shields.io/static/v1?label=License&message=MIT&color=blue&style=flat-square)
[![npm version](https://img.shields.io/npm/v/@promptctl/cc-candybar?style=flat-square)](https://www.npmjs.com/package/@promptctl/cc-candybar)
[![Dependencies](https://img.shields.io/badge/dependencies-zero-brightgreen)](https://www.npmjs.com/package/@promptctl/cc-candybar)

<img src="images/demo-tui.gif" alt="CCCandybar TUI Mode Demo" width="600"/>

</div>

**[Try cc-candybar in your browser →](https://promptctl.github.io/cc-candybar/main/)** Replay a simulated Claude Code session with the real daemon. [Compare working recipes](https://promptctl.github.io/cc-candybar/main/#recipes), [build a bar](https://promptctl.github.io/cc-candybar/main/?recipe=builder#demo) and download the JSON5 for your terminal. [Agent guide and source files](https://promptctl.github.io/cc-candybar/main/llms.txt)

## What it is

CCCandybar is a statusline renderer for [Claude Code](https://docs.anthropic.com/en/docs/claude-code). It shows session cost, context usage, git status, model info, rate-limit utilization, and more, configured through a JSON5 DSL with hot-reloading.

A background daemon caches git state, usage data, and per-session values across concurrent Claude Code sessions. The renderer connects to the daemon over a Unix socket, so every invocation is fast (~50ms budget) and stateful.

## Quick start

```bash
pnpm dlx @promptctl/cc-candybar@latest install
```

The installer links `cc-candybar` and its short name `cndy` to the installed client in `~/.local/bin`. It leaves existing commands alone. Put that directory first on your PATH. If a shell remembers an older global command, run `hash -r` once or open a new shell.

Use npm for a published build or [deploy a checkout](#developing-against-a-checkout) for local changes. Both replace the same per-user installation. GitHub release tags contain source and a changelog.

pnpm 11 delays freshly published packages (`minimumReleaseAge`), so on or near a release day `@latest` can silently resolve to an older version. `install` compares what it staged against the registry and warns when it is behind; to get a specific release immediately, name it: `pnpm dlx @promptctl/cc-candybar@<version> install`.

That single command (re-run it any time to update to the latest release):

1. Stages the runtime at a stable path independent of any package-manager cache — `~/Library/Application Support/CCCandybar/` on macOS, `$XDG_DATA_HOME/cc-candybar/` on Linux — as `bin/cc-candybar` (the native statusline client when available, with a Node.js fallback) beside `dist/index.mjs` (the daemon and CLI) and the portable renderer module that the CLI imports.
2. On macOS, builds `~/Applications/CCCandybarURLHandler.app` and registers the `cc-candybar://` URL scheme with Launch Services.
3. Configures the statusline in `~/.claude/settings.json` and checks that it reaches the installed runtime. The installer preserves custom commands unless you use `install --force`. Managed settings take precedence and leave your personal settings alone. If a command points elsewhere, the report identifies the settings file and both paths.

On an upgrade, install prepares the new runtime and signs the macOS app while the previous installation remains available. A second installer reports which process is active. If that process is killed, the next installer recovers its filesystem changes before reading settings. It restores interrupted publications and cleans up backups from a completed publication.

Install creates a missing settings file. If an existing settings file is blank, malformed, or has an invalid statusline declaration, install reports the path and leaves the file intact.

The installer runs the staged statusline client before committing the upgrade. If the client cannot start or identifies the wrong bundle, the installer restores the previous files and reports any path it could not restore. If the staged client works but a custom statusline command fails verification, the runtime stays installed. The installer prints the command, its settings file, and the error so you can correct it and run install again.

Restart Claude Code. The statusline appears with the bundled default layout — an identity row (host, directory, gitaculous) over a status row (model, context, autocompact, cacheTimer, block, weekly, activity). On macOS, Cmd-clicking clickable cells fires `cc-candybar://` URL verbs that the daemon dispatches (via the URL handler registered in step 2).


- **Segments** adds generated candy names to the normal bar flow. Toggle **+16** to add 16 segments or **x4** to quadruple the number of content segments authored in this preset, including hidden segments and those in closed groups. When both are on, **x4** applies after **+16** in either click order. Toggle both off or leave Debug to restore your bar.
- **Animation** previews the current bar, including any extra segments. Pick an example, then try a different speed and choose **↻ Replay last** to see the same motion at 1×, ½× or ¼×. Juiced and Tmux Pane share the ANSI animations. WebKit also previews pixel transitions and effects. Collapse **Animation ▾** to keep testing the same layout with the other tools.

Preview choices leave your settings and edits alone.

**Choose an animation.** Under **🍫 → 🎨 look**, choose **startup** for ANSI or **switch** for the handoff between WebKit and Juiced. **Auto** scrambles labels in reading order on both Juiced and Tmux Pane. Choose **Type In · reverse** for the previous pane entrance. Preview the choice, pick **Off** to skip that event, or use **💾 save** to keep it. [Try a clickable recovery and see all choices](docs/interaction-authoring.md#choose-an-entrance-and-a-switch).

**Plain clicks over SSH with tmux.** On the machine running Claude Code, use tmux with mouse mode enabled and support for `mouse_hyperlink`. Run `cc-candybar tmux-clicks | tmux source-file -` inside tmux, then left-click 🍫 in the native statusline to open the menu. The terminal sends its ordinary mouse event over SSH. tmux forwards the signed link to Candybar on that host. This needs no software on the connecting machine. Actions such as opening a file take place on the SSH host. To load the binding on server startup, add `run-shell 'cc-candybar tmux-clicks | tmux source-file -'` to the host's tmux config. The binding uses the standard `MouseDown1Pane` action for other clicks. If you have customized that key, use your existing action in the final branch of the printed binding.

**Cmd-click over SSH on macOS.** A Cmd-click opens on the Mac the terminal is on. On the SSH host run `cc-candybar ssh-config ALIAS`, where ALIAS is the `Host` your Mac uses, and add the lines it prints to the Mac's `~/.ssh/config`. Run `cc-candybar install` on the Mac to set up the URL handler and forward directory. Copy links use the Mac’s clipboard. Open-in-editor links open the remote path in VS Code on the Mac through Remote - SSH. If your forward's socket filename contains only the key ID, regenerate its stanza and reconnect so the filename includes the SSH host alias.

While Candybar starts, the statusline shows **Candybar · waiting for daemon…**. If a render times out, the bar shows a `tail` command you can run in your terminal to read the daemon log. The command works even while the daemon is unresponsive. The next successful render replaces the message. When the daemon gives no bar and none is saved from earlier in the session, Candybar draws a one-line backup above the message with the directory, the model and the context used.

For a missed poll, look up the request number in `poll-misses.log` beside `daemon.log`. Each warning ends with a JSON record. `own` shows the poll's waits and turns. `mailboxes` shows which turns were running, how many inputs were queued by kind, and how many earlier turns fell outside the history. A large `hopMs` beside a small `turnMs` means most of the delay was outside the renderer's measured work. `landingMs` measures the host's work after each answer. The file rotates separately at 5 MiB and keeps three previous files.

## Customization

Config layers load in this order, with each layer overriding the ones before it.

1. The bundled defaults.
2. Your user config at `$XDG_CONFIG_HOME/cc-candybar/config.json5` (defaults to `~/.config/cc-candybar/config.json5`).
3. `<project>/.cc-candybar.json5`.
4. `<project>/.cc-candybar.local.json5`, for personal project settings.

`--config PATH` selects a different user config. Approved project and local settings and repository plugins still load. `CC_CANDYBAR_CONFIG` supplies the user path when neither config flag is set. Relative paths are resolved from the statusline client's working directory, and `~` expands to the client's home. If the named file is missing, the bar shows a warning and watches for the file to appear.

`--config-only PATH` loads the named file over the bundled defaults. It skips project config, auto-discovered repository plugins, and project trust prompts. Installed plugins and definitions explicitly listed in the named file remain available.

The bar writes to the layer you pick when saving. You can save to your user file, the shared project file, or the local project file. Candybar adds the local file to the repository's `info/exclude`. If a higher layer sets the same value, the bar names that file when it refuses the write. When one config file has an error, the bar names that file and its error and keeps drawing from every other file, and Save still writes to the files that load. A save that would leave a file out of the bar is refused, naming it. While a file cannot be read, saving a new preset is unavailable, because its name must not clash with one that file holds. Your draft stays available.

Candybar asks once per project before loading its shared config, local config, or plugins in `.cc-candybar/plugins/`. Until you choose Approve or Decline, the bar uses your own config. Your choice covers later edits and additions, every renderer, daemon restarts, and linked Git worktrees. A saved project decision takes precedence over an older answer for one of its worktrees. A checkout with a separate Git directory, such as a submodule, keeps its own decision.

To ask again, remove the project's entry from `$XDG_STATE_HOME/cc-candybar/repo-configs/repo-configs.json`. The default path is `~/.local/state/cc-candybar/repo-configs/repo-configs.json`.

JSON is a strict subset of JSON5, so the same parser handles both — `.json5` is the documented format (supports inline comments, trailing commas, unquoted keys), `.json` is the legacy/compat extension. When both exist at the same location, `.json5` wins and the bar shows a persistent warning so you can remove the shadowed duplicate.

The file **merges onto the bundled default**, so it declares only what differs. `globals` merge per field; the named sections (`variables`, `segments`, `actions`, `helpers`, …) merge by name, your entry winning; `root` merges per named row (`identity` and `status` in the bundled default; a whole tree at `root` replaces every row). The bundled default is `src/config/default-dsl-config.ts`, and fuller starting points live under `examples/`.

The running bar shows config and source diagnostics under `⚠`. From a source checkout, run `./plugin/bin/preview.sh --config-only=/path/to/config.json5` to draw the named file in a sample session. Use a real Claude Code session to exercise its environment, sources and clicks. `cc-candybar schema` prints the config schema for editor tooling.

Open the diagnostics indicator to read a message. The arrows at the right move one screen at a time and the track jumps within the message. **Auto-scroll** moves one line per second, or one line every two seconds at **slow** speed. It stays checked at the end. The bottom toolbar lets you return to the top, switch messages, or copy the complete diagnostic. **✕** closes the viewer.


```json5 check:pass
// A theme, one new segment, and the row it joins. Everything else — the
// identity row, every other segment and variable — is inherited.
{
  globals: { palette: 'catppuccin-mocha' },
  variables: {
    clock: { kind: 'time', layout: '15:04' }, // Go reference-time layout, re-read every second
  },
  segments: {
    clock: { template: '{{ .clock }}' },
  },
  root: { rows: { status: { h: ['model', 'context', 'clock'] } } },
}
```

Saving the file triggers a hot-reload of every active session.

### Physical motion playground

**CandyMotion v2** is the [approved direction for physical motion](https://github.com/promptctl/cc-candybar/blob/main/design-docs/motion-v2/README.md). It will give authors typed building blocks for composing simulations in live applications. The new library will be developed independently in this repository. The playground below uses the existing package.

[Split Star](https://promptctl.github.io/cc-candybar/main/split-star.html) replays four measured Rapier trials. Compare the moment a neon star opens with the path of its two halves. In [Photon Wheel](https://promptctl.github.io/cc-candybar/main/photon-wheel.html), reverse a luminous wheel against the current, then raise the paddles clear of the water.

Open the [motion playground](https://promptctl.github.io/cc-candybar/main/motion.html) to try `@promptctl/motion` live across a RichJS terminal strip and React controls: load and retune an elastic beam against an anvil stop, fire a rail striker at a plate with switchable mounts and grab it mid-swing, or strike and transfer mass across cut pieces with undo, checkpoints and 250 ms fork forecasts. To slow down a live renderer switch in the terminal demo, use **Switch** (`½×` or `¼×`) in [Compare both renderers in one session](docs/live-sessions.md#compare-both-renderers-in-one-session).

### Floating window on macOS

Candybar defaults to the **WebKit window** (`web`) on macOS. The native statusline still draws when no window is attached. Choose another renderer in **🎨 look → 📺 renderer** and use **Save** to keep that choice across sessions. Candybar places the window over the rows Claude Code actually printed, leaving the prompt and hint visible. The bar stays above its terminal when you click into it and leaves keyboard focus there. A window raised over the terminal also covers the bar. Choose **native statusline** to close the window.

To see the switch, choose **juiced statusline** in the same picker, then choose **WebKit window** to go back. Save any draft first. If Claude needs to restart, Candybar resumes the conversation before the animation begins. Once Juiced takes over, the window closes. Enable **fade in/out** for both renderers and turn off Reduce Motion to see the effect.

If a floating tmux pane covers the statusline, Candybar hides the window until the rows are visible again. A session running inside a floating tmux pane keeps its statusline.

Sweep the pointer across the window to draw a **prism wake**. Three strands of light braid behind the pointer and dissolve when it stops. The window respects the macOS Reduce Motion setting.

WebKit uses the terminal’s text size, and every menu row stays one terminal cell tall. When a menu needs more space, Candybar reserves extra rows on Claude’s next statusline refresh. Switching to a shorter tab keeps the same height so the transcript stays put. Closing the menu releases the extra rows. Until Claude prints the extra rows, and whenever the menu exceeds Claude’s footer limit, scroll inside the bar to reach the remaining controls.

The **WebKit window** follows Claude’s printed rows as the transcript grows. The helper uses macOS Accessibility to measure terminal cells. When a window cannot be placed, Claude Code keeps its interactive bar and diagnostics show the reason. Existing configs can remove `windowPlacement`.

iTerm2 and Terminal.app report cell positions through Accessibility. Kitty uses its authorized local remote-control socket. When Ghostty or WezTerm supplies grid dimensions without a cell origin, Candybar estimates the side margins from the space around the grid. WezTerm also assumes its default half-row of bottom padding. Custom padding can shift the inset. In WezTerm the bar can stay visible during GUI scrollback.

## Record and replay a renderer

With the daemon running, start a capture, reproduce the bar behavior, and stop the capture to save it.

```sh
cc-candybar record start ./bar.jsonl
cc-candybar record stop
cc-candybar replay ./bar.jsonl
```

Both record commands accept `--renderer NAME`. The default is `CC_CANDYBAR_NAME`, then `main`. Starting replaces a running worker between turns. Its menu history and unsaved edit drafts reset. Saved state carries over, and the host and other renderers keep running. An unbound name starts recording when that renderer first starts. Choose a new file. The host publishes it when you stop recording or when the daemon shuts down normally with a complete capture.

Replay runs offline and verifies the whole recording before reporting success. Use the `cc-candybar` build for the renderer you recorded, since another build can draw different output. A turn another build cannot read is reported and skipped, and that replay is never called verified. Add `--frames` to print JSON lines containing `session`, `surface`, and `frame` on stdout. The summary goes to stderr in this mode. If frame output exceeds 32 MiB, replay reports the limit and emits no frames. Summary mode verifies incrementally without retaining frames.

Replay uses the host’s recorded digits, grouping and signs for integers. Recordings made before these details were captured use the recorded locale and the replay machine’s number-format data. Template dates and daily usage totals use the recorded time zone and the time-zone rules shipped with the renderer. For example, a frame drawn just before midnight in New York still shows that day’s usage when replayed in UTC. ISO dates such as `2024-03-10` denote UTC midnight. A timestamp such as `2024-03-10T01:30:00` denotes wall time in the recorded zone. A trailing `Z` or numeric offset identifies an absolute instant.

Treat recordings as private. They include config snapshots, project paths and displayed data. The host refuses a capture that contains a configured `env` value, a run action’s environment overlay, or output from a command given session environment values. This includes a shell source given only `PATH` and an action that returns child stderr. The live bar keeps working. `record stop` gives the reason for a refusal. A capture can include the built-in settings menu’s public selections, including open tabs and confirmation buttons. If the reason is unrecognized saved state, use a fresh renderer profile. If it is config syntax, fix the config before recording again.

## Architecture

```
┌─────────────┐   Unix socket   ┌──────────────────┐
│ Claude Code │ ──────────────► │ cc-candybar daemon│
│  (hook)     │   render req    │                  │
│             │ ◄────────────── │  git cache       │
└─────────────┘   ANSI output   │  usage cache     │
                                │  session state   │
                                │  render cache    │
                                └──────────────────┘
```

- **Daemon** (`src/daemon/`) — long-lived background process. One per user. Caches git state via filesystem watchers, usage data, and per-session key/value state. Runs until it exits on a memory backstop — on what the platform charges the process: `phys_footprint` on macOS, RSS on Linux (default 2048 MB via `CC_CANDYBAR_RSS_LIMIT_MB`; the V8 heap cap the spawner passes is twice that, a margin wide enough that the graceful backstop fires first under any growth its 60 s poll can see) or the host restarts; there is no idle or age timeout.
- **Client** (`rust-client/src/main.rs`) — the Rust binary installed as `bin/cc-candybar`, and the only thing on the per-render path: it connects to the daemon, sends the hook JSON, and prints the ANSI response. A statusline tick starts a missing daemon and can display on the next refresh. Both the installed native client and the Node fallback recover this way. Companion commands such as `frames`, `follow`, and the tmux bar pane connect to the same daemon. Every subcommand such as `install` and `daemon` execs the Node bundle at `dist/index.mjs`, which carries a socket relay of its own (`src/daemon/client.ts`) as the fallback when no native binary is staged.
- **Renderer** (`src/dsl/render.ts`) — `drawDsl` is the single render path; the daemon and the rendering tests call it. It walks the config's layout tree, evaluates each segment's templates against the daemon's payload, and hands the styled cells to `src/render/` (strip and joiner selection, pickers and menus, the diagnostics viewer). The payload's data comes from the providers in `src/segments/` — git, session, context, metrics, tmux, pricing.
- **Themes** (`src/themes/`) — palette construction plus name policy (which theme, style, variation, endcaps and colour depth names resolve to what). The colour arithmetic itself — blending, contrast, OKLCH transposition — lives in the separate `rich-js` package; this repo does none of it.

## Segments

These are the segment names `DEFAULT_DSL_CONFIG` declares, each available to a user's `root` whether or not the default bar places it.

| Segment | Shows | Visible |
|---------|-------|---------|
| `harmony` | 🌈 [harmony fan controls](docs/harmony.md) for hue spacing, hue count, run length and the current effect | when placed |
| `directory` | the cwd, abbreviated fish-style (`~/c/cc-candybar`) | always |
| `model` | `✱` and the model's display name | always |
| `sessionId` | `⌗` and the first 8 characters of the session id | always |
| `version` | `◈ v` and the Claude Code version | always |
| `tmux` | `tmux:` and the tmux session name | inside tmux |
| `host` | `⇄ user@host` | over SSH |
| `gitaculous` | the git state, collapsed to `⎇` branch, ahead/behind and `S`/`U`/`?`/`!` flags; the `▸` at its right edge expands it to `(git)`, repo, operation, sha, flags, branch, upstream ±, stashes and time since the last commit, and `◂` collapses it again (per session). Each form and piece is overridable ([docs/segment-authoring.md](docs/segment-authoring.md#reshaping-a-bundled-segment-git)) | in a repo |
| `gitPr` | `⇆ #N` linked to the pull request, or `⚠ PR` when the forge lookup failed | when a PR or a lookup error is known |
| `toolbar` | click affordances — copy the session id, open the project dir, the transcript and the repo page (also inside the settings menu) | always |
| `commands` | type `/compact`, `/model` or `/clear` into this session; `/clear` asks for a second click (also inside the settings menu) | inside tmux (not placed by default) |
| `session` | `§` this session's cost and tokens, plus budget status | always |
| `today` | `☉` today's cost and tokens across sessions, plus budget status | always |
| `block` | `◱` the 5-hour rate-limit window's utilization | while that window is active |
| `weekly` | `◑` the 7-day rolling rate limit's utilization | while that window is active |
| `burnrate` | `⚡` cost per hour, then ETA to the 5-hour and weekly limits | while either window is active |
| `speed` | `⇅` output, input and total tokens per second | once the session has tokens |
| `tokenSparkline` | `⚡` a sparkline over the last 24 speed samples | once speed samples exist |
| `cacheTimer` | `◴` minutes until the prompt cache expires, or `cold` | while a cache expiry is known |
| `context` | `◔` context tokens used and the percentage left | when context tokens are known |
| `autocompact` | `⇲` Claude Code's auto-compact window — `auto`, or the tokens `/autocompact` last set; `−`/`+` move it by 100K up to the model's context window, `↺` returns it to `auto`. Each click types `/autocompact` into the session, so the controls show only inside tmux. Placed beside `context` | always |
| `metrics` | `Δ` last response time, `⧖` response time, `⧗` session duration, `◆` message count, lines changed | when any of those exist |
| `activity` | `⌘` the slash command that opened the turn, `☐` the in-progress todo with its position, `⟳` tools in flight and `✓` tools finished this turn | while the session is doing something |

The lit ticket a checkout is working on is not bundled: it is a plugin, installed with `cc-candybar plugin install promptctl/links-issue-tracker`, whose one segment (`plugins.lit.ticket`, each of its parts a setting) is in edit mode's add-segment library. It reads the `.lit/statusline.json` lit keeps in each checkout, so no lit process runs for the bar.

Each segment is a DSL declaration with a `template` (text + interpolation + style functions), a `bg`/`fg` palette spec, and optional `when` predicate. Templates compose freely — every formatter in the bundled function library (`formatCost`, `formatTokens`, `formatLongTimeRemaining`, `budgetStatus`, `link`, `urlEncode`, the sprig string/list/dict library, …) is available in every segment.

## Reading the animation rate

The cell beside the menu door tells you when the bar can redraw.

| Readout | What drives the next update |
| --- | --- |
| `display` | The WebKit window samples the animation locally on display callbacks. A covered or detached panel stops painting. |
| `≤30 fps` | A visible tmux pane or attached statusline can request up to 30 scheduled draws per second. A click can update the bar sooner. |
| `≤1 fps` | The terminal feed is off screen. |
| `polled` | Claude Code requests the next statusline. |

In **🎨 look → 📺 renderer**, `local display` identifies the direct window. A numeric rate counts changed terminal frames over the last second. A steady bar can read zero. The count cannot tell you when the terminal showed a frame. If motion stutters, check the warning indicator. Three missed draw intervals within a second trigger a warning with the delay in milliseconds for that session. It clears after two seconds without another overrun, or when the feed becomes still or hidden. A slow terminal connection can also delay a frame after the renderer finishes.

Terminal outputs default to Node, including over SSH and on Linux. On macOS with a GUI, set `globals.nativeEngine`, `globals.juicedEngine` or `globals.tmuxEngine` to `"webkit"` to run that output in the WebKit helper. Its JavaScriptCore thread answers terminal polls even while a panel is painting or closed. If the GUI disconnects, that terminal reports the engine as unavailable until it reconnects. Keep `"node"` for terminals that need to stay independent of the window. [Engine selection and recovery](docs/design/host-and-renderer.md#selecting-a-terminal-engine)

On the statusline, which can't see the pointer move or deliver an alt+click, a click-mode toggle sits beside it: `☝` clicks as usual, `⌖` hovers and `⌥` runs each region's alt+click binding. The tmux bar pane delivers those gestures itself, so it shows no toggle there.

## Themes

The DSL config picks a base palette via `globals.palette` (e.g. `textual-dark`, `gruvbox`) — or a template evaluated every render, so the theme can follow live data. Each segment may override with its own `palette:` field, and `bg`/`fg` take a palette colour name (`primary`, `surface`, `panel`, `accent`, `foreground`, `warning`, `error`, …) or a computed colour such as `{{ darken (color "primary") 2 }}`; a segment that authors no `bg` wears the theme's decorative tint for its position. Color math runs through OKLCH for perceptual uniformity.

## Installation

Requires Node.js 20.19+ (within the 20.x line) or 22.12+, Claude Code, and Git 2.0+. The tmux pane bar and the WebKit window need tmux 3.4 or later. For best display, install a [Nerd Font](https://www.nerdfonts.com/) so the powerline glyphs render correctly.

### Manual setup

Run the install once to stage the runtime, then point `~/.claude/settings.json` at the staged entry (this is also exactly what `install` writes):

```json
{
  "statusLine": {
    "type": "command",
    "command": "'/Users/you/Library/Application Support/CCCandybar/bin/cc-candybar'"
  }
}
```

### Run the attached statusline with standalone Bun

In an interactive Claude Code session, choose **🎨 look → 📺 renderer → juiced statusline** or click **Juiced** in the animation hint. If Claude is already attached, Candybar switches immediately.

On macOS, the first click in an unattached local session **interrupts any active turn and discards unsent drafts**. Candybar sends Ctrl+C until Claude exits, then types a command to resume the saved conversation right there. An empty conversation keeps its session ID too. In tmux, the keys go through tmux to Claude's own pane, whichever pane is active, so Claude must run in the foreground of that pane over a shell. Outside tmux, keep the terminal selected: Candybar checks a short marker in that terminal and types into it.

The restart keeps the project, Claude configuration directory and supported launch options. It inherits the current shell’s environment, including the pane ID assigned by tmux. If you set a variable only for the original `claude` command and need it after a restart, export it in the shell before launching Claude.

Outside tmux, allow Candybar in **System Settings → Privacy & Security → Accessibility**. The terminal must expose its text through Accessibility and accept commands after Claude exits. If the terminal loses focus, Candybar stops sending keys. For Linux, SSH, Claude-managed worktrees or launch options Candybar cannot carry over, use the launch command below.

For the **juiced statusline** on a Bun-compiled Claude Code release, select an installed Bun 1.4.5 or newer by its absolute path. For example, if Bun is installed in its usual location:

```sh
export CC_CANDYBAR_BUN="$HOME/.bun/bin/bun"
cndy --help
```

Run the `BUN_OPTIONS=... claude` command printed by help. Keep that assignment scoped to the command. The attach launcher uses the selected Bun even when there is no Node on `PATH`. Leaving `CC_CANDYBAR_BUN` unset uses the existing Node launcher. Candybar's daemon and install CLI still use Node.

The debugger stays connected while the interactive statusline is active so it can handle new controllers when Claude creates them. A standalone `claude --version` or `claude --help` completes in the original process. The upstream hosted launcher continues to provide its `propose-goal` feature.

**Open compatibility work** (`brandon-window-apps-tz22.341`): keep a change to client behavior effective when it is first exercised **after** debugger disconnect, and deliver a fresh daemon frame to a **replacement** statusline controller in the same stock session. The existing controller can keep its subscription after disconnect. Claude Code 2.1.299 was observed creating a second controller 18 seconds later. [Recorded controller behavior](vendor/cc-extra/src/bun-attach.js#L28)

### Developing against a checkout

To install the checked-out commit, run this in the repository root.

```sh
just deploy
```

This builds the JavaScript bundle, the Rust client and, on macOS, the window helper, URL handler and native reader from a temporary copy of `HEAD`. The Mac build needs CMake and downloads a pinned copy of libgit2. Published builds include the library. Uncommitted edits stay in your working tree. It runs the same installer as the npm package. You can deploy an unpublished commit. The running daemon checks the installed files once a minute and exits on a change. The next statusline refresh starts the installed build.

Use `just build` to compile the checkout without installing it. For JavaScript alone, use `pnpm install && pnpm build`. Ordinary commands in a checkout use the installed runtime. An explicit `CC_CANDYBAR_SOCKET` isolates a development daemon, and `CC_CANDYBAR_NAME` selects a named renderer.

To verify a deployment, run `cc-candybar daemon-stats` while sessions are active. Its build line shows the version and source digest. Two commits can share a version. The JSON form includes the full `sourceDigest`, the daemon’s `bundle` and each statusline client’s bundle.

`pnpm bar:web` serves the bar at http://127.0.0.1:7317/ in a browser terminal you can click: an isolated daemon (`--config my.json5` starts it from a copy of your config, `--ssh` shows the host segment). `pnpm site:build` builds the GitHub Pages version into `site/dist`, an interactive guide running the daemon in the browser against a simulated machine (`site/`). Use **Inspect** to pick a live segment, read its template and inputs, copy a configuration or change the display. [Operate Afterglow](docs/live-sessions.md) from the bar and download the service kit to run it locally. `pnpm site:dev` serves that page at http://127.0.0.1:8931/ (`--port` picks another) and reloads it whenever the sources or the page change.

### Config file

Customization lives in `.cc-candybar.json5`. See the [Customization](#customization) section above for the resolution order. Saved edits hot-reload — no restart needed.

## Contributing

Contributions welcome. See [CONTRIBUTORS.md](CONTRIBUTORS.md) for people who have contributed outside of GitHub PRs.

## License

[MIT](LICENSE)
