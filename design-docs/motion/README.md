# Physical motion

**New work follows the [approved CandyMotion v2 direction](../motion-v2/README.md).** This directory records the existing package, earlier proposals and experimental evidence. Keep the [Rapier binding policy](rapier-bindings.md) in force for both codebases.

[Try the existing package](../../packages/motion/README.md) to move a RichJS control. Use the [earlier API proposal](production-api.md) and its [examples](production-api.md#check-the-examples) to recover use cases and comparisons for migration.

## Measure the 120 Hz fracture budget

Run the [headless Chrome benchmark](../../test/integration/process/motion-fracture.bench.ts) on an otherwise idle machine. Set `CHROME_BIN` if Chrome is outside its usual location.

```sh
pnpm exec jest --config jest.process.config.js --runInBand --reporters=default --testMatch '**/motion-fracture.bench.ts'
```

Prefix the command with `MOTION_FRACTURE_CONTACTS=all` to include collisions between loose fragments. The default matches the playground’s **Scene only** setting. The library defaults to full collisions. Both modes keep continuous detection against the scene.

Add `MOTION_FRACTURE_STRESS=10` for 240 turns with ten simultaneous real rows on the same device. Each row runs its own world. At this viewport the minimum counts are 2,610 detached pieces in RichJS and 2,370 in React. This measures the cost of scaling the whole workload. Packing ten times as many chips into one span also changes contact density. For that separate experiment in a scratch build of [the tessellator](../../packages/motion/src/fracture.ts), multiply the seed target by 11, divide the minimum seed spacing by √11 and the minimum cell area by 11. Count actual pieces after merging small cells. Keep the sheet, impact, floor and time step unchanged.

Each fresh page opens both hosts and clicks **Shatter row** on one. The benchmark measures 552 turns at one simulation tick per turn. `readyMs` measures navigation until both actions are enabled. `firstDebrisMs` runs from the click through the first turn with detached pieces.

Compare the first second and subsequent turns against **8.33 ms**. The first combined cost includes the synchronous click (`clickMs`) and both hosts’ work through the canvas copies. The struck host’s own timings overlap the combined cost.

These are main-thread costs. Browser scheduling, GPU completion and physical display cadence require separate measurements. The run rejects a missed simulation tick or a failed rupture. Wall times are reported for comparison and never gate CI.

When comparing launches, also try a strike after the page has sat idle. In Chrome, a cold page could beat a warm one. With `--js-flags=--trace-deopt --trace-wasm-compilation-times`, the first new collider type showed a wrong call target followed by an 11.5 ms synchronous recompile of Rapier’s step. [Device preparation](../../packages/motion/src/ready.ts) runs the first step with mixed shapes in a restored world because a commit opens a snapshot before applying input. Check both the live and restored paths if the binding changes.

## Compare contact and fluid response

In the [letterpress example](../../packages/motion/README.md#fire-a-letterpress-punch), accelerate the letter toward a printing block. Save the state before impact. Use `observeTouches()` and wait for `stamped(frame)` to identify contact between the letter and the block. Stamp the block and retract the punch. A predictive impulse across a gap must leave the block blank. From the same checkpoint, retract early to miss or unlatch the block to let it slide on contact.

In the [Photon wheel study](../../docs/design/probes/salva/README.md), spin four luminous paddles on an axle mounted to the movable vessel. Reverse mid-sweep and watch the change in current. Repeat with the axle raised clear of the water. The motor still turns the rotor and the vessel still feels the opposite angular impulse. Compare light and heavy paddles at the same axle height to isolate the effect of inertia.

In separate offscreen Chromium and WebKit trials, the paddles had a radius of 0.1 m and their centres ran 0.36 m from the axle. With the axle 0.835 m above the vessel floor, starting at +10 or −10 rad/s gave mean horizontal water velocities of +0.171 and −0.172 m/s after 25 ticks. At 1.12 m, the same positive spin gave +0.002 m/s.

## What Crosswind taught us

- **[If we designed the motion API again](api-retrospective.md)** examines how an author can change one relationship while the rest of a scene keeps moving.
- **[If Candybar had been the first caller](api-retrospective-2.md)** starts with a real statusline. What happens when the reading changes while material is reassembling and letters are scrambling?
- **[Rendering lessons](rendering-lessons.md)** records the observations behind the Three.js-first study, [Shatter + Assemble & Scramble](rendering-lessons.md#the-threejs-first-study--shatter--assemble--scramble). It includes the shipped animation, frame times and replay links.

The retired Crosswind station used its own React spans. Binding an existing React control and splitting its material under live text remain separate tests. The following observations come from Crosswind 0.7.0 at `973863977`.

### Comparisons worth repeating

| Change | What to look for |
| --- | --- |
| Narrow just the panel. Change the fill and press the gauge during reflow. | Only the wrapping layout moves its target. The grip stays local and the action reads the new value. A return during the 180 ms exit reclaims the body. After retirement it starts fresh. |
| Hold the vane, then bypass it without moving the fans. Drag the tip around its pivot with both fans off. | Compare the current through the same region. The moving plate leaves a wake even in initially still air. |
| Swap tracer materials and repeat the same 36 launch pairs. | The trajectories follow the new material properties. An in-flight batch keeps its original properties. Compare the [gas reaction and open edge](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/test/integration/motion-particles.test.ts). |
| Compare a sealed tank at 42% fill, then full, then with equal rigid ballast. | At full capacity the tank has no free surface. With room for a wave, the shell recoils against the moving liquid centroid. [Ballast removes that motion](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/test/integration/motion-liquid.test.ts). |
| Move the lamp across the held vane. Bypass the vane or enable a side light. | The shadow crosses surfaces. Changing one source leaves the other's contribution. The [pixel probe](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/test/browser/motion-light.ts) also checks opposite water slopes. |

On a narrow panel a receiver can leave the lamp beam. A nozzle can also move outside the measured view. Check the offscreen count before comparing the active populations. Launched and visible counts can differ as grains cross the boundary.

### Compare a free receiver with a pinned one

In the [timed comparison](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/design-docs/motion/architecture.md#f09--what-recomposition-changed), a button label change shifted the panel pin by about 3 px. Contact first appeared in the same 25 ms sample for both variants per layout. After another 175 ms the free receiver moved 35 mm on the strip and 42 mm in the panel. The pinned receiver held. Water profiles differed by up to 6 mm. A nearby fiber differed by only 0.034 and 0.076 mm after 75 ms. Choose a scale that makes the wake visible before judging the art.

Rapier's zero-stiffness spring coupled two moving anchors. With 0.2 and 0.4 kg, 1 m/s relative speed and 0.36 N·s/m damping, the measured speed after 250 ms was 0.510 m/s against 0.509 predicted. Zeroing both parameters locked the axis in that version. Detaching the relationship released it.

### Cost of two active views

The [measurement record](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/examples/crosswind/README.md#check-behavior-and-cost-offscreen) lists the workload, per-version timings and presentation split. The browser checks timed the DOM path and checked illuminated pixels separately. The Three.js timings came from separate local runs. Group both views' JavaScript callbacks by display timestamp. Record submission time separately. The 32-frame burst samples used 72 or 360 launches per view.

At 1100 × 820 the first 0.7.0 run took 4.8 ms p95, including 1.9 ms of presentation calls. The free lamp carrier with both dampers and 72 launches per view measured 4.7 ms including 1.8 ms for presentation calls. The resting station scheduled zero callbacks. These observations exclude later GPU completion and browser compositing. Compare a single intervention on the same machine. The [rendering notes](rendering-lessons.md) distinguish submission from visible work.

### Checks that caught plausible failures

A visible native panel can have a hidden WebKit document. Check the timer path in [the shared scheduler](../../src/render/animation-scheduler.ts) when animation frames stop. Explicit suspension pauses time. The station bounded catch-up after a stall to 100 ms and counted omitted time as suspended. Verify that a moving payload can keep a still shell awake, both sleep below tolerance and an input or drawing deadline wakes them again.

At UI scale a 3 CSS px gap produced a false contact in the earlier rail study. Check a true hit, a near miss and a removed stop at the same scale. Recheck the [original solver and scheduling assumptions](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/design-docs/motion/architecture.md) at the current dimensions before adopting a tolerance.
