---
id: motion-plan
name: Check the implementation plan before writing code
labels: [motion-study]
states: [impl]
---
## 2. Review the implementation plan before code

Check the recorded plan against the independent `/laws:plan-review`. Correct and repeat until the plan passes. If this use would have changed the design on day one, include the correction and migration of affected callers here.

1. Can we trace the planned code changes from input through the elementary model (B) to the visible result?
2. Does each physical fact have one owner, independent of how often we paint?
3. Can we swap a source or material without writing code for that pair?
4. Will the intended look follow from the model as the surroundings change?
5. Will the planned checks expose a convincing fake, a stale action or a broken combination?

## 3. Implement

Build B under `/laws:code` and `/laws:testing`. Keep automated checks off the user's screen. Try the predicted change and check what should stay fixed. For example, raise the floor during flight. A timed bounce misses the new floor. Compute the contact.

Use Three.js for the rendering primitives from the first drawing. Keep ink in material coordinates so two moving pieces can carry one live glyph across a gap. Reuse Rapier where its solver provides the relationship. Apply the same impulse or heat transfer only once. If a host boundary is wrong, change Candybar or RichJS at the source and verify the original use.
