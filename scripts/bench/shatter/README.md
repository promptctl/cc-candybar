# Shatter timing

## Check startup and menus without taking focus

From the repository root, run the headless browser check against the shared
panel renderer. It opens and closes the menu through the real controls, checks
pixels during startup, opening and closing, and verifies that the existing
statusline segment and menu input survive the transition.

```sh
pnpm test:process --runInBand \
  --runTestsByPath test/integration/process/impact.test.ts \
  --testNamePattern 'website animates startup and menu changes'
```

On macOS, `sh bar-window-native/check.sh` separately checks frame delivery and
copying WebGL pixels into a Metal texture. These checks can run while another
application has focus.

## Frame cost in offscreen WebKit

Run from the repository root on macOS with dependencies installed.

```sh
pnpm exec tsx scripts/bench/shatter/run.ts > frames.json
pnpm exec tsx scripts/bench/shatter/run.ts --sync > synchronized.json
pnpm exec tsx scripts/bench/shatter/run.ts --display --sync > display.json
pnpm exec tsx scripts/bench/shatter/run.ts --hz 120 --paced --sync > paced-120.json
pnpm exec tsx scripts/bench/shatter/run.ts --hz 60 --paced --sync > paced-60.json
pnpm exec tsx scripts/bench/shatter/run.ts --paced --sync --styles > styles.json
pnpm exec tsx scripts/bench/shatter/run.ts --paced --sync --pair burn:scan > burn-scan.json
```

The runner creates a nonpersistent WKWebView without a window. The actual panel controls render a seeded startup, menu opening and menu closing at a terminal width of 129 columns. Nothing attaches to the daemon.

Choose `--hz 120` (default) for an 8.33 ms frame budget or `--hz 60` for 16.67 ms. The report records the requested cadence as `targetHz` and the corresponding deadline as `budgetMs`. By default the clock advances by one target interval per draw even if the screen is locked or a frame is slow. A separate monotonic clock measures elapsed work. Each transition has ten seconds of animation time to settle.

The baseline uses Shatter and Gather. Use `--styles` to measure each entrance at startup, each paired exit and entrance when opening, then a different entrance with that exit when closing. Two more cycles exercise a seeded mix per segment and a seeded choice per pass. All cycles share the same WebKit view. The `exit` and `entry` fields identify the requested styles on each run. Startup has no exit.

Use `--pair exit:entry` to isolate one combination in both menu directions. Choose `shatter` for an exit or `assemble` for an entrance. Both sides also accept `burn`, `smoke`, `teleport`, `scan`, `scramble`, `random` and `auto`.

On macOS 14 or later, choose one of two ways to pace WebKit in real time.

- `--paced` uses a native timer at the requested rate. The solver sees elapsed wall time including scheduling delays.
- `--display` uses the live bar's `PanelRefresh` to request up to 120 Hz on the fastest attached screen. The offscreen page has no view-bound display link, so the benchmark drives its animation callbacks with the screen's native target times. It requests the next target after each draw and optional readback. Subtract adjacent `targets` values to see the gaps in milliseconds. The system can choose a lower cadence or pause the display link while the screen is locked. This mode requires the 120 Hz budget.

For both modes the `starts` array gives each frame's actual start in milliseconds after setup. The `fps` field reports the rate of draws through the last start, and `missedRefreshes` estimates skipped intervals against the requested budget. Compare gaps within each array separately because the browser wall clock and native display link have different origins. A late wake can miss a deadline even when the draw fits its budget.

Compare the same target rate, action and power mode between builds. `setupMs` includes preparing the rows, the first draw, and waiting for that draw to finish. The first action also creates the WebGL scene. The frame statistics cover subsequent draws. CPU times include synchronous waits inside WebKit. By default, GPU work can overlap and the runner waits for completion at the end of each transition. With `--sync`, a one-pixel WebGL read after each draw forces completion. That conservative measurement includes readback overhead and removes CPU/GPU overlap. The raw frame times correspond to the selected mode.

