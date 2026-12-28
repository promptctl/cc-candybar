# CandyMotion v2

**Approved direction for CandyMotion.** Build a data-driven simulation framework for live applications in TypeScript. The [core design](CORE.DESIGN.md) governs new work. Apply `laws:code` from the first specification through each migration.

An author should be able to combine a moving support, a glowing fragment and a liquid without implementing a special interaction for that scene. Prefer Houdini's approach wherever it meets the needs of live UI. Describe objects, geometry, properties, relationships, fields and operations as typed data. Solvers advance a persistent world. Authors compose behavior through public capabilities. Changing the drawing, cancelling a transition or adding a view must leave physical lifetime and the world's decision to sleep independent of those features.

Start with [geometry and correspondence](CORE.DESIGN.md#38-geometry-and-correspondence). Authors can cut fitted artwork, retain attributes and inspect coverage before creating a world. The same data can drive anchors, collision proxies, drawing and picking. [Views and input](CORE.DESIGN.md#39-views-input-and-resource-lifetime) connect what was displayed to what is actionable now.

[Sparks and apparent heat](CORE.DESIGN.md#heat-as-a-visual-effect) are appearance controls. Visual realism and low cost guide the effect. A physical particle is only needed when its motion must affect the simulation.

## Approved initial specification

Brandon approved revision `6c4dd219dff4ff37` on the specification epic `candybar-motion-contracts-21t5`. The [original revision](https://github.com/promptctl/cc-candybar/tree/e031de88c607ded248cfdf7dd7b777af2e1f4d46/design-docs/motion-v2) included the working process. Its five design files have revision `77ceebe644581655`. The process in EVOLUTION.md evolves separately. The examples describe behavior to prove during implementation.

| Document | Contract |
| --- | --- |
| [World model](MODEL.md) | How conversions preserve correspondence, claims survive retargeting, inputs resolve and computations run together |
| [Participation](PARTICIPATION.md) | Exactly what each of thirteen roles can require and must supply |
| [Type-checked authoring examples](authoring.ts) | Which uses an author can express and which errors the type system can exclude |
| [Conformance](CONFORMANCE.md) | All section 9 cases, [five live studies](CONFORMANCE.md#live-applications) and an independent combined application |
| [Evolution](EVOLUTION.md) | How to challenge and simplify the model, record the review decision and refactor the whole codebase twice per behavior |

Run `node scripts/check-motion.mjs approved` from the repository root to verify the initial handoff against the recorded decision. Run `node --test scripts/motion-workflow.test.mjs` to exercise the workflow checks with the installed Lit. Subsequent revisions follow the [evolution process](EVOLUTION.md).

## Two independent codebases in this repository

| Codebase | Source root | Package identity |
| --- | --- | --- |
| Existing implementation | `packages/motion` | `@promptctl/motion` |
| CandyMotion v2 target | `packages/motion-v2` | `@promptctl/candymotion` |

**No imports in either direction, including during migration.** Keep each package independent through its source, types, tests, examples, build and published output. A type-only import, a re-export, a path alias, a dynamic import or a helper that loads the other implementation still crosses the boundary. Neither package may depend on the other transitively. Both may depend directly on independent libraries such as Rapier.

The existing package keeps its name. A consumer moves to v2 by using the new package directly. A compatibility wrapper around the existing implementation would preserve its hidden dependencies and prevent an independent build.

Run `npm run check:motion` from the repository root to check the specification, workflows and package boundary and exercise the [public example](../../packages/motion-v2/README.md) in a clean installation. The repository typecheck also checks both dependency directions.

## Order of work

The three epics in the existing Lit store depend on each other in this order. Use `lit ls --type epic --labels motion-v2 --columns id,state,blocked,title` to see their status. Apply `motion-v2` and exactly one workflow label to each ticket. Use `motion-spec` for the specification and `motion-build` for foundation and migration. Run the [lit-workflow skill](../../.agents/skills/lit-workflow/SKILL.md) at each phase.

1. **Specify the foundation** (`candybar-motion-contracts-21t5`). Define the fundamental representations and participation contracts from the approved design and the behaviors the library has to support. Trace geometry, derived facts, retained state, relationships, views and external actions through the same contracts. Review what each participant supplies and what the world provides with Brandon before implementation.
2. **Build the foundation in isolation** (`candybar-motion-foundation-lejn`). Prove typed selections and mappings on values alone, then exercise the fundamental systems and their components together. Demonstrate that independently authored participants compose in a running world, can come to rest and wake, and can continue from saved state without a renderer or transition. Establish automated checks for forbidden imports in both directions and independent builds and tests before migrating functionality.
3. **Migrate capabilities** (`candybar-motion-migration-zr34`). Take one observable behavior at a time. Express it through the v2 foundation, verify it independently and in combination, then move its consumers. A missing physical operation belongs in the appropriate domain. Verify the five live studies independently and together, then build the combined application from a clean external installation. Keep the next combination expressible through data.

## How to use earlier work

Derive the entire specification and foundation from the approved v2 direction, author needs and reviewed contracts. The previous CandyMotion backlog is superseded. During migration only, name a question about specific observable behavior before consulting the previous implementation. Derive all structures, APIs and dependencies from v2, including any changes to the foundation. A prerequisite is met when the capability works in v2.

The [Rapier binding policy](../motion/rapier-bindings.md) applies to both codebases. The [architecture checks](CORE.DESIGN.md#9-how-i-would-verify-that-this-architecture-is-actually-good) describe the behavior to demonstrate.
