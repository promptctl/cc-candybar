# Known issues

**Open contact prediction failure.** A free hook can accelerate under another spring during a step. The estimate in `src/tether.ts` uses the far end's initial velocity and misses that acceleration. In the tag, free hook and fixed post reproduction, both moving bodies begin awake. The tag enters the wall by 0.77 px without a first-tick contact. Refreshing predictions after a wake cannot address this case.

Other observations

- **Springs default to zero damping.** An undamped spring may never let the solver sleep (`src/values.ts`). Not run.
- **Internal names sit beside the public one.** `Tie` and `End` in `src/dynamics.ts` name what the public API calls an `Anchor`. `Tie` has one implementation.
- **`src/tether.ts` imports a type from its consumer.** It takes `Acceleration` from `src/solids.ts`, which calls the bound. The import is type-only, so there is no runtime cycle.
- **Untested path:** the errors `spring()` raises for bad points and settings.
