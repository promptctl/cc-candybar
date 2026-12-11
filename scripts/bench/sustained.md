# Sustained animation measurements

Measured on December 11, 2026 for [#1089](https://github.com/promptctl/cc-candybar/pull/1089). This check covers a running bar and the cost to another session. It excludes startup.

## What changed

- Rich-js used to keep a separate table of blend weights for each input color. Stacking effects feeds many short-lived colors into the next effect. Each light now keeps at most 256 blends across all inputs. It checks the exact color object and weight on every hit. An immutable color caches its own hex string. Opaque RGB values still share bounded color coordinates.
- The window accepts canonical six-digit colors directly. When only glyphs change, WebKit edits the text and reuses the foreground and background images if all run boundaries, styles, actions and colors match. Changes in width or bidirectional ordering still go through layout validation.
- A visible pushed terminal feed reports its own missed draw intervals in the bar's warnings. See [Reading the animation rate](../../README.md#reading-the-animation-rate). Ordinary statusline polling keeps its existing schedule.

## Direct WebKit window

The macOS job runs the packaged window over a private tmux fixture on a virtual Apple M1 (Darwin 25.6). The five-row Look menu spans 146 columns. The control has no color effects and a live spinner at 5×. The moving case selects wheel, shimmer, pulse, sparkle, tide, ember and dapple in that order at 10×. This compares two user configurations. It does not isolate speed from effect count.

Each interval records local samples, character edits when available, palette publications and relay traffic. Process CPU is cumulative CPU time divided by elapsed time. 100% means one logical core. RSS is resident memory, which can include shared pages and allocator reserves. After each interval a second session issues 60 changing statusline requests to the same WebKit renderer, waiting 137 ms between replies and new requests. Timeouts count against the 150 ms budget and are excluded from successful response percentiles.

| Moving case | Duration | Samples/s | p99 gap | WebContent CPU | WebContent RSS | Misses |
| --- | ---: | ---: | ---: | ---: | --- | ---: |
| [Original renderer](https://github.com/promptctl/cc-candybar/actions/runs/48762738125) | 31 s | 21.45 | 247 ms | 119% | 472 → 746 → 915 → 1,156 MiB | 22/60 |
| [One blend per light](https://github.com/promptctl/cc-candybar/actions/runs/48766930389) | 31 s | 25.86 | 106 ms | 106% | 413 → 472 → 559 → 570 MiB | 1/60 |
| [Plus palette reuse](https://github.com/promptctl/cc-candybar/actions/runs/48771088777) | 122 s | 29.61 | 98 ms | 108% | 395 → 537 → 538 MiB at 0, 60, 120 s | 1/60 |
| [Final bounded table](https://github.com/promptctl/cc-candybar/actions/runs/48773694442) | 122 s | 28.37 | 105 ms | 103% | 406 → 534 → 523 MiB at 0, 60, 120 s | 5/60 |

The original run produced a complete interval before the WebContent process exited during the subsequent lifecycle test. The second run passed recovery and recording replay. All four moving intervals carried zero window animation frames and zero frame bytes through the relay. The respective controls missed 1, 5, 5 and 0 requests. These machines are shared, and the control results vary. A single run cannot establish better cross-session latency on every Mac.

The final table at `365931754` produced 3,469 samples with a 19 ms p95 sampling cost. WebContent peaked at 542 MiB. Its spinner control made 907 text edits without a palette write and used 29% of a core. The neighboring session's p95 response rose from 62 to 142 ms with the stack. Three requests timed out and two replies arrived over budget. The native job passed. The subsequent replay test assumed a fully obscured sibling had presented a frame. The corrected test verifies the recorded occlusion before injecting that sibling's text into the visible frame to check rejection.

The extended run at `1c8a8c50e` recorded 876 spinner text edits and zero palette writes during 880 control samples. The moving stack published 7,252 images in 3,626 samples. WebContent used 31% of one core in the control and 108% with the stack. The GPU process used 0.5% and 12.4%, the relay 5.6% and 4.6%, the three Node processes together 3.5% and 1.2%, and WindowServer 10.5% and 10.0%. The observer's p95 response rose from 64 to 122 ms even though both p95 mailbox waits were zero.

### Checking simple effects

The investigations above used an intermediate cache with just one blend per light. Against 1.277.2, this raised the mean cost of pulse from 0.58–0.60 ms to 0.81 ms in two runs with reversed order. The final fixed table at `5ec6796b6` recovered repeated colors without reintroducing an expanding set of tables. In an isolated trial of that algorithm, pulse averaged 0.57 ms, wheel 0.75 ms, four effects 2.31 ms and seven effects 3.80 ms. The original seven-effect mean was 5.30–6.04 ms. These are retained JavaScript samples in Node, excluding DOM and IPC. The direct WebKit and terminal comparisons in this report identify the intermediate revisions they measured. See [the PR](https://github.com/promptctl/cc-candybar/pull/1089) for the final build checks.

For the comparison, run the effect reference below without `--verify`, use `--frames 600`, and compare only `milliseconds.sample` after the 360 settling ticks. Repeat with each effect name, `none`, `four` and `all`. The fixture advances logical time in 1/120-second steps independently of elapsed time.

## Pushed terminal feeds

The terminal fixture runs the built daemon on an M2 Max with 96 GiB, Darwin 25.3 and Node 24.13.0. A six-row Look menu in a 146 × 36 grid uses shimmer, pulse, sparkle, wheel, tide, ember and dapple at 20×. WebKit serves its terminal with no visible panel. Node serves a pane with hit targets or an attached ANSI statusline. Session B changes its model label on every ordinary request. Every successful reply must contain the new label.

Each row covers two 180-request runs per condition. The baseline is the 1.277.1 renderer instrumented at `72af48477`. The optimized comparison is `747765c1c`. Off means the same open Look menu with a moving spinner and no effects. Ranges show the two individual p95 results in milliseconds. Misses compare the two moving configurations.

| A / B placement | B queue off | B queue moving | B response before | B response after | Misses before → after |
| --- | ---: | ---: | ---: | ---: | ---: |
| WebKit statusline / shared | 4–5 | 13–14 | 50.5–60.7 | 19.4–23.1 | 9 → 0 |
| WebKit statusline / separate Node | 0 | 0 | 9.5–14.8 | 8.0–8.5 | 0 → 0 |
| Node pane / shared | 2–3 | 10–11 | 20.2–22.8 | 12.9–15.5 | 8 → 0 |
| Node pane / separate Node | 0 | 0 | 8.6–21.2 | 8.0–8.2 | 0 → 0 |
| Node statusline / shared | 3 | 11–12 | 18.6–25.8 | 14.9–15.2 | 9 → 0 |

The original two controls per route set the comparison tolerance before measuring motion. Investigate repeated values above the higher control plus the control spread, allowing at least 1 ms for the queue clock. The original shared queue ranges were 4–5 ms for WebKit, 1–2 ms for the Node pane and 3 ms for the Node statusline. **Shared queue delay still exceeds that tolerance.** A context or request can wait for a feed turn already using the same renderer. Separate renderers had 0 ms p95 queue wait in every short run.

Shared moving misses fell from 26/1,080 to 0/1,080. The complete optimized matrix had no misses in 4,500 attempts, including 1,800 moving, 1,800 effects-off and 900 idle attempts. In each 31-second idle run the host saw 32 turns with frames and the subscriber received only one changed update. A moving Node renderer used 39–42% of one core before and 27% after. Its ending RSS fell from 1,029–1,133 MiB to 612–619 MiB across the shared routes.

On the final bounded table, the same two moving runs per route again passed all 1,800 requests. Shared p95 queue waits were 11–14 ms for WebKit, 12–14 ms for the Node pane and 14–15 ms for the Node statusline. The corresponding response ranges were 16.6–20.1, 14.7–18.8 and 18.3–19.9 ms. The two independent routes had 0 ms p95 queue wait and 8.5–8.8 ms p95 response. All 1,800 effects-off controls met the deadline.

### Four-minute runs

At `842bc21f5` each shared route ran for 249.12 seconds with all seven loops and 1,440 fresh-label requests. CPU combines the private host and renderer processes. For WebKit that includes the relay, the idle Node renderer and the unique new WebKit processes seen at both endpoints. RSS below is for the active renderer alone.

| Route | Drawn / received | Received/s | MiB/s | CPU | Renderer RSS start → middle → end | B response p50 / p95 / p99 in ms | Misses |
| --- | ---: | ---: | ---: | ---: | --- | --- | ---: |
| WebKit statusline | 7,168 / 7,168 | 28.77 | 3.06 | 70.8% | 417 → unobserved → 486 MiB | 5.8 / 21.1 / 39.7 | 1 |
| Node pane | 7,214 / 7,214 | 28.96 | 3.49 | 45.1% | 389 → 619 → 620 MiB | 3.4 / 14.2 / 17.7 | 0 |
| Node statusline | 7,210 / 7,209 | 28.94 | 3.03 | 44.5% | 381 → 612 → 621 MiB | 7.2 / 15.7 / 19.2 | 0 |

Both Node renderers ended within 9 MiB of their midpoint. Their half-second CPU readings varied, with medians near 26% and p95 near 48%. The host used 17–18% of a core and ended at 374–391 MiB. WebContent used 44% and the relay 9%. The single timeout coincided with a 147 ms round trip outside the renderer's measured execution of an effect completion. The next scheduled draw waited 127 ms in the mailbox. The trace does not explain the transport delay.

### Why keep the visible terminal limit at 30?

In isolated builds of `1c8a8c50e`, only `MOVING_FPS` in `src/config/lanes.ts` changed. The spinner shares this setting. Each experimental row covers two 31-second, 180-request runs with a shared Node renderer. The two 30 Hz rows use the longer runs above. CPU includes the daemon and renderer, excluding the subscriber.

| Output | Limit | Delivered/s | CPU | MiB/s | B p95 response |
| --- | ---: | ---: | ---: | ---: | ---: |
| Pane | 30 | 29.0 | 45% | 3.5 | 14.2 ms |
| Pane | 60 | 56.7–56.8 | 74–76% | 6.9 | 13.2–13.6 ms |
| Pane | 120 | 84.5–84.6 | 111–112% | 10.4 | 22.5–22.6 ms |
| Statusline | 30 | 28.9 | 45% | 3.0 | 15.7 ms |
| Statusline | 60 | 56.8–56.9 | 73–74% | 6.0 | 14.2–14.6 ms |
| Statusline | 120 | 86.2–86.6 | 110% | 9.2 | 20.6–20.9 ms |

All 1,440 experimental requests met the deadline. At the 120 Hz setting, the pane's p95 renderer time alone was 9 ms against an 8.33 ms budget. The statusline took 8 ms at p95. Both also paid for transport, with 4 ms p95 overhead. These percentiles describe separate distributions. The 60 Hz setting nearly doubled traffic with no evidence of additional physical presentations. Keep the lower resource cost until a terminal consumer demonstrates the benefit.

## Reproduce

Install the locked dependencies with the repository's pnpm version and run `pnpm build`. For WebKit terminal service on macOS also run `bar-window-native/build.sh bin/cc-candybar-window`. Use fresh output directories. Run cases sequentially to avoid measuring competing benchmarks.

```sh
pnpm exec tsx scripts/bench/sustained.ts /tmp/pane-off node pane shared still 180
pnpm exec tsx scripts/bench/sustained.ts /tmp/pane-on node pane shared moving 180
python3 scripts/bench/sustained-report.py /tmp/pane-off /tmp/pane-on
python3 -B -m unittest discover -s scripts/bench -p test_sustained_report.py
```

Choose `node` or `webkit`, `pane` or `statusline`, `shared` or `separate`, and `idle`, `still` or `moving`. The last argument sets the request count. Use 1,440 for a long run. The fixture excludes 12 warmup requests, then schedules one request every 173 ms to vary its phase against the feed. A measured request gets one attempt. The runner verifies the daemon's source digest. It connects over a private socket and does not open a panel or attach to a user's tmux server.

The report sums the queue waits of the observer's context and request turns, records execution time separately, and counts timeouts and replies over budget. Ambiguous pairs after a timeout are omitted from turn metrics. Percentiles use the sorted sample at zero-based index `floor(n × p / 100)`. Arrival counts end at the socket subscriber. A frame can cross an interval boundary. A difference between draws and arrivals cannot establish how many frames were replaced or presented. The tests for slow writers and newest-frame replacement exercise those cases separately.

Download the `webkit-window-metrics` artifact from the [WebKit panel lifetime workflow](../../.github/workflows/webkit-lifetime.yml) and pass its extracted directory to the same report script. The [window fixture guide](visible-window/README.md#sustained-measurements-on-the-hosted-mac) describes the checks. The window and terminal fixtures differ in hardware, geometry, speed and effect order. Compare like runs within each group.

For deterministic row parity, run the following on both revisions.

```sh
pnpm exec tsx scripts/bench/effect-reference.ts --menu --loops all --mode retained --frames 120 --verify
```

The 120 steady samples at identical logical instants gave the same SHA-256 for styled rows, including glyphs and links, on 1.277.2 and the final patch. All ten configurations matched, including the seven-effect stack (`b4132542446aa001d2ad990cd52d56dc73cf16a2aca371d22ea69992acedbb21`). The WebKit fixture separately compares live glyphs and pixels, checks clicks, resize and hide/resume, and records a session for replay.

The built-host recovery fixture also passed through an existing noninteractive localhost SSH login. The independent Node renderer answered all 12 warmed requests with fresh labels, including five entirely within the other renderer's outage. The shared route interrupted seven of eleven warmed requests during replacement, then recovered. Both retained the pending confirmation and unsaved edit. Reproduce with `CANDYBAR_RESTART_SSH=localhost pnpm test:process --runInBand --testPathPatterns=renderer-restart-state` where that login is available.

## Evidence limits

Local sampling measures JavaScript progress. The visible panel test checks geometry and visibility, and the terminal runner ends at delivery. Neither counts physical scanouts. There is no verified 60 or 120 Hz presentation rate, 99% presentation ratio, GPU utilization or 0.1 ms incremental CPU per presented frame. WindowServer covers the entire machine. The WebKit GPU process figure describes CPU work by that process. The release retains the existing terminal rate and makes no display-rate or near-idle CPU guarantee.
