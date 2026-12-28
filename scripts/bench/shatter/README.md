# Offscreen Shatter timing

Run from the repository root on macOS with dependencies installed.

```sh
pnpm exec tsx scripts/bench/shatter/run.ts > frames.json
pnpm exec tsx scripts/bench/shatter/run.ts --sync > synchronized.json
pnpm exec tsx scripts/bench/shatter/run.ts --paced --sync > paced.json
pnpm exec tsx scripts/bench/shatter/run.ts --paced --sync --styles > styles.json
pnpm exec tsx scripts/bench/shatter/run.ts --paced --sync --pair burn:scan > burn-scan.json
```

The runner creates a nonpersistent WKWebView without a window. The actual panel controls render a seeded startup, menu opening and menu closing at a terminal width of 129 columns. Only the fixture and refresh clock are synthetic. By default the clock advances by 1/60 second per tick even if the screen is locked or a frame is slow. A separate monotonic clock measures elapsed work. Nothing attaches to the daemon.

The baseline uses Shatter and Gather. Use `--styles` to measure each entrance at startup, each paired exit and entrance when opening, then a different entrance with that exit when closing. Two more cycles exercise a seeded mix per segment and a seeded choice per pass. All cycles share the same WebKit view. The `exit` and `entry` fields identify the requested styles on each run. Startup has no exit.

Use `--pair exit:entry` to isolate one combination in both menu directions. Choose `shatter` for an exit or `assemble` for an entrance. Both sides also accept `burn`, `smoke`, `teleport`, `scan`, `scramble`, `random` and `auto`.

Use `--paced` on macOS 14 or later to give WebKit a real run loop between frames. A native timer calls into the page at 60 Hz. The solver sees elapsed time including any scheduling delays. The `starts` array gives each frame's start in milliseconds after setup. The `fps` field reports the rate of draws through the last start, and `missedRefreshes` estimates the skipped intervals over that time. Check both the gaps between starts and the time spent drawing. A late wake can miss a deadline even when a draw takes less than 16.67 ms.

Compare the same action and power mode between builds. Setup includes preparing the rows, the first draw, and waiting for that draw to finish. The first action also creates the WebGL scene. Each subsequent frame has a 16.67 ms budget. CPU times include synchronous waits inside WebKit. By default, GPU work can overlap and the runner waits for completion at the end of each transition. With `--sync`, a one-pixel WebGL read after each draw forces completion. That conservative measurement includes readback overhead and removes CPU/GPU overlap. The raw frame times correspond to the selected mode.

These measurements describe work per frame. The desktop compositor, native terminal resize and independent renderer updates are outside this measurement. Use a visible capture to check presented FPS.

## Measure the installed bar from another process

On macOS 14 or later, bring the Claude Code session with the WebKit bar into view. Build the observer once, then run it from another shell that has Screen Recording access. Keep the bar visible and open and close its menu during the capture.

```sh
swiftc -O -parse-as-library scripts/bench/shatter/observe.swift -o /tmp/candybar-observe
/tmp/candybar-observe 16 > window.log
```

The observer selects the single visible Candybar window. ScreenCaptureKit requests samples up to 240 Hz, without the pointer. Each line gives seconds from the first sample, host presentation time in seconds, the number of pixels whose RGB changed, and the number of nontransparent pixels. The first sample establishes the baseline. Only these measurements are saved.

The final line covers the whole capture, including idle time. To time one transition, use its first and last sample timestamps and divide the number of intervening intervals by the elapsed seconds. Check the changed pixel counts alongside that rate. WindowServer can deliver the same image twice, particularly as Scramble settles. An occluded window can update much less frequently. These counts describe window capture, not physical display scanout.
