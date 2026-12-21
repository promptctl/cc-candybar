# Crosswind

Send a sample from intake to inspection. Both layouts show the same A17 reading and action. Each has its own geometry, motion and grip.

## Run the station

[Open the live motion lab](https://promptctl.github.io/cc-candybar/main/crosswind.html). From the Candybar repository root with dependencies installed, run `pnpm crosswind`. Open `examples/crosswind/dist/index.html` directly. The build packs [the library](../../packages/motion/README.md), installs the tarball and the example's dependencies in a temporary directory, checks [a single control](one-button.ts) and the station with strict TypeScript and bundles a local script. Building may need npm access. The page runs offline. This creates a local package without publishing to a registry.

- With **Sample fill** at 42%, choose **Send A17**. Watch the turquoise surface as the stop arrests the shuttle. Drag A17 back before the water settles and change the amount. Press the moving label to read the new percentage. Repeat with an empty tank and a full one. At 100% there is no room for a wave. The [free-rail comparison](../../test/integration/motion-liquid.test.ts) isolates recoil by replacing the liquid with equal rigid ballast.
- **Release tracers** sends 36 paired launches through both layouts. Mint threads mark fibers and coral dots mark grains. Try the lift fan at 96% and pull the right end of the vane as the burst leaves. Compare with the other layout. Select **Swap materials** to exchange the properties for the next burst. The existing points continue their original flights.
- For a controlled comparison, set **Lift fan** to 96% at full width and choose **Replay from rest**. Each layout returns A17 to intake, waits for its supports to settle, then starts the selected fans and launches the same pairs together. Toggle **Swap materials** and replay. The marks keep their shapes and colors, but the other color falls first. At narrow widths, check the offscreen count for missed launches. **New trial** resets the station and width while retaining the swap setting. The [recipe](tracers.ts) supplies materials, ink and starting conditions.
- At full width, raise **Lift fan** to 96%. Its nozzle rides on the drive. **Side fan** adds a source on the stop. Arrow direction and length show the actual current. A fan out of range has its nozzle outside that view. Widen the panel or change the position of the drive or stop. The vane reading is the magnitude of its load in millinewtons.
- Try **Pivot** to turn or drag the plate, **Held** to fix it, then **Bypass** to withdraw its exposed surface. The outline reserves the same slot so the fans stay put. Switch both fans off to watch the remaining air leave. A rapid drag in still air creates its own wake.
- Begin with **New trial**. Press **Send A17** at full width. The gold tow pulls the sample until the pinned stop takes the load. **Inspect** reports the current fill, even if it changed during travel.
- Repeat with **Raised** and wait for the stop to clear before sending. Watch the contact readings. Try **Cut tow** as the drive starts to move. Only the tow goes away. A17 coasts along its rail. Change the stop offset to move it into or out of reach.
- In a fresh trial choose **Free** before sending. Compare the stop's recoil with the pinned run. For a repeatable timed cut, use the [controlled test](../../test/integration/motion-constraints.test.ts) which releases after 48 steps (0.2 s), reverses the drive and compares the intact run.
- Narrow the React panel until a control wraps. Watch the RichJS strip hold its position.
- Drag the end of the blue vane to turn it around the dot. Pull A17 diagonally to feel the horizontal constraint. **Double push** sends two equal impulses to each view, even inside one MobX transaction.
- Insert the two-line QC tag. Remove and immediately restore A17 to interrupt its 180 ms retirement. Let it retire fully for a fresh placement.

[The application](station.ts) connects `control`, `action`, `value`, `fromMobx` and `events` to the package's springs, joints, contact, grip and impulses. [The panel](panel.tsx) mounts the two layouts and reads status without a render loop. [The design exercises](../../design-docs/motion/authoring.md) explore the rest of the library. The [API retrospective](../../design-docs/motion/api-retrospective.md) works through what we would change if we started over.

## Check behavior and cost offscreen

```sh
pnpm test:unit --runInBand --runTestsByPath test/unit/motion-step.test.ts test/unit/motion-sweep.test.ts test/unit/motion-liquid.test.ts
pnpm test:worker --runInBand --runTestsByPath test/integration/motion-control.test.ts test/integration/motion-constraints.test.ts test/integration/motion-air.test.ts test/integration/motion-particles.test.ts test/integration/motion-liquid.test.ts
pnpm test:process --runInBand --runTestsByPath test/integration/process/crosswind.test.ts
```

The last command needs the repository's headless Chrome runner. It reports the first transfer at 1100 × 820. The [browser exercise](../../test/browser/crosswind.ts) adds both views' scheduled callback times for each display timestamp. It also times the presentation calls inside those callbacks. Neither number includes later browser paint. The local pinned trial at 0.2.0 had 72 active frames, 1.9 ms p95 combined and 0.6 ms p95 in presentation. During two display opportunities at rest there were zero motion callbacks. The controlled clock test also checks the pending queue. In 0.3.0 the first pinned transfer with the coupled air had 95 active frames at 1.1 ms p95. With both fans running, the same browser measured 1.1 ms p95 combined and 0.3 ms in presentation at each of two React panel areas (171,776 and 187,044 pixels, including a wrap). The combined station returned to zero idle callbacks. In 0.4.0, with both fans running and A17 moving, 72 tracers per layout took 2.2 ms p95 in the combined callbacks including 0.3 ms in presentation. A second burst of 360 per layout on the return journey took 3.8 ms p95 including 0.3 ms in presentation. Each sample covers 32 display frames. Both views returned to zero scheduled frames.

In 0.5.0, the two loaded views took 1.3 ms p95 on the first trip including 0.5 ms in presentation. The normal and busy bursts during transfer took 3.1 ms and 5.3 ms p95, respectively, including 0.3 ms and 0.5 ms in presentation. The water can keep moving after the carriage comes to rest. Both views went idle. Compare the same intervention and viewport on the same machine when adding a system.
