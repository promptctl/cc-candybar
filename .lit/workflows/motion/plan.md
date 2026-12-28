---
id: motion-plan
name: Implement the reviewed plan
labels: [motion-build]
states: [impl]
---
For each observable behavior in the reviewed plan for `<id>`, complete the three instructions in order. Resume at the first unfinished instruction using the evidence on the ticket. Both passes must succeed before the next behavior. Require `node scripts/check-motion.mjs review <id>` before entering review.

- Implement exactly one behavior for `<id>` after `node scripts/check-motion.mjs build <id>` succeeds and identifies it. Follow the reviewed v2 specification, `/laws:code` and `/laws:testing`. Keep both motion packages independent. Verify the behavior, second use and control against the ticket and the running-result checks in `lit workflows show motion-review`. Fix failures, record the working result on `<id>` using the Motion build format in `design-docs/motion-v2/EVOLUTION.md` and stop there.

- Perform one full consistency pass for the current behavior on `<id>` after `node scripts/check-motion.mjs pass <id>` succeeds. Follow the full pass in `design-docs/motion-v2/EVOLUTION.md` and `/laws:code`. Reconsider the entire CandyMotion codebase and all consumers from their purposes. Refactor throughout so each part does one job, needs less knowledge of the others and leaves less code to coordinate them. Reconcile the specification and recheck behavior and package independence. Keep going until you can defend the whole design against the worthwhile alternatives you found. Record this pass and why you stopped on `<id>` using the Motion pass format. Stop on failure.

- Perform one full consistency pass for the current behavior on `<id>` after `node scripts/check-motion.mjs pass <id>` succeeds. Follow the full pass in `design-docs/motion-v2/EVOLUTION.md` and `/laws:code`. Reconsider the entire CandyMotion codebase and all consumers from their purposes. Refactor throughout so each part does one job, needs less knowledge of the others and leaves less code to coordinate them. Reconcile the specification and recheck behavior and package independence. Keep going until you can defend the whole design against the worthwhile alternatives you found. Record this pass and why you stopped on `<id>` using the Motion pass format. Stop on failure.
