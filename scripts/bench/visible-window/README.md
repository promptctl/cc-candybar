# Visible window benchmark

On macOS 14 or later with an unlocked display, allow Screen Recording for the terminal running the benchmark. From the repository root, install the locked dependencies with `pnpm install --frozen-lockfile`, then run the following command. Choose a new output directory on every run.

```sh
scripts/bench/visible-window/run.sh /tmp/candybar-visible-baseline 30
```

The command builds this checkout’s release bundle and a native fixture, starts a private daemon per case, and displays a nonactivating 146-column panel. The fixture supplies the attaching terminal’s grid. The native panel, page, JSON bridge, host, renderer, subscription and follower’s presentation queue come from the checkout. State and sockets are private. The benchmark seeds a session and uses a synthetic mouse-down on the displayed door and Look controls. Every menu case then closes the door and opens it again, so the second opening is recorded as its own cold action (the re-show measurement), and returns to the Look tab before the timed run. The wheel case starts with effects off, opens the effect picker, selects wheel, observes its selected frame, and closes the picker for the timed run. WebKit resolves the hit, the follower resolves the link for that revision, and the host commits it. The cold clock starts when the driver issues the input. Physical mouse and terminal discovery latency are outside that interval.

Run still/closed, still/open, wheel, wheel+sparkle, the storyboard’s four loops and the current catalogue. Speed is 20×. A menu can animate its spinner even with the effect setting off. Keep the panel onscreen and avoid interacting with it. The fixture selects a menu timeout long enough to cover the requested interval and its startup allowance, within the supported 600-second limit. The window closes and its private daemon stops after each case. The launch script removes its scratch files. A shorter interval is useful for checking setup.

## Reading the trace

- A benchmark script paints the revision as a black-and-white marker in an 84 × 4 point strip in the same JavaScript task as the bar. A separate ScreenCaptureKit process captures that strip from a display filtered to the fixture’s window. It keeps numbers and timestamps. The timestamp is WindowServer’s display time for the sample. One revision can occur in many samples. The report counts its first occurrence once. The capture does not measure panel scanout or photon latency.
- The native display link requests the display’s maximum rate. Its callback timestamps report the opportunities observed while tracing. A separate WebKit callback records the rate at which the page runs animation callbacks. The report gives both the observed cadence and the count of slots at the target refresh rate. Variable refresh, callback starvation and sampling loss can each affect these figures.
- The host records each renderer turn’s mailbox wait, measured execution and transport overhead. A draw turn includes all work performed in that turn. The wire counts cover complete renderer lines, framed host socket responses and native panel commands. A DOM acknowledgement releases the follower’s pending frame before the compositor sample arrives. Case totals show coalescing. Counts at the edges of a measurement interval can differ by an in-flight frame.
- Resource records give CPU time and RSS by PID. WindowServer and GPU utilization are system-wide. WebKit processes that appeared with this private case and ended with its panel contribute to a separate lifetime-based estimate. The owned-process total covers confirmed PIDs. The report identifies remaining candidates separately. The capture helper’s CPU is reported separately. Driver CPU includes follower projection, fixture logging and sampling. The marker and animation callbacks run inside WebContent. Keep the measurement configuration identical across builds.
- `report.json` and each case’s `trace.jsonl`, process samples, daemon log and two stats snapshots are the evidence. To reanalyze a retained run, use `python3 scripts/bench/visible-window/report.py RESULTS`. Inspect each case’s errors before interpreting the counts. Blank or suspended capture, missing clock samples, an unexpected view, or moving colours observed only in dropped revisions invalidate the comparison. The WebKit estimate is null when its WebContent process could not be attributed across the panel’s lifetime.

## Check the packaged page

`pnpm build` produces the TypeScript client in `dist/bar-window`. The native helper loads its local HTML. The first script contains the same audited renderer module that the CLI imports, wrapped as a classic script for local WebKit. React 19 and its MobX observer consume the renderer's exported MobX bindings. The baseline fixture uses the legacy frame, metrics and gesture interface. Product windows draw from the WebKit renderer and send scoped input to the host.

On macOS, the following smoke check boots that renderer with fixed regional settings, loads the bundled powerline font, paints two frames, checks reversed colours and curly underline, and sends a modified press to the second run. It also runs with the screen locked.

```sh
pnpm build
just install-bar-window
pnpm exec tsx -e 'import {SAMPLE_REGION} from "./scripts/lib/draw-fixtures/sample-region"; console.log(JSON.stringify({locations:{home:"/fixture",configHome:"/fixture/config",dataHome:"/fixture/data",dataDirs:[]},region:SAMPLE_REGION,memoryLimitBytes:268435456}))' |
  swift scripts/bench/visible-window/check-page.swift dist/bar-window/index.html
```


