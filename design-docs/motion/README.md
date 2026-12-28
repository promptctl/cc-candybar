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

## What Crosswind taught us

- **[If we designed the motion API again](api-retrospective.md)** looks back from the author’s side of a working transfer station. It asks how to cut one relationship without disturbing the others.
- **[If Candybar had been the first caller](api-retrospective-2.md)** starts with a real statusline. What happens when the reading changes while material is reassembling and letters are scrambling?
- **[Rendering lessons](rendering-lessons.md)** records the observations behind the Three.js-first study, [Shatter + Assemble & Scramble](rendering-lessons.md#the-threejs-first-study--shatter--assemble--scramble). It includes the shipped animation, frame times and replay links.

## Replay the retired station

The [original experiments and observations](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/examples/crosswind/README.md#other-interventions) are archived with their code. The live link at the top of that historical page has retired. Use the local replay below.

The last station build was [Crosswind 0.7.0](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/examples/crosswind/station.ts). From a clone with that commit, extract it into a temporary directory. The build packs its own library and installs that archive in a separate consumer. Installation may need network access. Open the printed HTML path in a WebGL2 browser. The built example runs offline.

```sh
(
  set -eo pipefail
  replay=$(mktemp -d)
  git archive 9738639776d82f68a712614c7ec78ed38382ca5f | tar -x -C "$replay"
  cd "$replay"
  pnpm install --frozen-lockfile
  pnpm crosswind
)
```

The [original authoring exercise](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/design-docs/motion/authoring.md) and [contributor design](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/design-docs/motion/architecture.md) explain the choices under test. The station authored its own spans. Binding an existing React control and splitting its material under live text remain production tests.

## Comparisons worth repeating

Use **New trial** at full width. Wait for the two layouts to settle. Operate the same controls on the RichJS strip and the React panel.

| Change | What to look for |
| --- | --- |
| Narrow just the panel. Send A17 and pull diagonally during reflow. While the water moves, change the fill and press the moving A17 label marked Inspect. | Only the wrapping layout moves its target. The rail resists the vertical pull. The grip stays local and the action reads the new value. Double push delivers two impulses in each view. A return during the 180 ms exit reclaims the body. After retirement it starts fresh. |
| Send A17. Cut the tow in flight, raise the stop or move it out of reach. | A17 coasts after release. A missing collision produces no stop impulse. The [controlled cut](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/test/integration/motion-constraints.test.ts) reverses the drive after 0.2 s. |
| Hold the vane, then bypass it without moving the fans. Switch to Pivot and drag its tip with both fans off. | Compare the current through the same region. The moving plate leaves a wake even in initially still air. |
| Replay from rest with Lift fan at 96%. Swap materials and replay the same 36 launch pairs. | The trajectories follow the new material properties. An in-flight batch keeps its original properties. Compare the [gas reaction and open edge](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/test/integration/motion-particles.test.ts). |
| Send at 42% fill, then full. Replace liquid with equal rigid ballast on a free rail. | At full capacity the sealed tank has no free surface. With room for a wave, the shell recoils against the moving liquid centroid. [Ballast removes that motion](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/test/integration/motion-liquid.test.ts). This tank could not admit a falling object. |
| Move the lamp across the held vane. Bypass the vane or enable a side light. | The shadow crosses surfaces. Changing one source leaves the other's contribution. The [pixel probe](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/test/browser/motion-light.ts) also checks opposite water slopes. |

On a narrow panel a receiver can leave the lamp beam. A nozzle can also move outside the measured view. Check the offscreen count before comparing the active populations. Launched and visible counts can differ as grains cross the boundary.

### Free the receiver

Set the lamp to **On stop**, select **Free** and compare with **Pinned**. Try the two vane dampers separately and together. Each couples a different moving anchor. Removing either leaves the other active. The moving lamp follows the receiver through the attachment alone.

In the [timed comparison](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/design-docs/motion/architecture.md#f09--what-recomposition-changed), changing Send to Inspect shifted the panel pin by about 3 px. Release 100 ms into the tow, after that refit. Contact first appeared in the same 25 ms sample for both variants per layout. After another 175 ms the free receiver moved 35 mm on the strip and 42 mm in the panel. The pinned receiver held. Water profiles differed by up to 6 mm. Freezing the lamp at its previous horizontal position changed A17's light. A fiber above contact differed by only 0.034 and 0.076 mm after 75 ms. Choose a scale that makes the wake visible before judging the art.

Rapier's zero-stiffness spring coupled two moving anchors. With 0.2 and 0.4 kg, 1 m/s relative speed and 0.36 N·s/m damping, the measured speed after 250 ms was 0.510 m/s against 0.509 predicted. Zeroing both parameters locked the axis in that version. Detaching the relationship released it.

### Cost of two active views

The [measurement record](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/examples/crosswind/README.md#check-behavior-and-cost-offscreen) lists the workload, per-version timings and presentation split. The [process test](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/test/integration/process/crosswind.test.ts) runs the [browser checks](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/test/browser/crosswind.ts). In the extracted directory after installing dependencies, run the headless Chrome cases with

```sh
pnpm build
pnpm test:process --runInBand --runTestsByPath test/integration/process/crosswind.test.ts -t Crosswind
```

The standard test times the DOM path and checks illuminated pixels separately. Linux CI uses software GLES for the latter. The Three.js timings came from separate local runs. Group both views' JavaScript callbacks by display timestamp. Record submission time separately. The 32-frame burst samples used 72 or 360 launches per view.

At 1100 × 820 the first 0.7.0 transfer took 4.8 ms p95, including 1.9 ms of presentation calls. The free lamp carrier with both dampers and 72 launches per view measured 4.7 ms including 1.8 ms for presentation calls. The resting station scheduled zero callbacks. These observations exclude later GPU completion and browser compositing. Compare a single intervention on the same machine. The [rendering notes](rendering-lessons.md) distinguish submission from visible work.

### Checks that caught plausible failures

A visible native panel can have a hidden WebKit document. Check the timer path in [the shared scheduler](../../src/render/animation-scheduler.ts) when animation frames stop. Explicit suspension pauses time. The station bounded catch-up after a stall to 100 ms and counted omitted time as suspended. Verify that a moving payload can keep a still shell awake, both sleep below tolerance and an input or drawing deadline wakes them again.

At UI scale a 3 CSS px gap produced a false contact in the earlier rail study. Check a true hit, a near miss and a removed stop at the same scale. Recheck the [original solver and scheduling assumptions](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/design-docs/motion/architecture.md) at the current dimensions before adopting a tolerance.