These measurements describe the WebKit work per frame. The installed bar's
Metal presentation timestamps also account for frame transfer and desktop
composition.

## Measure live presentation on a high-refresh Mac

On macOS 14 or later, the installed bar can present its existing WebGL picture through a Metal layer on displays faster than 60 Hz. The display link supplies a drawable and target time together. The child transfers the finished RGBA buffer using a local WebKit scheme. Partial previews, slower displays and unsupported hosts keep the in-page canvas.

For a local timing build, run `sh bar-window-native/build.sh bin/cc-candybar-window --shatter-timing` before installing the built runtime. Wait for the running helper to pick up the new binary. Collect traces from startup and menu actions during normal use on the high-refresh display, with screen recording off. The helper writes one CSV per retired layer in `$(getconf DARWIN_USER_TEMP_DIR)`, named `cc-candybar-shatter-<pid>-<token>.csv`. No separate terminal window or focus change is needed to collect these files. Rebuild without the flag and reinstall for normal use. The build cache distinguishes the two modes.

Each row represents a submitted drawable. Times are seconds on the native monotonic clock. A blank field means the callback supplied no measurement.

| Field | Meaning |
|---|---|
| `link` | The Metal display link delivered this drawable. |
| `deadline` | Metal's [deadline for requesting presentation](https://developer.apple.com/documentation/quartzcore/cametaldisplaylink/update/targettimestamp). |
| `target` | Estimated presentation time used to advance the animation. |
| `requested` | The host sent the opportunity to WebKit. The gap from `link` includes any wait for the previous draw. |
| `received` | Finished pixels arrived at the host. |
| `submitted` | The GPU copy was encoded, before committing the command buffer. |
| `scheduled` | The command buffer's scheduling callback ran. This is a marker near [Metal's presentation request](https://developer.apple.com/documentation/metal/mtlcommandbuffer/present(_:)). |
| `gpuStart`, `gpuEnd` | GPU execution times for the native copy. |
| `presented` | Actual presentation time. Zero means the drawable never reached the display. |
| `elapsedMs` | Animation time passed to the panel for this drawable. Zero holds the initial pose while Metal prepares its layer. |

Compare `submitted - requested` with 1/120 s for the work through encoding. Check `deadline - requested` to see how much of that interval was available. Report late scheduling separately from skipped frames whose GPU work was already complete by the deadline. GPU execution can legitimately continue past the deadline.

For visible cadence, sort the distinct positive `presented` times, count the intervals and divide by the time between the first and last. Report the zeros, repeated times and long intervals separately, including any skips at startup.

Use `elapsedMs` to check whether skipped drawables carried the initial pose or a moving pose. Include skipped moving poses when judging coverage through the end of the transition. On normal completion the panel submits the final pose and waits for Metal to settle the outstanding drawables before handing the image back to WebKit.

## Observe the installed bar from another process

On macOS 14 or later, bring the Claude Code session with the WebKit bar into view. Build the observer once, then run it from another shell that has Screen Recording access. Keep the bar visible and open and close its menu during the capture.

```sh
swiftc -O -parse-as-library scripts/bench/shatter/observe.swift -o /tmp/candybar-observe
/tmp/candybar-observe 16 > window.log
```

The observer selects the single visible Candybar window. ScreenCaptureKit requests samples up to 240 Hz, without the pointer. Each line gives seconds from the first sample, host presentation time in seconds, the number of pixels whose RGB changed, and the number of nontransparent pixels. The first sample establishes the baseline. Only these measurements are saved.

The final line covers the whole capture, including idle time. To time one transition, use its first and last sample timestamps and divide the number of intervening intervals by the elapsed seconds. Check the changed pixel counts alongside that rate. WindowServer can deliver the same image twice, particularly as Scramble settles. An occluded window can update much less frequently. Capture can also lower the display rate. Use the Metal timestamps above to measure presentation independently of screen recording.
