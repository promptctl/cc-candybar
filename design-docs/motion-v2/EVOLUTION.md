# Evolving the CandyMotion specification

Implement one observable behavior. Then reconsider the entire design and refactor the whole application **twice** before starting the next behavior. Give each part a single purpose so it can change without requiring knowledge of unrelated decisions. Eliminate the code that existed to coordinate those decisions.

The [core design](CORE.DESIGN.md) gives the direction. The [model](MODEL.md) and [participation contracts](PARTICIPATION.md) state the promises an author can rely on. Examples and tests establish where those promises hold. A successful demo can expose a gap in the specification. It cannot authorize a permanent exception.

## Before the foundation

1. **Design.** Derive a contract from the approved direction and an author’s need. Name two different uses, a change that distinguishes them and an invariant. Identify what each party knows and what would become impossible if the concept disappeared. Look first for a proven design that solves the same problem. Explain any adaptation needed for live motion. For a change of representation name its element domain, the required correspondence and what a lost match means to each consumer.
2. **Exercise.** Trace the [conformance cases](CONFORMANCE.md) on paper from descriptions to accepted observations, rejection and remaining work. Include the live studies and independent combined application. Distinguish a current value, a historical capture and each occurrence. Compare the physical demands with and without presentation. Type-check the public examples and controls. Find two plausible interpretations that would produce different outcomes and identify the missing rule.
3. **Simplify.** Remove unnecessary distinctions and obligations across the whole specification. State the smallest rule that disambiguates the outcomes. Repeat the traces and type checks. Reconcile the specification, foundation and migration backlogs with those results. Set the order so the underlying capabilities are demonstrated before their consumers. Present the complete revision for Brandon’s decision. A change requested during review begins another design cycle.

Use the previous implementation only during migration for a named behavioral question. Keep the specification examples independent. The two implementation passes below begin with the first implemented behavior.

## Lit evidence

Run the repository’s `lit-workflow` skill for the current phase. Lit dependencies keep later epics off the ready list. Lit workflows print instructions. The commands below fail on missing or out-of-order evidence. A failed check stops the workflow. Raw Lit commands can bypass guidance. Reviewers still need to inspect the evidence and confirm Brandon’s decision.

**Specification.** Run `node scripts/check-motion.mjs` to check role and scenario coverage and compile the public examples without emitting code. It prints a revision covering the core design, model, participation, authoring examples and conformance. Record the following first lines in separate comments on `candybar-motion-contracts-21t5` using `lit comment add` with `--body-file -`. Substitute the actual revision and evidence. The comment body can carry further detail.

| First line | Check required before proceeding |
| --- | --- |
| `Motion design \| revision \| proposed rule and controls` | `node scripts/check-motion.mjs exercise` |
| `Motion exercise \| same revision \| distinguishing results` | `node scripts/check-motion.mjs simplify` |
| `Motion simplify \| resulting revision \| what disappeared and repeated results` | `node scripts/check-motion.mjs candidate` |
| `Motion approved \| resulting revision \| Brandon’s explicit decision and source` | `node scripts/check-motion.mjs approved` |

Record the last line only after Brandon approves the complete candidate. Recheck the delivered revision before closing the specification and when starting the foundation. Later implementation evidence can refine individual clauses under the decision table below. The initial approval remains a historical record.

**Implementation.** Write each planned behavior on its own `Behavior: name` line, in order, with distinct names. Run the corresponding command before each action. After success, use the indicated first line in a fresh Lit comment. Use inspectable revisions or diffs. Keep the fields free of the pipe separator.

| Before action | First line after success |
| --- | --- |
| `node scripts/check-motion.mjs build <id>` | `Motion build \| name \| result \| checks` |
| `node scripts/check-motion.mjs pass <id>` before each pass | `Motion pass \| name \| starting revision \| result \| checks` |
| `node scripts/check-motion.mjs review <id>` | Review the completed sequence for every behavior. |

Each pass starts from the preceding result. The checker verifies the sequence and links between revisions. Engineering judgment determines when a pass is complete. Record that judgment in the comment body as described [below](#the-full-pass). A failed or unfinished pass leaves the next step blocked.

## Before implementing

Choose a real use within the [current stage](README.md#order-of-work). For the foundation, a headless author is a real user. Name the smallest observable change, a second use that challenges the same claim, and one thing that must stay unchanged. Trace each through the contract. If the contract already explains them, use it as written. If a decision is missing, propose only the clause needed to distinguish those outcomes.

For example, a scheduled source must fire when due in a sleeping world. A condition waiting for a change must let the same world sleep indefinitely. Together they expose the flaw in treating all unfinished work as a request for another simulation step.

`// [LAW:verifiable-goals] A proposed clause earns its place by predicting a result that could be wrong.`

## The cycle

Implement the smallest working behavior, its second use and control. Keep this working version as the starting point. Perform the full pass below, then start again on the resulting codebase. The second pass gets the same scope, authority and stopping condition as the first. Both belong to implementation and precede PR review.

## The full pass

**What would we build today, knowing what we learned?** Start fresh from the author’s purposes. Reconsider all of CandyMotion and its consumers, including earlier work outside the new behavior’s dependency chain. Follow the [independence and migration rules](README.md#how-to-use-earlier-work). Exercise the previous package separately. Keep its architecture out of foundation decisions.

**Trace each purpose through the application.** From the specification, follow each implemented promise through its data, operations, integrations, callers, examples, tests and build boundaries. Then work back from each consumer. What does it actually need to do its job? Which decisions can change independently? Where would changing one force someone to understand or edit another? Challenge the answers with different providers, representations and combinations, including the old examples.

**Refactor everywhere the answers lead.** Separate responsibilities that change for different reasons. Bring together decisions that must change together. Let each consumer ask only for what its purpose requires. Make unavoidable relationships explicit in the contract. Reconcile discrepancies using the decision table below. Update all affected uses and retire the obsolete paths, state, coordination and instructions in this pass. Expect changes throughout the codebase on both passes.

**Try changing the result.** For example, replace the mechanics of a sheet while keeping its dimensions. Can the width operation still work on an outline alone? Removing an import while requiring the same sheet would leave the problem intact. Exercise the changed use and its controls through the public contract. Recheck existing behavior, both independent builds and any applicable performance, integration, appearance or interaction guarantees.

**Keep going.** After refactoring, reconsider the whole design again. A simpler representation can expose duplicate decisions elsewhere. Pursue every worthwhile simplification you can defend, including ones revealed by the changes. Saving an identified improvement for the next pass defeats the independent second look.

**Finish when you can defend the resulting design.** Compare with the start of this pass. Explain how each changed part now serves one purpose, what can change independently, and what code and coordination that made unnecessary. Account for any new obligations. Challenge the strongest remaining alternative. If it would make the design simpler, implement it and repeat the checks. Formatting, moving complexity or weakening coverage buys nothing. If the work still leaves unrelated responsibilities entangled or more machinery for the same job, revisit the design before advancing.

In the Lit comment, describe the investigation across the codebase, the decisions and their consequences, what you exercised, and why you stopped. Link revised promises to the cases that forced them. Keep the distinguishing cases as regression tests. A line count, import count or list of files cannot answer those questions.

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
