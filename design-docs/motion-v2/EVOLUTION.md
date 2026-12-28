# Evolving the CandyMotion specification

**Draft for review.** Implement one observable behavior. Then make two complete passes over the codebase to bring the application and the specification back into agreement. **Each pass must leave less code and fewer dependencies between parts.** Finish both before adding another behavior.

The [core design](CORE.DESIGN.md) gives the direction. The [model](MODEL.md) and [participation contracts](PARTICIPATION.md) state the promises an author can rely on. Examples and tests establish where those promises hold. A successful demo can expose a gap in the specification. It cannot authorize a permanent exception.

## Before the foundation

1. **Design.** Derive a contract from the approved direction and an author’s need. Name two different uses, a change that distinguishes them and an invariant. Identify what each party knows and what would become impossible if the concept disappeared. Look first for a proven design that solves the same problem. Explain any adaptation needed for live motion. For a change of representation name its element domain, the required correspondence and what a lost match means to each consumer.
2. **Exercise.** Trace the [conformance cases](CONFORMANCE.md) on paper from descriptions to accepted observations, rejection and remaining work. Include the live studies and independent combined application. Distinguish a current value, a historical capture and each occurrence. Compare the physical demands with and without presentation. Type-check the public examples and controls. Find two plausible interpretations that would produce different outcomes and identify the missing rule.
3. **Simplify.** Remove unnecessary distinctions and obligations across the whole specification. State the smallest rule that disambiguates the outcomes. Repeat the traces and type checks. Reconcile the specification, foundation and migration backlogs with those results. Set the order so the underlying capabilities are demonstrated before their consumers. Present the complete revision for Brandon’s decision. A change requested during review begins another design cycle.

Use the previous implementation only during migration for a named behavioral question. Keep the specification examples independent. The two implementation passes below begin with the first implemented behavior.

## Lit evidence

Run the repository’s `lit-workflow` skill for the current phase. Lit dependencies keep later epics off the ready list. Lit workflows print instructions. The commands below fail on missing or out-of-order evidence. A failed check stops the workflow. Raw Lit commands can bypass guidance. Reviewers still need to inspect the evidence and confirm Brandon’s decision.

**Specification.** Run `node scripts/check-motion.mjs` to check role and scenario coverage and compile the public examples without emitting code. It prints a revision covering the core design, model, participation, authoring examples, conformance and this process. Record the following first lines in separate comments on `candybar-motion-contracts-21t5` using `lit comment add` with `--body-file -`. Substitute the actual revision and evidence. The comment body can carry further detail.

| First line | Check required before proceeding |
| --- | --- |
| `Motion design \| revision \| proposed rule and controls` | `node scripts/check-motion.mjs exercise` |
| `Motion exercise \| same revision \| distinguishing results` | `node scripts/check-motion.mjs simplify` |
| `Motion simplify \| resulting revision \| what disappeared and repeated results` | `node scripts/check-motion.mjs candidate` |
| `Motion approved \| resulting revision \| Brandon’s explicit decision and source` | `node scripts/check-motion.mjs approved` |

Record the last line only after Brandon approves the complete candidate. Recheck the delivered revision before closing the specification and when starting the foundation. Later implementation evidence can refine individual clauses under the decision table below. The initial approval remains a historical record.

**Implementation.** Put each observable behavior on a separate `Behavior: name` line in the ticket plan, using a distinct name. Before each action run the corresponding command. It checks the recorded order and prints the applicable behavior. Add the result as the first line of a new comment on that ticket. Keep names and fields free of the pipe separator. Use an inspectable revision or diff, a production line count and actual verification results.

| Before action | First line after success |
| --- | --- |
| `node scripts/check-motion.mjs build <id>` | `Motion build \| name \| diff \| count \| checks` |
| `node scripts/check-motion.mjs pass <id>` for each pass independently | `Motion pass \| name \| diff \| count \| checks \| knowledge removed` |
| `node scripts/check-motion.mjs review <id>` | Review only after all planned behaviors pass both reductions. |

Include the whole-codebase evidence described below in each pass comment. The checker compares the supplied counts to the preceding result and requires distinct evidence. The reviewer verifies the diffs, actual counts, dependency reductions, coverage and preservation of behavior. Correct an erroneous record before continuing. Never record a failed pass as a success.

## Before implementing

