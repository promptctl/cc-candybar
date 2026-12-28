---
id: motion-spec-deliver
name: Verify the approved CandyMotion specification
labels: [motion-spec]
states: [merge]
---
Verify the delivered specification for `<id>` against Brandon’s decision on the specification epic. Require `node scripts/check-motion.mjs approved` on the delivered revision before closing the specification. If it fails, resolve the discrepancy using `design-docs/motion-v2/EVOLUTION.md` and keep foundation work blocked.
