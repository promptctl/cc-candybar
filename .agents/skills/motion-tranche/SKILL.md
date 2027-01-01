---
name: motion-tranche
description: Select, research and plan a tranche of fundamental CandyMotion v2 capabilities for review in this repository. Use for topic prioritization, comparative product research and coordinated Lit backlog design before ticket implementation.
---

# Plan a CandyMotion tranche

Find the last decision Brandon actually made. Start there. If he has chosen the outcomes and reviewed the comparisons, move straight to backlog design. If he asks for research before planning, deliver the findings and stop there. Keep the next decision explicit. **A reviewed selection permits research. A request for a backlog permits planning. Implementation requires a separate decision on the actual candidate.**

Run `lit quickstart`. Read the [v2 direction](../../../design-docs/motion-v2/README.md), [core design](../../../design-docs/motion-v2/CORE.DESIGN.md) and the repository’s [Lit workflow](../lit-workflow/SKILL.md) for the requested operation. For selection and research, inspect the tracker read-only. Leave workflow execution and ticket phases alone. Check live Lit epics and the delivered [public package](../../../packages/motion-v2/README.md). Keep the rejected architecture, APIs and physical models out of the design. Build from first principles without copying applications or effects. Use our Rapier fork through JavaScript first for rigid mechanics. Follow the [binding guide](../../../design-docs/motion/rapier-bindings.md) for verified upstream operations.

## Select the next fundamentals

Honour Brandon’s explicit choices. For a new selection, **pick from [the ordered capability list](../../../design-docs/motion-v2/application/discovery/ORDER.md)**. Use its IDs, topics and prerequisites. Check what the delivered public package proves first. Treat a proposed ticket as pending until it ships.

1. Choose **three or four topics** by the independent uses they unlock and the risk they test. Within each take **three or four missing results** in the list’s prerequisite order. Follow dependencies across topics. Each must have a shipped example or an earlier place in the selection. When one will not fit, choose another eligible result or topic. Give the reason for passing over an earlier eligible row.
2. Use the [register](../../../design-docs/motion-v2/application/discovery/REGISTER.md) and linked survey leads to check the scope of each result. For a genuinely missing entry, propose its smallest proof and prerequisites in the list before selecting it. Give each pick its ID, author, changed input, predicted observation and an unchanged control.
3. Describe something a visitor can do with a working example of the library. What would they try next if they had never heard of the engine? Use [application cases](../../../design-docs/motion-v2/application/CASES.md) and verified consumer evidence to challenge the selection. A catch needs the encounter time and a connection, each useful independently. Keep presentation policy with the consumer. Verify the consumer’s actual package baseline. A frame rate alone establishes no solver budget.

Present the new shortlist for selection unless already decided or delegated. See the [earlier shortlist](../../../design-docs/motion-v2/application/discovery/PRIORITIES.md) for an example.

## Research each selected problem

Search afresh for **every capability in Blender, Unreal Engine and Houdini**. Work from each product’s primary manuals, API, source or installed definitions. Follow the operation through actual inputs, units and frames, owner of state, order of evaluation, output, failure, lifetime and cost. Report native behavior, author composition, analogy and unsupported or unverified evidence distinctly. Follow the user’s machine and software constraints. Use small reproducible probes where possible. Separate a static node inspection from a solver run. Record version, settings, inputs, observations and limits beside the sources.

For each row find a plausible wrong answer that would pass the easy trial. Fixed and hinged bodies can have the same centre velocities. Their spins distinguish them. Turn that finding into a numerical or observable control. Summarize what transfers to a live, persistent application and what the author must decide. Provide a browsable matrix and detailed notes with direct citations like [the comparisons](../../../design-docs/motion-v2/application/comparison/README.md). Check every selected row against all three products. Hand findings back before designing the backlog unless the user already authorized continuing.

## Design, exercise and simplify

Follow [EVOLUTION](../../../design-docs/motion-v2/EVOLUTION.md) and [foundation review cases](../../../design-docs/motion-v2/FOUNDATION-REVIEW.md). Compare [the first tranche](../../../design-docs/motion-v2/CAPABILITIES.md) with [the second proposal](../../../design-docs/motion-v2/INTERACTIONS.md). Recover the reviewed decision and the later shipped result separately. A fix during implementation may have disproved an earlier assumption.

**Design.** Put a reviewable contract in `design-docs/motion-v2` and link it from the index. State what the user can run and see. For each outcome, name two independent uses, the smallest inputs each needs and can omit, who owns changes, how identities survive representation changes and what stays invariant. Trace a concrete prediction through MODEL, PARTICIPATION and CONFORMANCE. Reuse a proven rule as written when it predicts both outcomes. For a gap propose the smallest distinguishing clause. Include typed author examples and intentional failures. A declared future operation in a type check is a proposal.

**Make the backlog real** when asked to design the backlog. Read `lit quickstart new`, `lit quickstart update`, `lit workflows show motion-investigate` and `lit workflows show motion-review`. For a paper-only request keep the plan in the review document. For a live tranche:

