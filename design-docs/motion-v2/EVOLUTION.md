# Evolving the CandyMotion specification

Implement one observable behavior. Then reconsider the entire design and refactor the whole application **twice** before starting the next behavior. Give each part a single purpose so it can change without requiring knowledge of unrelated decisions. Eliminate the code that existed to coordinate those decisions.

The [core design](CORE.DESIGN.md) gives the direction. The [model](MODEL.md) and [participation contracts](PARTICIPATION.md) state the promises an author can rely on. Examples and tests establish where those promises hold. A successful demo can expose a gap in the specification. It cannot authorize a permanent exception.

## Before the foundation

1. **Design.** Derive a contract from the approved direction and an author’s need. Name two different uses, a change that distinguishes them and an invariant. Identify what each party knows and what would become impossible if the concept disappeared. Look first for a proven design that solves the same problem. Explain any adaptation needed for live motion. For a change of representation name its element domain, the required correspondence and what a lost match means to each consumer.
2. **Exercise.** Trace the [conformance cases](CONFORMANCE.md) on paper from descriptions to accepted observations, rejection and remaining work. Include the live studies and independent combined application. Distinguish a current value, a historical capture and each occurrence. Compare the physical demands with and without presentation. Type-check the public examples and controls. Find two plausible interpretations that would produce different outcomes and identify the missing rule.
3. **Simplify.** Remove unnecessary distinctions and obligations across the whole specification. State the smallest rule that disambiguates the outcomes. Repeat the traces and type checks. Reconcile the specification, foundation and migration backlogs with those results. Set the order so the underlying capabilities are demonstrated before their consumers. Present the complete revision for Brandon’s decision. A change requested during review begins another design cycle.

Use the previous implementation only during migration for a named behavioral question. Keep the specification examples independent. The two implementation passes below begin with the first implemented behavior.

## Lit evidence

Run the repository’s `lit-workflow` skill for the current phase. Lit dependencies keep consumers off the ready list until their required capabilities ship. Lit workflows print instructions. The commands below fail on missing or out-of-order evidence. A failed check stops the workflow. Raw Lit commands can bypass guidance. Reviewers still need to inspect the evidence and confirm Brandon’s decision.

**Specification.** Run `node scripts/check-motion.mjs` to check role and scenario coverage and compile the public examples without emitting code. It prints a revision covering the core design, model, participation, authoring examples and conformance. Record the following first lines in separate comments on `candybar-motion-contracts-21t5` using `lit comment add` with `--body-file -`. Substitute the actual revision and evidence. The comment body can carry further detail.

| First line | Check required before proceeding |
| --- | --- |
| `Motion design \| revision \| proposed rule and controls` | `node scripts/check-motion.mjs exercise` |
| `Motion exercise \| same revision \| distinguishing results` | `node scripts/check-motion.mjs simplify` |
| `Motion simplify \| resulting revision \| what disappeared and repeated results` | `node scripts/check-motion.mjs candidate` |
| `Motion approved \| resulting revision \| Brandon’s explicit decision and source` | `node scripts/check-motion.mjs approved` |

Record the last line only after Brandon approves the complete candidate. Recheck the delivered revision before closing the specification and when starting the foundation. Later implementation evidence can refine individual clauses under the decision table below. The initial approval remains a historical record.

**Tranche review.** For the [second tranche](INTERACTIONS.md), keep the first child on `needs-design` and verify that every sibling is open and blocked. From the repository root run `node scripts/check-tranche.mjs index <epic> <contract.md>`. Append the output to the proposal in the epic plan. The plan digest now covers the contract path and contents, the epic and child titles, descriptions and prompts, and the complete child plans in delivery order. A change to any of those promises requires a revised proposal.

Use the same comment sequence on the tranche epic with its own plan digest. Replace `index` with `exercise`, `simplify` and `candidate` in turn. Exercise the proposed revision before simplifying. Refresh the index if simplification changes the proposal. Keep the hold until Brandon approves the resulting digest. Each implementation check below verifies that parent decision against the current promises as well as the independent review of the child.

