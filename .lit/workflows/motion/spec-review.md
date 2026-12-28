---
id: motion-spec-review
name: Review the proposed contracts before accepting the specification
labels: [motion-spec]
states: [review]
---
Review the proposed specification for `<id>` against `design-docs/motion-v2/CORE.DESIGN.md`. Check both sides of every contract, the distinguishing examples and repeated traces, including section 9. Resolve contradictions in the model and backlog. Require `node scripts/check-motion.mjs candidate` and `node --test scripts/motion-workflow.test.mjs` to pass. Present the resulting revision and decisions to Brandon together. Record only his explicit approval as described in `design-docs/motion-v2/EVOLUTION.md`. Require `node scripts/check-motion.mjs approved` before merge.
