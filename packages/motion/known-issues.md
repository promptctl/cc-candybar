# Known issues

Small or unproven issues in connections and the joint bound. None has a failing test yet.

- **Springs default to zero damping.** An undamped spring may never let the solver sleep (`src/values.ts`). Not run.
- **Internal names sit beside the public one.** `Tie` and `End` in `src/dynamics.ts` name what the public API calls an `Anchor`. `Tie` has one implementation.
- **`src/tether.ts` imports a type from its consumer.** It takes `Acceleration` from `src/solids.ts`, which calls the bound. The import is type-only, so there is no runtime cycle.
- **Untested path:** the errors `spring()` raises for bad points and settings.
