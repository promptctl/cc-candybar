# Crosswind

Send a sample from intake to inspection. Both layouts show the same A17 reading and action. Each has its own geometry, motion and grip.

## Run the station

From the Candybar repository root with dependencies installed, run `pnpm crosswind`. Open `examples/crosswind/dist/index.html` directly. The build packs [the library](../../packages/motion/README.md), installs the tarball and the example's dependencies in a temporary directory, checks [a single control](one-button.ts) and the station with strict TypeScript and bundles a local script. Building may need npm access. The page runs offline. This creates a local package without publishing to a registry.

- Press **Send**. While it moves, change the fill. Press **Inspect** to report the current reading.
- Narrow the React panel until a control wraps. Watch the RichJS strip hold its position.
- Drag a corner, change a destination and let go. **Double push** sends two equal impulses to each view, even inside one MobX transaction.
- Insert the two-line QC tag. Remove and immediately restore A17 to interrupt its 180 ms retirement. Let it retire fully for a fresh placement.

[The application](station.ts) connects `control`, `action`, `value`, `fromMobx` and `events` to `follow`, `draggable` and `impulse`. [The panel](panel.tsx) mounts the two layouts and reads status without a render loop. [The design exercises](../../design-docs/motion/authoring.md) explore the rest of the library.

## Check behavior and cost offscreen

```sh
pnpm test:unit --runInBand --runTestsByPath test/unit/motion-step.test.ts
pnpm test:worker --runInBand --runTestsByPath test/integration/motion-control.test.ts
pnpm test:process --runInBand --runTestsByPath test/integration/process/crosswind.test.ts
```

The last command needs the repository's headless Chrome runner. It reports the first transfer at 1100 × 820. The [browser exercise](../../test/browser/crosswind.ts) adds both views' scheduled callback times for each display timestamp. It also times the presentation calls inside those callbacks. Neither number includes later browser paint. The first local sample had 55 active frames, 1.1 ms p95 combined and 0.3 ms p95 in presentation. During two display opportunities at rest there were zero motion callbacks. The controlled clock test also checks the pending queue. Compare the same intervention and viewport on the same machine when adding a system.
