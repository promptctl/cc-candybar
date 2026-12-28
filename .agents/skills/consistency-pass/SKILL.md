---
name: consistency-pass
description: Perform one whole-codebase architectural refactoring pass. Use when asked to reconcile a system with its design and simplify how its parts work together, independently or after implementing a behavior.
---

**What would we build today, knowing what we know now?** Start fresh from
the purposes the software serves. Refactor the system so each part has one
job, needs less knowledge of the others and leaves less code to maintain.

## Reconsider the whole design

Read the project's guidance, design decisions and behavioral contracts.
Apply `laws:code` when available. Take the working system as the starting
point for this pass, including any changes already made. Respect the user's
scope and the project's boundaries.

Trace the promises people rely on through the data, operations, integrations
and consumers that deliver them. Work back from the consumers too. Include
earlier work outside the latest change's dependency chain. Look across
examples, tests, tools and build boundaries for assumptions the public
contracts leave out.

For each part, ask what someone must know to change it safely. Which
decisions could change independently? Which rules have to be changed in
several places? Look for the same decision hiding under different names.

## Refactor wherever the answers lead

Separate responsibilities that change for different reasons. Bring together
decisions that must change together. Give each consumer only what its job
requires. Express essential relationships in the contract so callers can
rely on them without understanding another part's internals.

Test the design against real uses. When practice and theory disagree, find
a case that distinguishes them. Correct the implementation where the
contract holds. Where the contract itself falls short, follow the project's
decision process and carry an agreed correction through every affected use.

Make the changes throughout the codebase. Retire obsolete paths, duplicate
state, unnecessary coordination and stale instructions. Include the work
revealed by the refactoring itself. Complete it in this pass.

## Try to disprove the simplification

Make a change that should now stay local. Replace a provider, vary a
representation or omit unrelated data. For example, try formatting a postal
address without constructing an order. Removing an import leaves the problem
intact if the formatter still requires the order. If the contract requires
a postal code, verify that omitting it still fails.

Exercise the public behavior, existing combinations and relevant performance
guarantees. Keep the distinguishing cases as regression tests. Run the
project's checks against the final revision, including any late edits.

## Decide when to stop

Reconsider the whole result after the changes. What would you still design
differently? If a worthwhile simplification remains, implement it and verify
again. The first improvement is a reason to look again. Line counts, deleted
imports and the size of the diff cannot settle this decision.

Finish when you can defend the resulting design against the strongest
remaining alternative. Compare it with what you started with. Explain what
can now change independently, what code became unnecessary, what obligations
were added, what you verified and why you stopped. If a constraint prevents
completion, identify the unresolved issue and its effect.
