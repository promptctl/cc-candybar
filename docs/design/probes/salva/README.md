# Liquid glass · v0.3

Build from the repository root with Node 26. The study installs the [optional Rapier package](https://github.com/promptctl/rapier/releases/tag/salva-0.21.0-3) only here. Every import, including the grip and joint code, resolves to that one instance.

```sh
pnpm install --frozen-lockfile
cd docs/design/probes/salva
npm ci
npm run build
open dist/index.html
```

The resulting HTML runs offline. Grab a corner, rotate, then release while moving. The hand travels at up to 4 m/s within the tray. Cut on the downswing. Compare the two drop densities and a miss. Reset before comparing the same shake with rigid ballast. The tank and the statusline share a sample. The yellow dash marks the initial fill, even if water spills into the surrounding tray.

Press **Save** during the splash. Change the load or drop another tag, then press **Restore**. The saved setup, motion, grips and clock resume together. Save while paused to return to a still frame. The checkpoint stays in this tab until the next save or reload. Save is disabled during pointer capture so restoring a saved UI never recreates a hand that left the canvas.

## Continuation

Run `npm test` here with the Playwright Chromium and WebKit binaries installed. For each case a fresh worker receives a checkpoint and only the subsequent commands. It starts a new WASM instance. The live tank continues without reconstruction. The test compares every primary particle position and velocity and the pose and velocity of both moving bodies on each of the next 150 ticks. Cases cover a cut at tick 28 saved at tick 98, a shake saved before its first tick and partway through, a hand continuing to pull and release, and deletion followed by slot reuse. The failed edit changes both solvers before throwing. Separate checks cover a diverging branch, the partial tick, pause, idle, wake and teardown.

The S02 reconstruction from just visible fluid arrays and rigid bytes diverged by 2.49 mm in one tick. Boundary prediction and XSPH had been reading the previous interval. [Salva](https://github.com/promptctl/salva/tree/88484be07ab6bec56fc46fca1b227531d75dc18a) now starts with the current interval, including on the first step. It saves both arenas, the timestep manager, material and solver settings, and ordered couplings. This build uses single-threaded DFSPH and XSPH. Snapshots are specific to the build.

[Upstream #71](https://github.com/dimforge/salva/pull/71) describes the collider ordering problem still present at b0667a8. A fixed grid hash seed also leaves contact traversal dependent on retained capacity. Insertion order now determines both visits. The solver reuses one coefficient per particle across neighboring contacts. Both divergence and dynamic prediction use motion relative to the wall. A zero-gravity uniform translation had induced relative speeds up to 1.25 m/s. The two native controls now preserve co-motion.

## Packaged observations

Offscreen Chromium 159 and WebKit 27.2 agreed on the physical observations. The cut preserved swing velocity and produced 0.050 m/s peak lateral recoil. The following shake lifted 51 samples above the rim at once and the test counted 42 returns below 0.6 m. The light and heavy drops reached center heights of 0.458 and 0.241 m. Peak water height was 0.666 and 0.832 m, against 0.445 m for a miss. Translating the rotating tank by (4, 4) m changed relative velocity by under 0.000015 m/s with either sampler.

One panel and one statusline share one solved sample and upload. At 210 particles both solvers take one step per 120 Hz tick. The 2100-particle control has the same liquid mass and uses two coupled steps per tick. At the finer spacing one step allowed samples into the base on impact and the pool stayed active past 20 s. The heavy drops now rest at 4.50 and 10.25 s respectively. Idle playback requests no further frames.

### Elapsed-time playback

CPU submission per display callback in milliseconds, including elapsed steps, readout, upload, both views and frame graph. The first column of timings is the first draw after starting the heavy drop. Mean and p95 cover the remaining callbacks through idle at 210 and through callback 48 at 2100. Interval is the observed display callback spacing.

| Engine | Particles | First | Mean | p95 | Interval |
| --- | ---: | ---: | ---: | ---: | ---: |
| Chromium | 210 | 0.3 | 1.12 | 1.3 | 16.67 |
| Chromium | 2100 | 5.4 | 21.03 | 38.5 | 28.01 |
| WebKit | 210 | 2 | 2.35 | 5 | 33.33 |
| WebKit | 2100 | 23 | 24.55 | 43 | 34.72 |

Normal submission fit the 8.33 ms budget. GPU timers were unavailable and the hosts delivered 60 and 30 callbacks per second, so 120 visible FPS remains unverified. Dense playback can fall behind. The catch-up limit is eight ticks per callback.

### Controlled one-tick frames

One tick per callback with the 804 × 452 panel and 85 × 48 statusline. First impact is the first departure of the falling body from gravity alone. Busy means cover the subsequent frames through tick 145. Boundary and solver times are included in physics and sum both substeps for dense water. Solver time includes transmitting impulses. Readout can fall below clock resolution. The raw report arrays end with callback interval.

| Engine | Particles | Impact | Busy | p95 | Physics | Boundary | Solve | Read | Upload + draw |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Chromium | 210 | 0.7 | 0.77 | 0.9 | 0.50 | 0.03 | 0.23 | <0.01 | 0.27 |
| Chromium | 2100 | 17.6 | 7.25 | 13.1 | 6.99 | 0.24 | 4.99 | 0.02 | 0.25 |
| WebKit | 210 | 1 | 1.33 | 3 | 0.70 | 0.09 | 0.30 | 0.02 | 0.61 |
| WebKit | 2100 | 16 | 7.29 | 17 | 6.84 | 0.20 | 4.99 | 0.05 | 0.40 |

The initial shader preparation and first draw took 77 ms in Chromium and 26 ms in WebKit. The controls become active after preparation. Timings are diagnostic, with correctness checked by physical observations and work counts.