After approval, append implementation details to the child plan under a final `## Implementation notes` heading separated by a blank line. Keep every `Behavior:` declaration in the approved portion. The independent reviewer judges the complete updated plan. If predecessor results require changing the promised outcome or work sequence, return to tranche review.

**Implementation.** Assign the ticket to the implementing session. Write each planned behavior on its own `Behavior: name` line, in order, with distinct names. Challenge it with the relevant [foundation review cases](FOUNDATION-REVIEW.md). An independent reviewer records the plan decision under their own session using `lit workflows show motion-investigate`. Check it before implementation. Use inspectable revisions or diffs for each behavior. Keep the fields free of the pipe separator.

| Check | Evidence or next action |
| --- | --- |
| `node scripts/check-motion.mjs plan <id>` before coding | First obtain `Architecture plan \| plan digest \| approved \| case and judgment` from the reviewer. |
| `node scripts/check-motion.mjs build <id>` before implementing one behavior | After success record `Motion build \| name \| result \| checks`. |
| `node scripts/check-motion.mjs pass <id>` before each pass | After success record `Motion pass \| name \| starting revision \| result \| checks`. |
| `node scripts/check-motion.mjs review <id>` | Assign the independent reviewer to judge each behavior and both full passes. |
| `node scripts/check-motion.mjs merge <id>` | Require the reviewer’s own architectural verdict on the proposed commit. |

Record evidence with `lit comment add <id> --by "$CODEX_THREAD_ID" --body-file -` from the session doing the work. The reviewer records `approved` or `changes` directly. A changed plan needs its own decision. Follow `lit workflows show motion-review` for the proposed commit. When replacing a discarded implementation on a reopened ticket with existing records, `Motion restart | reason` starts a fresh sequence including plan review.

