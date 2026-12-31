---
id: motion-investigate
name: Check prerequisites and plan each observable behavior
labels: [motion-build]
states: [plan]
---
Check the stage and dependencies of `<id>` against `design-docs/motion-v2/README.md`. Before the first foundation change require `node scripts/check-motion.mjs approved`. Derive all foundation work solely from the reviewed v2 model. During migration only, name the specific observable behavior before consulting the previous implementation. Derive structure from v2 throughout.

Plan the behaviors of `<id>` in Lit, each on its own `Behavior: name` line in execution order. Follow `design-docs/motion-v2/EVOLUTION.md`. Trace each input, predicted result, second use and invariant through the contracts. Identify the applicable scale and checks. Exercise foundation work headlessly. Require the independent foundation before migration. For Rapier bindings follow `AGENTS.md`. Obtain Brandon’s explicit approval before substituting a cheaper approximation while the models have yet to work together or introducing a pair-specific interaction. Identify any approved feel that needs comparison.

Challenge the plan for `<id>` against the relevant cases in `design-docs/motion-v2/FOUNDATION-REVIEW.md`. Identify who supplies each required fact, what the consumer can omit and what must remain local when the provider changes. Split independently observable promises before implementation.

Assign the recorded plan for `<id>` to a fresh reviewer who did not write it. Ask them to derive a counterexample from the design, check that the proposed controls distinguish it and record their own decision with `lit comment add <id> --by "$CODEX_THREAD_ID" --body-file -`. Use the first line `Architecture plan | full digest from lit show <id> | approved or changes | case and judgment`. Choose one decision. Return corrections to that reviewer. Require `node scripts/check-motion.mjs plan <id>` to pass before writing code. Keep the independent law review on plan exit, using `/laws:plan-review <id>` if missing.

Plan one public demo per tranche under EVOLUTION.md → Public delivery. Start the demo ticket with its catalogue entry, a visitor’s goal, an action, its visible result and a second choice that changes the outcome. Name the public library operations driving the experience. Keep fault injection, diagnostics and comparisons in separate tests and reports. On a capability ticket, specify the reproducible installed examples and tests that prove its behavior.
