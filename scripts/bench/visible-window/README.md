# Visible window observations

`run.sh` is a legacy frame-fed comparison. It does not measure the production locally animated `RelatedPanel`, and its timed workload numbers do not establish negligible load. The repository policy forbids using a machine-load gate for that requirement, so this guide does not provide a timed-run command. Use the reducer only to inspect traces that already exist.

> **Scope:** `run.sh` is the legacy frame-fed baseline. It captures `WindowPanel(page:)`; its cadence and CPU results do not describe the production window's locally animated `RelatedPanel`.


## Reading an existing trace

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

The [WebKit panel lifetime workflow](../../../.github/workflows/webkit-lifetime.yml) runs the wheel, recording and recovery tests on a GitHub-hosted Mac. Local runs skip these three tests. The native fixtures also check for a hosted display before opening windows or starting screen capture. A locked desktop still belongs to its user.

The fixture attaches a real PTY to a private tmux server and supplies a known terminal window and grid to native discovery. The packaged JavaScript, host, follower, click dispatch and WebKit child execute their production code. The test opens Look, selects wheel, advances its speed, splits the source pane, hides the panel and shows it again.

For a detailed trace on the hosted Mac, set `CANDYBAR_WHEEL_TRACE_DIR` to a fresh directory in the workflow and retain it as an artifact. `wheel.json` records the renderers' draw counters, host publications, page samples, DOM mutations and input counts. With screen-recording access, a separate observer samples an 84 × 4 point strip of the window through ScreenCaptureKit. `visible.jsonl` records its pixel hashes and WindowServer timestamps. `painted.png` and `reference.png` compare the same effect sample painted onto retained glyphs and freshly styled spans. `glyph-pictures/` holds the glyph comparison's pictures, for a passing run as well as a failing one, and goes to the metrics directory when no trace directory is set. Each comparison keeps `-painted.png`, what the canvases painted, and `-reference.png`, the freshly styled spans it is compared with: `glyph-FROM-to-TO` for a row mounted at effect time `FROM` and painted at `TO`, `ring-encircle` and `ring-frame` for a run with that ring. A ring also keeps `-ringed.png`, the styled run, and `-ring-erased.png`, the same run with its ring in its paper's colour. These observations alone cannot establish sustained display cadence or negligible CPU cost.

The all-loop test counts writes to the two named WebKit canvas images. Each accepted palette publishes one foreground and one background image after all run rectangles have been drawn into detached canvases. The stats command retains its public 100 ms wait. If the WebKit response misses that deadline, the fixture accepts a numbered late reply at the renderer relay and uses its draw count in the `engines.drawn` snapshot in `wheel.json`; it does not retain the late reply number as a separate trace field.

The glyph comparison opens its own document in the test panel so the live menu and comparison never write to the same WebKit canvases. Ordinary rows share the two palette images across their glyphs. A run with independent opacity or visibility keeps its own clipping. A resize still has to deliver a fresh terminal frame under the normal host deadline.

### Sustained measurements on the hosted Mac

The WebKit panel lifetime workflow sets `CANDYBAR_WINDOW_METRICS_DIR` on the packaged wheel fixture. Download its `webkit-window-metrics` artifact, which also holds `glyph-pictures/`, and run `python3 scripts/bench/sustained-report.py PATH_TO_EXTRACTED_DIRECTORY`. This reads the completed capture without opening a window. The [sustained measurements](../sustained.md) explain the controls, terminal runner and evidence limits.

Each case records local sample times, writes to both palette images, relay frame traffic and process readings every ten seconds. The spinner control runs for 30 seconds and the seven-effect stack runs for two minutes. Then a second session on the same WebKit renderer requests 60 changing statuslines. Host turn timings use the same monotonic clock as those requests. CPU and RSS describe the quiet intervals before those polls. WindowServer is system-wide. The WebKit GPU process figure measures its CPU time.

These are observations, with no machine-load pass threshold. Local sampling and palette publication cannot establish the fraction of physical refreshes presented or the CPU cost per presented frame.

### Replay the native window in Chrome

Run `pnpm build`, then `pnpm test:process --runInBand --testPathPatterns=window-session-replay`. To inspect the same recording in DevTools, run `pnpm exec tsx test/helpers/stage-window-replay.ts test/fixtures/window-session.json.gz NEW_DIRECTORY` and open the resulting HTML. It contains the packaged page, renderer and recorded inputs. It runs with the daemon and terminal stopped.

To replay a specific build's WebKit session locally, substitute the workflow run ID for `RUN_ID` after building.

```sh
gh run download RUN_ID -n webkit-window-session -D window-session
CANDYBAR_REPLAY_INPUT="$PWD/window-session/window-session.json.gz" pnpm test:process --runInBand --testPathPatterns=window-session-replay
```

The fixture exercises pending content in a narrow pane, menu fitting, local color changes, a visible pointer trail and two menu presses. The capture preserves callback timestamps for replay. It cannot establish natural presentation cadence.

The player checks fitted rows, glyph targets, accepted local paints, native activation messages and requested heights against the recording. Chrome uses its own font advances to check the pending cell. It also checks the final row against the viewport and the published CSS images against the palette canvases. The suite exercises both standard and double display scale.

### Follow a live terminal across a window change

After `pnpm build`, download both native captures and the report from the same workflow run. Chrome replays the captures headlessly.

```sh
gh run download RUN_ID -n webkit-live-checkpoint -D live-checkpoint
CANDYBAR_CHECKPOINT_DIR="$PWD/live-checkpoint" pnpm test:process --runInBand --testPathPatterns=window-session-replay
```

The test creates a private daemon and a tmux server with its own attached PTY. The private AppKit window supplies the terminal's screen location and 8 × 16 point cells. It checks that the production panel lies over the statusline rows of Claude's pane and that the window adds no pane beside it, moves it, resizes the attached PTY from 146 to 100 columns, covers it with a separate normal-level application window, hides it, and detaches and reattaches tmux. An interactive process record models the conversation change on `/clear`. The successor inherits the clicked setting and owns the single panel. The test terminates the GUI, observes the selected engine become unavailable, restores it under the same config at the pre-quit screen rectangle, and switches the terminal to Node. The independent shell requests a different marker at every stage.

The workflow uses a controlled shell with SSH environment hints. The report names the transport and records the host, renderer processes, measured rectangles, screen-lock state, request times and replies. Chrome replays the captures from before detach and after GUI recovery. The second capture includes two simultaneously attached sessions with distinct marker text. Each view, timer and pointer event belongs to its own window. A physical Space switch and visible high-refresh timing require separate display observations.
