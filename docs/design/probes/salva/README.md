# Photon wheel · v0.4

This study uses the existing motion package. For [CandyMotion v2](../../../../design-docs/motion-v2/README.md), reuse the physical comparisons and continuation checks. Keep this probe's package aliases and imports local to the study.

Build from the repository root with Node 26. The study installs the [optional Rapier package](https://github.com/promptctl/rapier/releases/tag/salva-0.21.0-4) only here. Every import, including the grip and joint code, resolves to that one instance.

```sh
pnpm install --frozen-lockfile
cd docs/design/probes/salva
npm ci
npm run build
open dist/index.html
```

The HTML runs offline. Press **Spin** to send a crest across the tank. Press **Reverse** before the water catches up. Try **Clear** to raise the axle, or change the mass of all four paddles and repeat. Changes to the axle, mass and contents start fresh trials. Shake or tilt the tank, grab a corner and release while moving. The hand travels at up to 4 m/s within the tray. The yellow dash marks the initial fill.

Four round paddles of radius 0.10 m orbit 0.36 m from an axle fixed to the vessel. The axle sits 0.835 m above the bed for **Skim** and 1.12 m for **Clear**. The motor delivers a single angular impulse to reach +10 or −10 rad/s, with the opposite impulse on the vessel. The luminous rims use the same paddle centres as the collision geometry.

Press **Save** during the splash. Change the load or reverse the wheel, then press **Restore**. The saved setup, motion, grips and clock resume together. Save while paused to return to a still frame. The checkpoint stays in this tab until the next save or reload. Save is disabled during pointer capture so restoring a saved UI never recreates a hand that left the canvas.

## Continuation

Run `npm test` here with the Playwright Chromium and WebKit binaries installed. For each case a fresh worker receives a checkpoint including the fractional clock phase and only the subsequent commands. It starts a new WASM instance. The live tank continues without reconstruction. The test compares every particle position and velocity and the pose and velocity of both moving bodies on each of the next 150 ticks. Cases cover a spin at tick 28 saved at tick 98, a shake saved before its first tick and partway through, a hand continuing to pull and release, and deletion followed by slot reuse. The failed edit changes both solvers before throwing. Separate checks cover a diverging branch, the partial tick, pause, idle, wake and teardown.

The S02 reconstruction from just visible fluid arrays and rigid bytes diverged by 2.49 mm in one tick. Boundary prediction and XSPH had been reading the previous interval. [Salva](https://github.com/promptctl/salva/tree/e9a83d853124878d02599e4aa52b8a21822f7125) now starts with the current interval, including on the first step. It saves both arenas, the timestep manager, material and solver settings, and ordered couplings. This build uses single-threaded DFSPH and XSPH. Snapshots are specific to the build.

[Upstream #71](https://github.com/dimforge/salva/pull/71) describes the collider ordering problem still present at b0667a8. A fixed grid hash seed also leaves contact traversal dependent on retained capacity. Insertion order now determines both visits. The solver reuses one coefficient per particle across neighboring contacts. Both divergence and dynamic prediction use motion relative to the wall. A zero-gravity uniform translation had induced relative speeds up to 1.25 m/s. The two native controls now preserve co-motion.

Each dynamic body has one velocity shared by all its boundary samples during the solve. Pressure and viscosity see the reaction from previous iterations. The light free-wall test checks energy and both linear and angular momentum. A momentum check alone missed a case that sent a 0.1 kg wall to 80 m/s after a 2 kg particle hit it at 4 m/s.

## Packaged observations

Offscreen Chromium 159 and WebKit 27.2 produced the same physical results. After 28 settling ticks we pulsed the rotor once. The mean horizontal speed of the water 25 ticks later distinguishes direct contact from shaking the tank through the axle.

| Trial | Water (m/s) | Rotor (rad/s) |
| --- | ---: | ---: |
| Heavy, forward | +0.171 | +4.36 |
| Heavy, reverse | −0.172 | −4.34 |
| Light, forward | +0.099 | +1.32 |
| Heavy, raised clear | +0.002 | +7.18 |

The heavy wheel produced 0.095 m/s peak lateral recoil. After a shake, the number of samples that had crossed the rim and had yet to return below 0.6 m inside the tank peaked at 17. The test counted 12 returns.

The panel and statusline share one upload. At 210 particles both solvers take one step per 120 Hz tick. At 2100 the same liquid mass uses three coupled steps per tick. Those runs came to rest at ticks 630 and 1380 respectively. Idle playback requested no further frames.

### Timing observations

The controlled trial advances one tick per display callback. Its busy mean covers the ticks after the pulse through tick 145. The playback trial includes elapsed steps, readout, upload, both views and the frame graph. Its p95 covers the callbacks after the first one through rest for 210 particles and through callback 48 for 2100. All times are milliseconds.

| Engine | Particles | Controlled busy mean | Of which physics | Playback mean | Playback p95 | Playback interval |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Chromium | 210 | 0.85 | 0.50 | 2.04 | 3.1 | 18.69 |
| Chromium | 2100 | 7.89 | 7.56 | 81.33 | 103.5 | 98.22 |
| WebKit | 210 | 1.08 | 0.57 | 2.37 | 3 | 33.33 |
| WebKit | 2100 | 7.76 | 7.24 | 61.85 | 92 | 63.36 |

These are CPU submission times from one run on this host. GPU timers were unavailable. The dense trial can fall behind even though the controlled frame takes under 8 ms on average. Playback processes up to eight ticks per callback. Neither measurement establishes 120 visible frames per second.
