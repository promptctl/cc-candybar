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

**Specification.** Review how the roles cover the conformance scenarios. Run `node scripts/check-motion.mjs` to type-check the public examples. It prints a revision covering the core design, model, participation, authoring examples and conformance. Record the following first lines in separate comments on `candybar-motion-contracts-21t5` using `lit comment add` with `--body-file -`. Substitute the actual revision and evidence. The comment body can carry further detail.

| First line | Check required before proceeding |
| --- | --- |
| `Motion design \| revision \| proposed rule and controls` | `node scripts/check-motion.mjs exercise` |
| `Motion exercise \| same revision \| distinguishing results` | `node scripts/check-motion.mjs simplify` |
| `Motion simplify \| resulting revision \| what disappeared and repeated results` | `node scripts/check-motion.mjs candidate` |
| `Motion approved \| resulting revision \| Brandon’s explicit decision and source` | `node scripts/check-motion.mjs approved` |

Record the last line only after Brandon approves the complete candidate. Recheck the delivered revision before closing the specification and when starting the foundation. Later implementation evidence can refine individual clauses under the decision table below. The initial approval remains a historical record.

**Epic review.** For the [second tranche](INTERACTIONS.md), keep the first child on `needs-design` and verify that every sibling is open and blocked. From the repository root run `node scripts/check-tranche.mjs index <epic> <contract.md>`. Append the output to the proposal in the epic plan. The plan digest now covers the contract path and contents, the epic and child titles, descriptions and prompts, and the complete child plans in delivery order. A change to any of those promises requires a revised proposal.

Use the same comment sequence on the epic with its own plan digest. Replace `index` with `exercise`, `simplify` and `candidate` in turn. Exercise the proposed revision before simplifying. Refresh the index if simplification changes the proposal. Keep the hold until Brandon approves the resulting digest. Each implementation check below verifies that parent decision against the current promises as well as the independent review of the child.

After approval, append implementation details to the child plan under a final `## Implementation notes` heading separated by a blank line. Keep every `Behavior:` declaration in the approved portion. The independent reviewer judges the complete updated plan. If predecessor results require changing the promised outcome or work sequence, return to epic review.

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

**Give visitors an irresistible way to try a CandyMotion capability for themselves.** Pick a motion worth seeing and let people shape it. A single beautiful effect can be the whole demo. Someone who has never heard of CandyMotion should see what they can do, recognise the effect of their own choices and have a reason to keep experimenting. The installed public library must produce that response live.

Imagine dragging a fan through a fountain of sparks. Tilt it and watch the stream bend. Put a second fan in the way and try to suspend the sparks between them. The moving sparks show what overlapping winds can do. A switch labelled “opposing fields” and a readout of the net force would exercise the same code and fail as a demo.

**Design the interaction before the controls.** On the owning ticket, describe the opening view, the visitor’s first gesture or choice, how the scene responds and what that invites them to try next. Name the capability they can discover and the public operations behind it. Would the experience still be worth using if nobody needed to verify the library? If the answer is “they can run our cases and inspect the results”, redesign it before approving the plan. Older studies and their review records set no precedent for public delivery.

**Give the motion the space and time it needs.** Open on a finished, ready-to-use scene. Make the subject easy to act on and keep the effect legible at normal speed on desktop and phone. Let visitors vary the cause freely, act on the result and try again. Use controls and feedback that help them do that. Aiming guides can help someone land a strike. An “Accepted evidence” panel, public call log or solver trace belongs in engineering tools. In the original Impact Lab a counter could report four pieces after the selected fragment had left the view. Removing the counter still leaves nothing to catch.

**Keep two judgments separate.** Verify the public calls, failure and recovery, alternate providers, headless comparisons and performance in installed tests and reports. Link to source for curious developers. Individual capability tickets can close on verified installed examples and tests. A catalogue listing, a successful deployment, a recording or a change in telemetry cannot establish that a demo works for a visitor.

Apply these checks to every demo shipped or changed on [GitHub Pages](https://promptctl.github.io/cc-candybar/).

1. Register the [catalogue entry](https://promptctl.github.io/cc-candybar/main/studies.html) and check its assets under both preview and production prefixes. Before approval, the independent reviewer opens the proposed commit’s preview from the guide at desktop and phone widths. Start with the page alone, before reading the author’s walkthrough or inspecting test results.
2. **Play it.** Follow what the scene invites you to do. Try something of your own in response to what happened. In the review, describe what you did, what visibly moved or changed because of it, and how you used that result. Then verify the library drives it. Return `changes` if the invitation, effect or next action is missing, obscured, scripted or only apparent from readouts. A missing, stale or unusable entry also blocks approval.
3. After merge, run `node scripts/check-motion-pages.mjs <merged-sha> <public-route>...` with the demo’s catalogue entry relative to `main/`. Quote any query string or fragment. The checker verifies the entry and the registered catalogue against the deployed revision, which must contain the merge. Fetch current main first if another change has shipped since.
4. Repeat the hands-on check through the production guide at both widths. Record the stable URL, deployed revision and what happened in the scene on the owning ticket and epic. Keep both open until the public experience passes in production.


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
