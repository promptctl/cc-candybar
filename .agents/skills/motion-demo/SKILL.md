---
name: motion-demo
description: Build or extend an interactive CandyMotion demo on this repository's GitHub Pages site. Reuse the Shatter, Spin Paint and Shadow Play design kit for editable controls, timing, presets and source. Use motion-tranche for engine roadmap planning.
---

# Build a CandyMotion playground

Start with the visitor. Name what they will make, the first gesture they will try, and a second choice that produces a visibly different outcome. Identify the exact public library operation and the reading that explains the difference. Open the closest existing demo first. Follow [AGENTS.md](../../../AGENTS.md), the repository's Lit workflow and [public delivery](../../../design-docs/motion-v2/EVOLUTION.md#public-delivery). Keep engineering probes in tests.

## Choose the smallest host

For a scene that can be sampled at an arbitrary time, use the studio below. [Spin Paint](../../../site/ui/studio/spin.ts) releases paint from moving marks. [Shadow Play](../../../site/ui/studio/shadow.ts) measures illumination after a cut filter turns. Both render the same scene in the live stage, recipe shelf and comparison.

For an existing player that owns its simulation, edits and display, keep those owners. [Shatter](../../../site/ui/shatter/controls.ts) uses the kit's curve editor, previews, slider fill, reset buttons and transfer links on its existing controls. Give it one clock and one authoritative player. Share the shape of a curve and let the destination specify its endpoints and units. Describe any control trace as a trace. Open the real player for the result.

## Add a sampled scene

1. Add a row in [site/studio.json](../../../site/studio.json) with a stable slug, relative filename, title and a concrete invitation. Use a unique lowercase slug. The build reads the file at startup. Restart the dev server after editing it.
2. In `site/ui/studio/<slug>.ts`, export an [Instrument](../../../site/ui/studio/instrument.ts). Spread `destination("<slug>")` into the descriptor. Add it to the scene list in [catalog.ts](../../../site/ui/studio/catalog.ts). The build supplies the page, navigation, versioned assets and source. Mark one readable engine call between standalone `// snippet` and `// end-snippet` comments for **View code**.
3. Declare panels, controls, a primary action, meters and playable recipes. Choose one continuous motion target with valid endpoints. Use stable control keys across releases. A recipe overrides a subset of the defaults. A range can record drags or accept a cubic or spring. See [tracks.ts](../../../site/ui/studio/tracks.ts) and [settings.ts](../../../site/ui/studio/settings.ts). Reuse the inspector, transport, presets and gallery. A new control should appear in the saved take and undo history automatically.
4. Give each `create()` its own scene. Draw into the supplied 1000 × 640 logical canvas, positive Y down. Map display coordinates to the physical frame explicitly. Read `frame.get(key)` now, `frame.sample(key, seconds)` for a past emission, `frame.seed` for reproducible choices and `frame.actions` for actions already due. Return meter values in declaration order. Pointer edits return a patch of control values. The host owns recording, playback and repaint. Rewinding and rendering a thumbnail must leave the main take unchanged.

## Prove it

- Run `pnpm run site:dev`. From the guide, try the first gesture and the second choice on desktop and phone. Compare the measured effect at a fixed time. Pause, seek back, replay, edit a curve, transfer it, save and reopen. Verify **View code** matches the scene on disk. Check that clipping, slow loads and reduced motion leave every control usable.
- Exercise the data contract in [the renderer-free fixture](../../../test/unit/studio.test.ts) and the actual shipped UI with [the browser visitor](../../../test/browser/studio.ts). Run the relevant tests with `pnpm test:unit --runInBand --runTestsByPath test/unit/studio.test.ts` and `pnpm test:process --runInBand --runTestsByPath test/integration/process/studio.test.ts`. Run `pnpm typecheck` and `pnpm run site:build`.
- Complete independent review and verify through the actual guide on the PR preview and production. Record both visible outcomes, URL and deployed revision. Run `node scripts/check-motion-pages.mjs <merge-sha> <route.html>` on production.
