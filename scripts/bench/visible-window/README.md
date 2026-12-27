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

`pnpm build` produces the TypeScript client in `dist/bar-window`. The native helper loads its local HTML. The panel bundles React and MobX. The helper runs the same audited renderer module that the CLI imports on a JavaScriptCore thread. The standalone check loads that renderer explicitly in the page. The baseline fixture uses the legacy frame, metrics and gesture interface. Product windows draw from the WebKit renderer and send scoped input to the host.

On macOS, the following smoke check boots that renderer with fixed regional settings, loads the bundled JetBrainsMono Nerd Font Mono faces, paints two frames, checks reversed colours and curly underline, and sends a modified press to the second run. It also runs with the screen locked.

```sh
pnpm build
just install-bar-window
pnpm exec tsx -e 'import {SAMPLE_REGION} from "./scripts/lib/draw-fixtures/sample-region"; console.log(JSON.stringify({locations:{home:"/fixture",configHome:"/fixture/config",dataHome:"/fixture/data",dataDirs:[]},region:SAMPLE_REGION,memoryLimitBytes:268435456}))' |
  swift scripts/bench/visible-window/check-page.swift dist/bar-window/index.html
```