- Inspect existing parentage, plans, blockers, statuses and lanes before creating work. Preserve IDs for the same promises. Split overlap by naming the additional outcome a later ticket still needs. Connect real cross-epic prerequisites. Keep unrelated priorities intact.
- Order independently reviewable outcomes before their consumers. Challenge the riskiest real dependency early. End with an independent installed consumer using public exports, an altered provider and the combined trace. Demonstrate visible motion with a removable view and matching headless evidence where applicable.
- Use `motion-v2` and exactly one workflow label per ticket. Use `motion-build` for an implementation tranche. Keep implementation children in the `candymotion` lane. Rank orders siblings. Use `needs-design` on the lead **before** making the lane available, also before changing the lead. Verify every child is open and blocked. Prefer an ordered YAML batch with `lit import`. Check the live result before retrying. A supplied labels or blockers list replaces that set.
- Give each ticket a durable outcome and a Lit plan. Include context, applicable review cases, distinct ordered `Behavior: name` lines and verification. Each behavior identifies the changed cause, second use, distinguishing control and predicted evidence. Avoid pipes in names. Separate distinct observable promises. Keep global obligations with their owner. A ticket count or fixture size from a previous tranche is not a quota.

**Exercise.** Check the actual draft with an independent reader. Trace success, early and late refusal, accepted prefix, cleanup, retry with an intervening edit, rest, wake and continuation or an attributable limitation. Compare identical physical inputs with zero, multiple and irregular views and changing playback. Check the relevant wider scenarios and live studies. Verify strict author examples with and without negative directives. Measure real operations where possible, state predicted costs elsewhere. Vary affected work, unrelated size and density separately. Include a known failing control.

**Simplify.** Remove assumptions and duplicated policy exposed by those trials. Reconcile the contracts, consumers and Lit plans, repeat the affected checks and pin the resulting candidate. Send the document, live IDs in order, exact revision, evidence and remaining limits to Brandon for review. Stop before starting work on any child.

## Record a reviewable revision

Use the repository’s [tranche checker](../../../scripts/check-tranche.mjs) from the repo root with the same epic and contract throughout. The [approval sequence](../../../design-docs/motion-v2/EVOLUTION.md#lit-evidence) covers the contract, ordered plans and ticket promises.

1. After planning the children, run `node scripts/check-tranche.mjs index <epic> <contract.md>`. Append its output as the last section of the epic plan after the proposal summary and path. Record the plan via `lit update <epic> --plan-file <file>`. Read the full plan digest from `lit show <epic>`.
2. Follow the first-tranche epic comments on `candybar-motion-capabilities-0tz4`. Use your own session and `lit comment add <epic> --by "$CODEX_THREAD_ID" --body-file -`. Record `Motion design | draft digest | decision and controls` then use the checker’s `exercise` mode in place of `index`. Exercise **that** draft. Record `Motion exercise | same digest | measured and predicted results` and check `simplify`.
3. After simplification regenerate the index and update the epic plan if it changed. Record `Motion simplify | resulting digest | removals and repeated checks` and check `candidate`. [Verify the original handoff](../../../design-docs/motion-v2/README.md#verify-the-original-handoff) against the archived design and check the current examples separately. Reconcile Lit sync and verify the actual record. Changes requested during review begin another design cycle. Record approval only from Brandon’s explicit decision on the final revision.

Keep the later implementation gates visible. Require an independent reviewer’s own current-plan verdict before coding, one build and **two fresh whole-application consistency passes per behavior**, independent candidate review covering both comparisons, CI, exact reviewed merge and delivered-package verification for each ticket. The tranche decision cannot substitute for these reviews.

## Public delivery

Plan **standalone, interactive DEMOS** for the tranche — **NOT** the deprecated "study" format (replay comparison viewers, tranche dashboards, diagnostic/counter sidebars, or test harnesses dressed up as web pages), **NOT** contrived fictional contraptions or narrative mini-apps (like the Signal Foundry departure board with hanging route tags, dispatch control sidebar, and receiving tray built just to check off a tranche list), and **NOT** a separate demo hub.

Model every demo after two reference benchmarks: [`threejsdemos.com/demos/rendering/ies`](https://threejsdemos.com/demos/rendering/ies) / [`threejsdemos.com/#basics`](https://threejsdemos.com/#basics) (focused rendering/lighting/capability showcase with dark-stage craft, direct manipulation, compact controls, and copyable public code) and [`dimforge/rapier/tree/master/examples2d`](https://github.com/dimforge/rapier/tree/master/examples2d) (classic, iconic, immediately recognizable physics and mechanics demos — pyramids, arches, bridges, multi-pendulums, rope/pin joints, tumblers/drums, restitution/damping, cutting/fracture, sensors — understood in one second without a backstory, upgraded with cohesive visual polish rather than bare debug wireframes).

- Name and frame each demo by what the visitor can play with (never by internal tranche numbers, ticket IDs, or fictional station lore). Start the owning ticket with the visitor’s goal, a direct canvas action, a visible result, a second choice/parameter that changes the outcome, and the public `@promptctl/candymotion` (and optional `@promptctl/candymotion/rapier`) APIs driving the live scene.
- Require full standalone demo anatomy and high visual craft: preserve and build on useful styles (cohesive typography, lighting, colour palettes, depth, spacing — never strip down to bare wireframes), a dominant responsive interactive stage canvas with compact collapsible parameter controls, and below the fold: concise **How it works** explanation + copyable public-API JavaScript code.
- Keep forced failures, recovery scripts, replay comparisons, provider comparisons, and work counters strictly in separate engineering tests and reports — never inside the visitor-facing demo UI.
- Apply [Public delivery](../../../design-docs/motion-v2/EVOLUTION.md#public-delivery) to every demo and record production verification on both the owning ticket and the epic before closing them.
