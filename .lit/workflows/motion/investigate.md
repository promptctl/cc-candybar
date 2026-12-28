---
id: motion-investigate
name: Check prerequisites and plan each observable behavior
labels: [motion-build]
states: [plan]
---
Check the stage and dependencies of `<id>` against `design-docs/motion-v2/README.md`. Before the first foundation change require `node scripts/check-motion.mjs approved`. Derive all foundation work solely from the reviewed v2 model. During migration only, name the specific observable behavior before consulting the previous implementation. Derive structure from v2 throughout.

Plan the behaviors of `<id>` in Lit, each on its own `Behavior: name` line in execution order. Follow `design-docs/motion-v2/EVOLUTION.md`. Trace each input, predicted result, second use and invariant through the contracts. Identify the applicable scale and checks. Exercise foundation work headlessly. Require the independent foundation before migration. For Rapier bindings follow `AGENTS.md`. Obtain Brandon’s explicit approval before substituting a cheaper approximation while the models have yet to work together or introducing a pair-specific interaction. Identify any approved feel that needs comparison.

Check the recorded plan for `<id>` on plan exit. Run `/laws:plan-review <id>` if Lit omits independent review. Resolve blockers and repeat on failure before writing code.
