# Offscreen Shatter timing

Run from the repository root on macOS with dependencies installed.

```sh
pnpm exec tsx scripts/bench/shatter/run.ts > frames.json
pnpm exec tsx scripts/bench/shatter/run.ts --sync > synchronized.json
pnpm exec tsx scripts/bench/shatter/run.ts --paced --sync > paced.json
```

The runner creates a nonpersistent WKWebView without a window. The actual panel controls render a seeded startup, menu opening and menu closing at a terminal width of 129 columns. Only the fixture and refresh clock are synthetic. By default the clock advances by 1/60 second per tick even if the screen is locked or a frame is slow. A separate monotonic clock measures elapsed work. Nothing attaches to the daemon.

Use `--paced` on macOS 14 or later to give WebKit a real run loop between frames. A native timer calls into the page at 60 Hz. The solver sees elapsed time including any scheduling delays. The `starts` array gives each frame's start in milliseconds after setup. The `fps` field reports the rate of draws through the last start, and `missedRefreshes` estimates the skipped intervals over that time. Check both the gaps between starts and the time spent drawing. A late wake can miss a deadline even when a draw takes less than 16.67 ms.

Compare the same action and power mode between builds. Setup includes preparing the rows, the first draw, and waiting for that draw to finish. The first action also creates the WebGL scene. Each subsequent frame has a 16.67 ms budget. CPU times include synchronous waits inside WebKit. By default, GPU work can overlap and the runner waits for completion at the end of each transition. With `--sync`, a one-pixel WebGL read after each draw forces completion. That conservative measurement includes readback overhead and removes CPU/GPU overlap. The raw frame times correspond to the selected mode.

These measurements describe work per frame. The desktop compositor, native terminal resize and independent renderer updates are outside this measurement. Use a visible capture to check presented FPS.
