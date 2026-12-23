# Known issues

Small or unproven issues in connections and the joint bound. None has a failing test yet.

- **Spring settings are compared in two places.** `sameConnections` and `Link.matches` in `src/dynamics.ts` each compare stiffness, damping and length. A field added to one and not the other makes the solver split time without rebuilding the joint, or rebuild it without splitting time.
- **The contact bound skips a spring whose ends coincide.** `tetherAcceleration` in `src/tether.ts` skips a tether at zero distance. A spring with a rest length above zero still pushes there with stiffness × length, so the bound is too low and a contact can be predicted late. Not run.
- **The contact bound treats the far end as still.** In `src/tether.ts` the far end's velocity enters only the damping term, so its travel during the interval never changes the stretch. A partner falling toward or away from the body can pull harder than the bound allows. How large the error gets is not measured.
- **A grip's spring constants can drift from its bound.** The grip's joint takes its stiffness and damping from the body's mass when the grip is made (`src/grip.ts`), and its bound reads the current mass. A reshape or transfer that changes the mass leaves the two apart, although the comment says they share one source. This predates connections.
- **Springs default to zero damping.** An undamped spring may never let the solver sleep (`src/values.ts`). Not run.
- **The Link comment overstates when a joint exists.** It says a joint exists while the rule is installed and both ends lie on attached material. When both ends lie on one piece, no joint is made (`src/dynamics.ts`).
- **Internal names sit beside the public one.** `Tie` and `End` in `src/dynamics.ts` name what the public API calls an `Anchor`. `Tie` has one implementation.
- **`src/tether.ts` imports a type from its consumer.** It takes `Acceleration` from `src/solids.ts`, which calls the bound. The import is type-only, so there is no runtime cycle.
- **Untested paths:** changing an installed spring's settings, a connection with both ends on one piece, and the errors `spring()` raises for bad points and settings.