## Trace the production wheel

On a Mac with tmux, an unlocked display and screen-recording access, run the following commands from the checkout.

```sh
pnpm build
trace_dir=$(mktemp -d /tmp/candybar-wheel.XXXXXX)
CANDYBAR_WHEEL_TRACE_DIR="$trace_dir" pnpm test:process --runInBand --testPathPatterns=webkit-renderer-wheel
```

The fixture attaches a real PTY to a private tmux server and supplies a known terminal window and grid to native discovery. The packaged JavaScript, host, follower, reservation, click dispatch and WebKit child execute their production code. The test opens Look, selects wheel, advances its speed, splits the source pane, hides the panel and shows it again.

`wheel.json` records the renderers' draw counters, host publications, page samples, DOM mutations and input counts. A separate observer samples an 84 × 4 point strip of the window through ScreenCaptureKit. `visible.jsonl` records its pixel hashes and WindowServer timestamps. The two PNGs compare the same effect sample painted onto retained glyphs and freshly styled spans. The capture demonstrates visible color changes. The all-effects release benchmark measures sustained cadence and aggregate CPU.

The all-loop test counts writes to the two named WebKit canvas images. Each accepted palette publishes one foreground and one background image after all run rectangles have been drawn into detached canvases. The stats command retains its public 100 ms wait. When the WebKit response misses it, the fixture records the numbered stats response at the renderer relay and its actual draw count in `lateCounters`.

The glyph comparison opens its own document in the test panel so the live menu and comparison never write to the same WebKit canvases. Ordinary rows share the two palette images across their glyphs. A run with independent opacity or visibility keeps its own clipping. A resize still has to deliver a fresh terminal frame under the normal host deadline.

### Replay the native window in Chrome

Run `pnpm build`, then `pnpm test:process --runInBand --testPathPatterns=window-session-replay`. To inspect the same recording in DevTools, run `pnpm exec tsx test/helpers/stage-window-replay.ts test/fixtures/window-session.json.gz NEW_DIRECTORY` and open the resulting HTML. It contains the packaged page, renderer and recorded inputs. It runs with the daemon and terminal stopped.

On macOS, set `CANDYBAR_SESSION_CAPTURE` to a new gzip file and run the process test matching `webkit-renderer-recording` to capture a private WebKit session. Set `CANDYBAR_REPLAY_INPUT` to its path for the Chrome test. The fixture exercises pending content in a narrow pane, menu fitting, local color changes, a visible pointer trail and two menu presses. A locked Mac can advance a pending display callback for this correctness check. The capture preserves that callback's timestamp. The paint benchmark measures natural display cadence.

The player checks fitted rows, glyph targets, accepted local paints, native activation messages and requested heights against the recording. Chrome uses its own font advances to check the pending cell. It also checks the final row against the viewport and the published CSS images against the palette canvases. The suite exercises both standard and double display scale.

### Follow a live terminal across a window change

On macOS, run `pnpm build` and the following commands from this checkout. Use a new directory for the two native captures and the report.

```sh
CANDYBAR_CHECKPOINT_DIR="$(mktemp -d)"
export CANDYBAR_CHECKPOINT_DIR
CANDYBAR_RESTART_SSH=localhost pnpm test:process --runInBand --testPathPatterns=webkit-renderer-checkpoint
pnpm test:process --runInBand --testPathPatterns=window-session-replay
```

The test creates a private daemon and a tmux server with its own attached PTY. The private AppKit window supplies the terminal's screen location and 8 × 16 point cells. It checks the production panel against the reserved pane, moves it, resizes the attached PTY from 146 to 100 columns, covers it with a separate normal-level application window, hides it, and detaches and reattaches tmux. An interactive process record models the conversation change on `/clear`. The successor inherits the clicked setting and gets the single reservation. The test terminates the GUI, observes the selected engine become unavailable, restores it under the same config at the pre-quit screen rectangle, and switches the terminal to Node. The independent shell requests a different marker at every stage.

The localhost run requires an existing noninteractive SSH login and a trusted localhost host key. Omitting `CANDYBAR_RESTART_SSH` uses a controlled shell with SSH environment hints in CI. The report names the transport and records the host, renderer processes, measured rectangles, screen-lock state, request times and replies. Chrome replays the captures from before detach and after GUI recovery. The second capture includes two simultaneously attached sessions with distinct marker text. Each view, timer and pointer event belongs to its own window. A physical Space switch and visible high-refresh timing require separate display observations.
