# Liquid glass · S02

Build from the repository root with Node 26. The study installs the [optional Rapier package](https://github.com/promptctl/rapier/releases/tag/salva-0.21.0-2) only here. Every import, including the grip and joint code, resolves to that one instance.

```sh
pnpm install --frozen-lockfile
cd docs/design/probes/salva
npm ci
npm run build
open dist/index.html
```

The resulting HTML runs offline. Grab a corner, rotate, then release while moving. Cut on the downswing. Compare the two drop densities and a miss. Reset before comparing the same shake with rigid ballast. The tank and the statusline share a sample. The yellow dash marks the initial fill, even if water spills into the surrounding tray.

Run `npm test` in this directory for the physical controls, browser checks and timing report. Use `npx playwright install chromium webkit` if the matching browser binaries are absent. The report arrays give CPU submission, physics, boundary update, solver including reaction, particle readout, drawing including uploads and both views, and display callback interval, all in milliseconds. Boundary and solver are parts of physics. The first array is the first gravity departure of the falling body. Busy values average the subsequent frames through tick 145. Each sampled callback advances one tick to compare identical work. The interactive page uses elapsed time. Timing is diagnostic.

## S02 observations

In offscreen Chromium 159 and WebKit 27.2, cutting at tick 28 preserved the swing and the scene rested at tick 510. The next shake lifted 27 samples above the opening at once and the test counted 20 returns below 0.6 m. The 0.4× and 1.75× drops reached minimum center heights of 0.447 and 0.233 m. Peak water height was 0.615 and 0.846 m, against 0.445 m for a miss. Compare the initial mass of the insert with the water using the native particle volume. Shaking can spill water into the tray.

Moving the rotating tank by (4, 4) m changed relative velocity by at most 0.000009 m/s with static samples and 0.000015 m/s with dynamic contacts. Before the [world-space correction](https://github.com/promptctl/salva/commit/b0667a84b91dcf600e90c3dc51c9154a54070ce2), even a single rotating wall differed by 3.14 m/s for static samples.

A fresh pipeline built from visible arrays and a Rapier snapshot at tick 98 diverged by 2.49 mm in one tick. An empty step *before* inserting those samples removed that first difference. Boundary prediction and XSPH read the previous interval. This experiment isolates the problem without establishing that a longer resume is exact.

Both views together, 804 × 452 and 85 × 48 CSS pixels, in ms. Values smaller than the clock resolution can read as zero.

| Engine | Count | First draw | Impact | Busy mean | Busy p95 | Physics | Boundary | Solve | Read | Upload + draw |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Chromium | 210 | 15.1 | 0.7 | 0.63 | 0.8 | 0.39 | 0.02 | 0.19 | 0.02 | 0.23 |
| Chromium | 2100 | 8.2 | 3.9 | 5.37 | 8.7 | 5.12 | 0.05 | 4.30 | 0.03 | 0.22 |
| WebKit | 210 | 66 | <1 | 0.72 | 1 | 0.40 | <1 | 0.16 | <1 | 0.32 |
| WebKit | 2100 | 7 | 3 | 5.08 | 8 | 4.73 | 0.14 | 3.96 | <1 | 0.35 |

Only the 210 run includes cold graphics initialization. The 10× cost concentrates in solving pressure and forces. At rest, the display stops requesting frames. First paint exceeded 8.33 ms. Normal busy submission fit. Display callbacks averaged about 16.7 ms and GPU timers were unavailable, so 120 visible FPS remains unverified.
