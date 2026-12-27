# Liquid glass · S02

Build from the repository root with Node 26. The study installs the [optional Rapier package](https://github.com/promptctl/rapier/releases/tag/salva-0.21.0-2) only here. Every import, including the grip and joint code, resolves to that one instance.

```sh
pnpm install --frozen-lockfile
cd docs/design/probes/salva
npm ci
npm run build
open dist/index.html
```

The resulting HTML runs offline. Grab a corner, rotate, then release while moving. The hand travels at up to 4 m/s within the tray. Cut on the downswing. Compare the two drop densities and a miss. Reset before comparing the same shake with rigid ballast. The tank and the statusline share a sample. The yellow dash marks the initial fill, even if water spills into the surrounding tray.

Run `npm test` in this directory for the physical controls, browser checks and timing report. Use `npx playwright install chromium webkit` if the matching browser binaries are absent. The report arrays give CPU submission, physics, boundary update, solver including reaction, particle readout, drawing including uploads and both views, and display callback interval, all in milliseconds. Boundary and solver are parts of physics. The first array is the first gravity departure of the falling body. Busy values average the subsequent frames through tick 145. Each sampled callback advances one tick to compare identical work. The interactive page uses elapsed time. Timing is diagnostic.

## S02 observations

In offscreen Chromium 159 and WebKit 27.2, cutting at tick 28 preserved the swing and the scene rested at tick 510. The next shake lifted 30 samples above the opening at once and the test counted 24 returns below 0.6 m. The 0.4× and 1.75× drops reached minimum center heights of 0.447 and 0.233 m. Peak water height was 0.615 and 0.846 m, against 0.445 m for a miss. Compare the initial mass of the insert with the water using the native particle volume. Shaking can spill water into the tray.

Moving the rotating tank by (4, 4) m changed relative velocity by at most 0.000009 m/s with static samples and 0.000015 m/s with dynamic contacts. Before the [world-space correction](https://github.com/promptctl/salva/commit/b0667a84b91dcf600e90c3dc51c9154a54070ce2), even a single rotating wall differed by 3.14 m/s for static samples.

A fresh pipeline built from visible arrays and a Rapier snapshot at tick 98 diverged by 2.49 mm in one tick. An empty step *before* inserting those samples removed that first difference. Boundary prediction and XSPH read the previous interval. This experiment isolates the problem without establishing that a longer resume is exact.

Both views together, 804 × 452 and 85 × 48 CSS pixels, in ms. Values smaller than the clock resolution can read as zero.

| Engine | Count | First draw | Impact | Busy mean | Busy p95 | Physics | Boundary | Solve | Read | Upload + draw |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Chromium | 210 | 15.4 | 0.5 | 0.63 | 0.8 | 0.40 | 0.03 | 0.19 | 0.01 | 0.22 |
| Chromium | 2100 | 8.5 | 4.2 | 5.75 | 10.1 | 5.51 | 0.11 | 4.66 | 0.02 | 0.23 |
| WebKit | 210 | 12 | <1 | 0.72 | 1 | 0.44 | 0.05 | 0.15 | 0.05 | 0.23 |
| WebKit | 2100 | 7 | 4 | 5.93 | 10 | 5.44 | 0.05 | 4.53 | 0.04 | 0.45 |

Only the 210 run includes cold graphics initialization. The 10× cost concentrates in solving pressure and forces. First paint exceeded 8.33 ms. Normal busy submission fit. Display callbacks averaged about 16.7 ms and GPU timers were unavailable, so 120 visible FPS remains unverified.

The 210-particle drop stopped at tick 570 (4.75 s). Even a 300 × 187 px throw over 100 ms stayed inside the tray and rested at tick 1950. At rest the display stops requesting frames. The 2100-particle drop still moved at 20 s in both engines. The report records a null idle tick at that limit.