Choose a real use within the [current stage](README.md#order-of-work). For the foundation, a headless author is a real user. Name the smallest observable change, a second use that challenges the same claim, and one thing that must stay unchanged. Trace each through the contract. If the contract already explains them, use it as written. If a decision is missing, propose only the clause needed to distinguish those outcomes.

For example, a scheduled source must fire when due in a sleeping world. A condition waiting for a change must let the same world sleep indefinitely. Together they expose the flaw in treating all unfinished work as a request for another simulation step.

`// [LAW:verifiable-goals] A proposed clause earns its place by predicting a result that could be wrong.`

## The cycle

| Step | Starting point | Required result |
| --- | --- | --- |
| 1. Implement one behavior | Last consistent application and specification | A working example, its control and a reproducible test. Keep the simplest working version as the comparison for pass one. |
| 2. Refactor and reconcile the whole codebase | Working version from step 1 | Apply the full pass below. Demonstrate a net reduction in code and a reduction in what parts need to know about one another. |
| 3. Refactor and reconcile the whole codebase again | Result of step 2 | Repeat the same full pass from the beginning. Demonstrate both reductions again, relative to step 2. |

The unit is a behavior, even when one ticket contains several. The second pass starts fresh because the first can reveal that two previously different mechanisms now do the same job.

In Lit, put the prediction and control in the plan. Complete the cycle in implementation. At review, verify the evidence for each step against the version it received. The two passes are part of building the behavior and are independent of PR review rounds.

## The full pass

**Use this entire procedure twice.** In each pass examine the whole codebase, including work that predates the feature and areas outside its dependency chain. Expect changes throughout the application both times. Start from the application as it stands, including the specification, public types, computations, integrations, callers, examples, tests and build boundaries. Include consumers outside the package. The [two codebases](README.md#two-independent-codebases-in-this-repository) remain independent throughout.

1. **Check the theory against the application.** Walk the participation contracts through every implementation and use. Find missing obligations, hidden knowledge, contradictory outcomes and distinctions that callers cannot observe. Try a different composition, ordering or input that would expose a false assumption. Revisit old examples alongside the new one.
2. **Check the application against the theory.** Start at each consumer and trace back to the facts it needs. Check what survives a change of representation. Look for duplicate decisions, synchronized copies of the same fact, order dependencies, access to another part's internals and special paths for one caller. Search by behavior as well as by symbol. Two names can hide the same decision.
3. **Resolve the discrepancies everywhere.** Use the decision table below. Change the representation, operation or contract where the knowledge belongs. Move every implementation and caller onto the simpler arrangement in this pass. Delete obsolete paths, flags, conversions, synchronized state and instructions. Repeat the search after the changes.
4. **Prove both reductions.** Compare against the start of this pass. Recheck the examples, the controls, the previously supported combinations and the independent package builds. Use a focused test for each rule, a real integration check for native behavior and a live application check for presentation or interaction. Preserve the workload and numerical guarantees used to justify the behavior.

`// [LAW:one-source-of-truth] Retire the alternative explanation of a fact wherever it survived.`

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

## What counts as progress

**Less code.** Compare the same full set of hand-maintained application and library sources, including types and all consumers, at all three points. Include created, moved and removed files. Count nonblank, noncomment source lines with the same formatter and counting method. Show tests separately so deleting coverage cannot buy a reduction. Moving logic into configuration, generated output, a dependency or a denser line earns no credit. The feature may add code. Each subsequent count must be strictly smaller than the preceding count.

**Less knowledge.** In each pass name a concrete fact one part previously had to know about another. Show who needed that fact before, where it now lives, and a change that now leaves the former dependents alone. Account for new obligations as well as removed ones. A wrapper that relocates the same coordination, a shorter expression that hides an ordering assumption, or a deleted import with the same dependency encoded in a string fails this test.

Record the three comparable revisions or diffs and counts together on the work item. For each pass, show which parts were examined, what changed across the codebase, what knowledge disappeared and which checks still pass. Link each revised promise to the example that forced the change.

**Keep the gains.** Preserve the change that became local as a test of the public contract. In subsequent cycles exercise it alongside the new use. If adding another kind of participant forces an old consumer to learn the same distinction again, the regression blocks the next behavior even when the total line count falls.

**The next behavior waits until both passes succeed.** One large reduction cannot compensate for a flat or growing pass. If a pass stalls, revisit the representation and the assumptions shared across the application. Keep the best working version. Never pad the starting point, split an already identified fix across passes or weaken a test to manufacture progress. If both reductions genuinely cannot be demonstrated, report the evidence and the conflict with this rule before proceeding.

`// [LAW:polishing-by-subtraction] Compare each pass with the version it actually received.`

`// [LAW:locality-or-seam] Show a change that no longer propagates through unrelated parts.`

## Worked example

Suppose the new behavior is a timed source that wakes an otherwise sleeping world. The source fires at the requested simulation instant. An unchanged condition can still wait indefinitely without polling. Both passes examine the whole codebase. Here are two findings they might uncover.

| Pass | Finding and change throughout the application | Evidence of less knowledge |
| --- | --- | --- |
| First | Several computations mirror pending work into running flags. Derive activity from the actual work. Remove flag updates and corresponding checks from physical integrations, authored behavior, host scheduling and inspection. | Add another source of work. The scheduler, host and inspector already understand its declared need. No consumer learns the source's name. |
| Second | With activity expressed uniformly, the remaining independent conversions of simulation deadlines to wall time become visible. Let the world clock produce the wake delay. Remove duplicated rate and pause arithmetic from host adapters, previews and diagnostic views. | Change playback rate while a wake is pending. The source still fires at the same simulation instant. Hosts and displays no longer know the clock's conversion rule. |

Both passes must also show their measured code reduction. These examples make predictions for a future implementation.
