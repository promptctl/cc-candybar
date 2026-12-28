# Liquid glass · v0.4

This study uses the existing motion package. For [CandyMotion v2](../../../../design-docs/motion-v2/README.md), reuse the physical comparisons and continuation checks. Keep this probe's package aliases and imports local to the study.

Build from the repository root with Node 26. The study installs the [optional Rapier package](https://github.com/promptctl/rapier/releases/tag/salva-0.21.0-4) only here. Every import, including the grip and joint code, resolves to that one instance.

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

Run `npm test` here with the Playwright Chromium and WebKit binaries installed. For each case a fresh worker receives a checkpoint including the fractional clock phase and only the subsequent commands. It starts a new WASM instance. The live tank continues without reconstruction. The test compares every particle position and velocity and the pose and velocity of both moving bodies on each of the next 150 ticks. Cases cover a cut at tick 28 saved at tick 98, a shake saved before its first tick and partway through, a hand continuing to pull and release, and deletion followed by slot reuse. The failed edit changes both solvers before throwing. Separate checks cover a diverging branch, the partial tick, pause, idle, wake and teardown.

The S02 reconstruction from just visible fluid arrays and rigid bytes diverged by 2.49 mm in one tick. Boundary prediction and XSPH had been reading the previous interval. [Salva](https://github.com/promptctl/salva/tree/e9a83d853124878d02599e4aa52b8a21822f7125) now starts with the current interval, including on the first step. It saves both arenas, the timestep manager, material and solver settings, and ordered couplings. This build uses single-threaded DFSPH and XSPH. Snapshots are specific to the build.

[Upstream #71](https://github.com/dimforge/salva/pull/71) describes the collider ordering problem still present at b0667a8. A fixed grid hash seed also leaves contact traversal dependent on retained capacity. Insertion order now determines both visits. The solver reuses one coefficient per particle across neighboring contacts. Both divergence and dynamic prediction use motion relative to the wall. A zero-gravity uniform translation had induced relative speeds up to 1.25 m/s. The two native controls now preserve co-motion.

Each dynamic body has one velocity shared by all its boundary samples during the solve. Pressure and viscosity see the reaction from previous iterations. The light free-wall test checks energy and both linear and angular momentum. A momentum check alone missed a case that sent a 0.1 kg wall to 80 m/s after a 2 kg particle hit it at 4 m/s.

## Packaged observations

Offscreen Chromium 159 and WebKit 27.2 agreed on the physical observations. The cut preserved swing velocity and produced 0.046 m/s peak lateral recoil. The following shake lifted 30 samples above the rim at once and the test counted 24 returns below 0.6 m. The light and heavy drops reached center heights of 0.463 and 0.239 m. Peak water height was 0.534 and 0.772 m, against 0.446 m for a miss. Translating the rotating tank by (4, 4) m changed relative velocity by under 0.000015 m/s with either sampler.

One panel and one statusline share one solved sample and upload. At 210 particles both solvers take one step per 120 Hz tick. The 2100-particle control has the same liquid mass and uses three coupled steps per tick. The particles are about one-third the radius. With just one or two steps the pool stayed active past 20 s. The heavy drops now rest at 4.00 and 11.50 s respectively. Idle playback requests no further frames.

### Elapsed-time playback

CPU submission per display callback in milliseconds, including elapsed steps, readout, upload, both views and frame graph. The first column of timings is the first draw after starting the heavy drop. Mean and p95 cover the remaining callbacks through idle at 210 and through callback 48 at 2100. Interval is the observed display callback spacing.

| Engine | Particles | First | Mean | p95 | Interval |
| --- | ---: | ---: | ---: | ---: | ---: |
| Chromium | 210 | 0.3 | 1.21 | 1.3 | 16.67 |
| Chromium | 2100 | 7.7 | 46.68 | 66.1 | 52.83 |
| WebKit | 210 | 2 | 2.10 | 3 | 33.33 |
| WebKit | 2100 | 20 | 30.62 | 57 | 34.77 |

Normal submission fit the 8.33 ms budget. GPU timers were unavailable and the hosts delivered 60 and 30 callbacks per second, so 120 visible FPS remains unverified. Dense playback can fall behind. The catch-up limit is eight ticks per callback.

### Controlled one-tick frames

One tick per callback with the 804 × 452 panel and 85 × 48 statusline. First impact is the first departure of the falling body from gravity alone. Busy means cover the subsequent frames through tick 145. Boundary and solver times are included in physics and sum all three substeps for dense water. Solver time includes transmitting impulses. Readout can fall below clock resolution. The raw report arrays end with callback interval.

| Engine | Particles | Impact | Busy | p95 | Physics | Boundary | Solve | Read | Upload + draw |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Chromium | 210 | 0.9 | 0.81 | 0.9 | 0.52 | 0.03 | 0.26 | 0.01 | 0.27 |
| Chromium | 2100 | 7.6 | 8.69 | 12.4 | 8.42 | 0.40 | 5.59 | 0.02 | 0.26 |
| WebKit | 210 | 1 | 0.95 | 1 | 0.48 | 0.02 | 0.24 | <0.01 | 0.48 |
| WebKit | 2100 | 7 | 8.43 | 12 | 8.10 | 0.37 | 5.35 | 0.01 | 0.32 |

At 10×, the three solves together took 5.35–5.59 ms per tick. S02 took 4.53–4.66 ms for a single, longer solve that failed to settle. These are different integration workloads. The initial shader preparation and first draw took 106 ms in Chromium and 32 ms in WebKit. The controls become active after preparation. Timings are diagnostic, with correctness checked by physical observations and work counts.
