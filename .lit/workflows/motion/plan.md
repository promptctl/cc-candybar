---
id: motion-plan
name: Implement the reviewed plan
labels: [motion-build]
states: [impl]
---
For each observable behavior in the reviewed plan for `<id>`, complete the three instructions in order. Resume at the first unfinished instruction using the evidence on the ticket. Both passes must succeed before the next behavior. Require `node scripts/check-motion.mjs review <id>` before entering review.

- Implement exactly one behavior for `<id>` after `node scripts/check-motion.mjs build <id>` succeeds and identifies it. Follow the reviewed v2 specification, `/laws:code` and `/laws:testing`. Keep both motion packages independent. Exercise the second use and control from the ticket. Show how the check detects the failure it claims to exclude. For a public demo, try the interaction at normal speed on desktop and phone before recording the build. Apply EVOLUTION.md → Public delivery. If the effect is hard to see or act on, fix the scene. Keep evidence panels and test controls in engineering tools. Fix failures, record the working result on `<id>` using the Motion build format in `design-docs/motion-v2/EVOLUTION.md` and stop there.

- Perform one full consistency pass for the current behavior on `<id>` after `node scripts/check-motion.mjs pass <id>` succeeds. Run `/consistency-pass` on the entire CandyMotion codebase and all consumers under `design-docs/motion-v2/EVOLUTION.md`. Recheck behavior and package independence. Record the result, what can change independently, what became unnecessary and why you stopped on `<id>` using the Motion pass format. Stop on failure.

- Perform one full consistency pass for the current behavior on `<id>` after `node scripts/check-motion.mjs pass <id>` succeeds. Run `/consistency-pass` on the entire CandyMotion codebase and all consumers under `design-docs/motion-v2/EVOLUTION.md`. Recheck behavior and package independence. Record the result, what can change independently, what became unnecessary and why you stopped on `<id>` using the Motion pass format. Stop on failure.
