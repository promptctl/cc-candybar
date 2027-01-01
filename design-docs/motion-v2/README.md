# CandyMotion v2

**Approved direction for CandyMotion.** Build a data-driven simulation framework for live applications in TypeScript. The [core design](CORE.DESIGN.md) governs new work. Apply `laws:code` throughout.

An author should be able to combine a moving support, a glowing fragment and a liquid without implementing a special interaction for that scene. Prefer Houdini's approach wherever it meets the needs of live UI. Describe objects, geometry, properties, relationships, fields and operations as typed data. Solvers advance a persistent world. Authors compose behavior through public capabilities. Changing the drawing, cancelling a transition or adding a view must leave physical lifetime and the world's decision to sleep independent of those features.

Start with [geometry and correspondence](CORE.DESIGN.md#38-geometry-and-correspondence). Authors can cut fitted artwork, retain attributes and inspect coverage before creating a world. The same data can drive anchors, collision proxies, drawing and picking. [Views and input](CORE.DESIGN.md#39-views-input-and-resource-lifetime) connect what was displayed to what is actionable now.

[Sparks and apparent heat](CORE.DESIGN.md#heat-as-a-visual-effect) are appearance controls. Visual realism and low cost guide the effect. A physical particle is only needed when its motion must affect the simulation.

## Application design under review

[Impact Lab](IMPACT-LAB.md) is a parallel capability tranche for drop-in fracture, emitters and particle interactions. Its [Lit epic](IMPACT-LAB.md#one-serial-track-beside-the-mvp) orders one ticket at a time and ends with a single public testbed.

[The MVP roadmap](MVP.md) takes the installed studies through lighting, fracture and the full packaged Candybar experience. It defines the public proof and the [visible performance test](MVP.md#visible-performance) for the 60 fps floor.

Review [Glasswing](SIGN.md), the proposed third tranche, and its [twelve comparisons](application/comparison/SIGN.md).

[A plate on a moving arm](INTERACTIONS.md) is the approved second tranche. The [twelve comparisons](application/comparison/README.md) explain the experiments behind it. Choose future work from the [capabilities in prerequisite order](application/discovery/ORDER.md). The [capability review](application/discovery/README.md) and [detailed choices](application/discovery/REGISTER.md) cover the wider search through Blender, Unreal Engine and Houdini. The [application study](application/README.md) and [worked example](application/LIVE-WORLD.md) follow a menu change through release, flight, interaction, reception and rest.

## Approved initial specification

Brandon approved revision `6c4dd219dff4ff37` on the specification epic `candybar-motion-contracts-21t5`. The [original revision](https://github.com/promptctl/cc-candybar/tree/e031de88c607ded248cfdf7dd7b777af2e1f4d46/design-docs/motion-v2) included the working process. Its five design files have revision `77ceebe644581655`. The process in EVOLUTION.md evolves separately. The examples describe behavior to prove during implementation.

| Document | Contract |
| --- | --- |
| [World model](MODEL.md) | How conversions preserve correspondence, claims survive retargeting, inputs resolve and computations run together |
| [Participation](PARTICIPATION.md) | Exactly what each of thirteen roles can require and must supply |
| [Type-checked authoring examples](authoring.ts) | Which uses an author can express and which errors the type system can exclude |
| [Conformance](CONFORMANCE.md) | All section 9 cases, [five live studies](CONFORMANCE.md#live-applications) and an independent combined application |
| [Evolution](EVOLUTION.md) | How to challenge and simplify the model, record the review decision and refactor the whole codebase twice per behavior |

The illustrated trials now use a letterpress, a split star and a paddle wheel. Run `node scripts/check-motion.mjs` on this checkout for the current examples. To check the initial handoff against the recorded approval, run `node scripts/check-motion.mjs approved` on the original design files. Run `node --test scripts/motion-workflow.test.mjs` to exercise the workflow checks with the installed Lit. Subsequent revisions follow the [evolution process](EVOLUTION.md).

### Verify the original handoff

From the repository root with dependencies installed, check the archived design using the current checker, then check the working copy separately. The approval applies to the archived files. This requires the original commit in local Git history.

```sh
(
  set -e
  prior=$(mktemp -d)
  git archive e031de88c607ded248cfdf7dd7b777af2e1f4d46 design-docs/motion-v2 | tar -x -C "$prior"
  ln -s "$PWD/node_modules" "$prior/node_modules"
  mkdir "$prior/scripts"
  cp scripts/check-motion.mjs scripts/motion-evidence.mjs scripts/motion-tranche.mjs "$prior/scripts"
  node "$prior/scripts/check-motion.mjs" approved
) && node scripts/check-motion.mjs
```

## Two independent codebases in this repository

| Codebase | Source root | Package identity |
| --- | --- | --- |
| Existing implementation | `packages/motion` | `@promptctl/motion` |
| CandyMotion v2 target | `packages/motion-v2` | `@promptctl/candymotion` |

**No imports in either direction.** Keep each package independent through its source, types, tests, examples, build and published output. A type-only import, a re-export, a path alias, a dynamic import or a helper that loads the other implementation still crosses the boundary. Neither package may depend on the other transitively. Both may depend directly on independent libraries such as Rapier.

Authors use `@promptctl/candymotion` directly. The existing package keeps its name and its own tests.

Run `npm run check:motion` from the repository root to check the specification, workflows and package boundary and exercise the [public example](../../packages/motion-v2/README.md) in a clean installation. The repository typecheck also checks both dependency directions.

## Public demos (Demo Standard)

Every new public CandyMotion deliverable on GitHub Pages is a **standalone, interactive DEMO** — **NOT** the deprecated "study" format (replay comparison viewers, tranche dashboards, diagnostic/counter sidebars, or test harnesses dressed up as web pages) and **NOT** a contrived fictional contraption or narrative mini-app (such as the Signal Foundry departure board with hanging route tags, dispatch control sidebar, and receiving tray invented just to pack a tranche checklist into one page). There is no need to build a separate demo hub; make real DEMOS.

Model every public demo after two reference benchmarks:

- **Rendering, lighting & capability craft**: [`threejsdemos.com/demos/rendering/ies`](https://threejsdemos.com/demos/rendering/ies) and [`threejsdemos.com/#basics`](https://threejsdemos.com/#basics) — dark-stage polish, focused interactive scene, direct canvas manipulation, compact floating parameter controls, and below-the-fold **How it works** prose + copyable public-API JavaScript code.
- **Iconic physics & mechanics clarity**: [`dimforge/rapier/tree/master/examples2d`](https://github.com/dimforge/rapier/tree/master/examples2d) — classic, immediately recognizable physical setups (pyramids, arches, bridges, multi-pendulums, rope/pin joints, tumblers/drums, restitution/damping, cutting/fracture, sensors) understood in one second without a story, upgraded with cohesive visual polish rather than bare debug wireframes.

Key criteria:

- **High visual craft — keep useful styles**: Preserve and refine cohesive editorial typography, thoughtful colour palettes, clean spacing, and crisp interactive surfaces. Never discard useful styles or ship bare wireframe boxes.
- **Clean standalone page anatomy**: Title + 1-line summary + key topics at the top, a dominant responsive stage canvas with compact tweakable controls, and below the fold: concise **How it works** prose + copyable public-API JavaScript code.
- **Strictly public library**: Built exclusively with the installed public `@promptctl/candymotion` (and optional `@promptctl/candymotion/rapier`) exports — zero private imports and zero `@promptctl/motion`.
- **Visitor-first framing (no public "tranches")**: Named and organized strictly by what the visitor can play with — never expose internal "tranche" labels (`Tranche 1..N`), internal codenames (Signal Foundry, Lantern Relay, Glasswing), ticket IDs, or invented station lore as public demo categories, titles, or UX concepts (a tranche is just an internal engineering batch and is not needed publicly). Fault injection, replay comparisons, work counters, and conformance harnesses stay strictly in separate engineering test suites.

See [Public delivery](EVOLUTION.md#public-delivery) for the full Demo Standard, Demo vs. Anti-Patterns checklist, and production verification rules. Earlier tranche pages under `studies/` (including the Signal Foundry departure board) reflect deprecated formats and should not be repeated for new public deliverables.

## Order of work

Apply `motion-v2` and exactly one workflow label to each ticket. Use `motion-spec` for specification work and `motion-build` for implementation. Run the [lit-workflow skill](../../.agents/skills/lit-workflow/SKILL.md) at each phase.

1. **Specify the foundation** (`candybar-motion-contracts-21t5`). Define the fundamental representations and participation contracts from the approved design and the behaviors the library has to support. Trace geometry, derived facts, retained state, relationships, views and external actions through the same contracts. Review what each participant supplies and what the world provides with Brandon before implementation.
2. **Build the foundation in isolation** (`candybar-motion-foundation-lejn`, complete through [#1357](https://github.com/promptctl/cc-candybar/pull/1357)). Independently authored participants can compose in a running world, rest, wake and continue from saved state without a renderer or transition. Keep the checks for forbidden imports and independent builds and tests.
3. **Build fundamental capabilities** (`candybar-motion-capabilities-0tz4`, complete through [#1366](https://github.com/promptctl/cc-candybar/pull/1366)). Start with our Rapier fork on `.xbz`. Watch a box fall, collide, settle and wake. Then measure and cut a planar part, locate a material point, apply an offset load, observe a solved impact and wake the part with a second strike. Show the moving part through the same small view and verify the same physical history headlessly. Removing a view leaves physics alone. Removing the floor can wake a sleeping body. The geometry also works without a solver. Brandon approved the [first tranche](CAPABILITIES.md) at Lit revision `59d4bfc6541b42826b32b35a0e8e6c15f944fffc5dff30e4d82b18899d710417`. [Run the supported box](../../packages/motion-v2/README.md#watch-a-supported-box).
4. **Connect, separate and interact** (`candybar-motion-interactions-j9av`, complete through [#1389](https://github.com/promptctl/cc-candybar/pull/1389)). [The approved interaction tranche](INTERACTIONS.md) delivered live connections, material separation, particle populations and fields. [Run the installed study](../../packages/motion-v2/README.md#run-the-installed-interaction-study) to watch or verify the same accepted history. The approved Lit revision was `79ade4235d8ae8ad`. The [tranche planning skill](../../.agents/skills/motion-tranche/SKILL.md) follows the decisions from selection through review.
5. **Build a kinetic sign** (`candybar-motion-glasswing-u3mg`, complete through [#1419](https://github.com/promptctl/cc-candybar/pull/1419)). [Glasswing](SIGN.md) delivered region queries, destinations, magnetism and received light. [Move the sign](https://promptctl.github.io/cc-candybar/main/studies/glasswing/index.html).
6. **Receive moving material and follow measured paths** (`candybar-lantern-relay-kbdj`, complete through [#1415](https://github.com/promptctl/cc-candybar/pull/1415)). [Lantern Relay](LANTERN-RELAY.md) delivered encounters inside an accepted interval, paths, registration marks and changes in material ownership. [Run the press](https://promptctl.github.io/cc-candybar/main/studies/lantern/press.html).
7. **Fit, display and operate live content** (`candybar-signal-foundry-qrnd`). [Signal Foundry](MVP-SURFACES.md) is tranche 5. Build a departure board where a visitor chooses a swinging route label and dispatches its carrier.
8. **Light moving printed material** (`candybar-night-shift-6qg2`). [Night Shift](MVP-LIGHTING.md) devotes tranche 6 to lighting.
9. **Break and rebuild assemblies** (`candybar-break-room-4tjb`). [Break Room](MVP-FRACTURE.md) is tranche 7. It retains departure and support recoil, last arrival and group readiness on the existing assembly tickets.
10. **Operate the complete bar** (`candybar-whole-bar-g58j`). [Tranche 8](MVP-CANDYBAR.md) requires the installed product and standalone fracture to pass the visible performance gate.

Read [A cut part in motion](CAPABILITIES.md) for the first tranche’s contracts and physical predictions. See proposed delivery order with `lit children candybar-motion-interactions-j9av` and each ticket's plan with `lit show <id> --field plan`. The early mechanical test forces refusal after a native step. Matching pose and velocity alone can hide damaged solver history. Require the same subsequent sleep and wake decisions before expanding the integration.

## How to use earlier work

Start with an author's physical or geometric problem, the approved contracts and the [v2 foundation](../../packages/motion-v2/README.md). Use our Rapier fork for rigid mechanics. Write new functionality from scratch. Exclude the previous CandyMotion architecture, APIs and physical models from consideration. Do not copy earlier application or effect code. Judge a capability by the outcome its authors can predict and verify.

This order replaces the migration milestone in the original design. The old epic and its tickets are archived. The live studies in [conformance](CONFORMANCE.md) remain independent tests of how capabilities compose.

The [Rapier binding policy](../motion/rapier-bindings.md) applies to both codebases. The [architecture checks](CORE.DESIGN.md#9-how-i-would-verify-that-this-architecture-is-actually-good) describe the behavior to demonstrate.