Each pass starts from the preceding result. The checker verifies the sequence and links between revisions. Engineering judgment determines when a pass is complete. Record that judgment in the comment body as described [below](#the-full-pass). A failed or unfinished pass leaves the next step blocked.

## Public delivery

**Tranches publish standalone, interactive CandyMotion DEMOS built with the installed public library on [GitHub Pages](https://promptctl.github.io/cc-candybar/) — NOT "studies" or contrived narrative contraptions.** There does not need to be a separate "demo hub" — ship real, focused DEMOS modeled after two reference benchmarks:

- **Rendering, lighting & interactive capability showcase**: [`threejsdemos.com/demos/rendering/ies`](https://threejsdemos.com/demos/rendering/ies) and [`threejsdemos.com/#basics`](https://threejsdemos.com/#basics) — dark-stage craft, focused interactive scene, direct canvas manipulation, compact floating controls, and concise "How it works" + copyable public-API code below the fold.
- **Classic, iconic physics & mechanics demos**: [`dimforge/rapier/tree/master/examples2d`](https://github.com/dimforge/rapier/tree/master/examples2d) — immediately recognizable physical phenomena (pyramids, arches, bridges, multi-pendulums, rope/pin joints, tumblers/drums, restitution/damping, cutting/fracture, sensors) that a visitor understands in one second without a backstory, elevated with great visual polish and useful styling rather than bare debug wireframes.

### Demo Standard: Demo vs. Anti-Patterns (Studies & Contrived Contraptions)

| Dimension | **Demo (the goal — build these)** | **Anti-patterns (deprecated — do NOT build these)** |
| --- | --- | --- |
| **Purpose** | A standalone, focused, visually compelling interactive scene showcasing one immediately recognizable CandyMotion capability or physical/rendering phenomenon (e.g., photometric lamps & apertures, plate fracture & ballistic bursts, magnetic coils & vector fields, arches/pendulums/bridges/tumblers). | Replay comparison viewers ("step through a recorded comparison"), tranche dashboards, diagnostic/counter sidebars, test harnesses dressed up as web pages, or **contrived fictional contraptions / narrative mini-apps** (such as the Signal Foundry departure board with hanging route tags, dispatch control sidebar, close-up view, and receiving tray) invented just to pack a tranche checklist into one page. |
| **Visual craft & styling** | Designed, inviting presentation that preserves and builds on useful site/demo styles — rich lighting, depth, crisp motion, clean editorial typography, intentional colour palettes, balanced spacing, and tactile surfaces. Never strip away useful styles or ship bare debug wireframes. | Bare technical chrome, debug wireframes, wall-of-metrics sidebars, or ad-hoc engineering readouts replacing the scene. |
| **Interaction** | Direct manipulation on the stage canvas (drag lamps, aim beams, strike or slice plates, drag coils/probes, drop/nudge bodies) paired with compact floating/collapsible parameter controls that visibly change the live scene. | Prescribed test sequences, solver step buttons, fault-injection toggles, narrative dispatch forms, or "click Retry to clear an injected fault" flows. |
| **Page anatomy** | (1) Clean header: title, 1-line summary, and key topics (plus a lightweight back link to the site listing); (2) dominant responsive interactive stage canvas with compact tweakable controls (zero horizontal overflow on desktop and phone); (3) below the fold: concise **How it works** explanation + copyable public-API JavaScript code showing the actual `@promptctl/candymotion` calls. | Multi-pane comparison dashboards, station/dispatch sidebars, trace logs, or transcripts competing with or replacing the stage. |
| **Naming & framing** | Named and framed strictly by what the visitor can play with and understand in one second without a story (e.g., photometric lamps & apertures, plate fracture & ballistic bursts, magnetic coils & vector fields, multi-pendulum & chain joints, pyramids & arches, rotating tumbler). | Named or grouped by internal **"tranche" labels (`Tranche 1..N`)**, internal codenames (Signal Foundry, Lantern Relay, Glasswing, etc.), ticket IDs, milestone labels, fictional station lore, or "study" terminology. A tranche is only an internal engineering batch — it is not needed in public demo categories, titles, or UX. |
| **Library boundary** | Built strictly with the installed public `@promptctl/candymotion` (and optional `@promptctl/candymotion/rapier`) exports — zero private imports, zero `@promptctl/motion`, and zero faked math bypassing the library. | — |

Historical tranche studies and narrative mockups (including the Signal Foundry departure board) remain archived on Pages for regression and reference only and are explicitly NOT templates for future work. Every new public deliverable must follow the Demo Standard above.

Keep integration tests and engineering verification strictly separate from visitor-facing demos. Run fault injection, refusal and retry drills, alternate provider swaps, replay comparisons, work counters, traces, transcripts, and performance measurements against the application inside separate engineering test suites and reports. A visitor should never need to step the solver, clear an injected fault, or follow a prescribed test sequence to use a demo. Handle real errors in the language of the activity. Individual capability tickets close after installed examples and tests verify the merged package.

### Delivery and production verification

1. Name the owning ticket, the visitor-facing demo title (never an internal tranche number or fictional station lore), and the demo’s [catalogue entry](https://promptctl.github.io/cc-candybar/main/studies.html). Describe the visitor’s goal, the direct canvas interaction, two choices with visibly different results, the standalone page anatomy (header, dominant stage with compact controls, below-the-fold "How it works" + copyable public-API code), and which public `@promptctl/candymotion` operations make them work. Keep relative assets working under preview and production prefixes.
2. For a ticket that ships or changes a demo, require catalogue coverage in the Pages build. Open the proposed commit’s preview from the guide at desktop and phone widths. Visually inspect the rendered demo to verify high visual craft (useful styles preserved, legible typography and controls, rich lighting/depth, zero horizontal overflow). Try the direct canvas activity without a test script, change parameters to observe a second outcome, and verify the below-the-fold explanation and copyable public-API snippet. A missing entry, stale asset, unusable control, deprecated study/diagnostics format, contrived narrative contraption (like a tranche-checklist departure board), or walkthrough that only plays predetermined results blocks delivery.
3. After merging that ticket, run `node scripts/check-motion-pages.mjs <merged-sha> <public-route>...` with the demo’s catalogue entry relative to `main/`. Quote any query string or fragment. The checker verifies the entry and the registered catalogue against the deployed revision, which must contain the merge. Fetch current main first if another change has shipped since.
4. Repeat the browser check through the production guide at desktop and phone widths. Record the stable URL, deployed revision, and both observed results on the owning ticket and the epic. Keep the tranche open until its public demos pass in production.


## Before implementing

Choose a real use within the [current stage](README.md#order-of-work). For the foundation, a headless author is a real user. Name the smallest observable change, a second use that challenges the same claim, and one thing that must stay unchanged. Trace each through the contract. If the contract already explains them, use it as written. If a decision is missing, propose only the clause needed to distinguish those outcomes.

For example, a scheduled source must fire when due in a sleeping world. A condition waiting for a change must let the same world sleep indefinitely. Together they expose the flaw in treating all unfinished work as a request for another simulation step.

`// [LAW:verifiable-goals] A proposed clause earns its place by predicting a result that could be wrong.`

## The cycle

Implement the smallest working behavior, its second use and control. Keep this working version as the starting point. Perform the full pass below, then start again on the resulting codebase. The second pass gets the same scope, authority and stopping condition as the first. Both belong to implementation and precede PR review.

## The full pass

Run [`/consistency-pass`](../../.agents/skills/consistency-pass/SKILL.md) once on the entire CandyMotion codebase and all consumers. Apply `laws:code`. Follow the [independence and migration rules](README.md#how-to-use-earlier-work). Exercise the previous package separately. Keep its architecture out of foundation decisions.

Trace the [participation contracts](PARTICIPATION.md) through the implemented behaviors and challenge them with the [conformance cases](CONFORMANCE.md). Resolve discrepancies with the decision table below. Recheck both independent builds and tests, including applicable performance, integration, appearance and interaction guarantees.

Put the skill’s findings and verification results in the [Motion pass comment](#lit-evidence). Explain what you examined across the codebase and why the pass is complete. Link revised promises to the cases that forced them.

## When the specification and reality disagree

| Evidence | Decision |
| --- | --- |
| An implementation works only for the original example. The contract predicts both uses correctly. | Keep the contract. Replace the special case throughout the application. |
| A valid use cannot be expressed, or two conforming implementations produce incompatible observable results. | Record the smallest distinguishing example. Rewrite the shared clause so it predicts both uses, then reconcile every implementation, consumer and test with it. |
| An obligation can be removed without losing a required behavior or guarantee. | Remove it from the specification and from all participants that paid for it. |
| A claimed performance constraint conflicts with the model. | Reproduce it at the intended scale. Try changing storage, batching or execution while keeping the contract. A measured cost establishes a problem. Changing the promised behavior requires a separate design decision. |
| A proposed fix contradicts the approved direction or crosses the package boundary. | Stop that approach. Bring the counterexample and the proposed design change to Brandon before changing the governing decision. |

Keep the current promise in one place. Put the evidence for a revision on the work item and keep the distinguishing case as a test. When the implementation changes and the promise holds, leave the specification alone.

For example, suppose a draft requires every velocity field to accept momentum. Prescribed wind is a counterexample. It can drive drag without any evolving air state. Narrow the field contract to sampling and require a receiving endpoint for two-way drag. Verify that prescribed wind works without storage, simulated air receives the reaction exactly once, and a two-way exchange with a read-only field cannot be formed. Every caller can now ask for the capability it uses.

## Worked example

Suppose the new behavior is a timed source that wakes an otherwise sleeping world. The source fires at the requested simulation instant. An unchanged condition can still wait indefinitely without polling. Both passes examine the whole codebase. Here are two findings they might uncover.

| Pass | Finding and change throughout the application | Evidence of less knowledge |
| --- | --- | --- |
| First | Several computations mirror pending work into running flags. Derive activity from the actual work. Remove flag updates and corresponding checks from physical integrations, authored behavior, host scheduling and inspection. | Add another source of work. The scheduler, host and inspector already understand its declared need. No consumer learns the source's name. |
| Second | With activity expressed uniformly, the remaining independent conversions of simulation deadlines to wall time become visible. Let the world clock produce the wake delay. Remove duplicated rate and pause arithmetic from host adapters, previews and diagnostic views. | Change playback rate while a wake is pending. The source still fires at the same simulation instant. Hosts and displays no longer know the clock's conversion rule. |
