---
id: motion-spec
name: Design and exercise the CandyMotion model
labels: [motion-spec]
states: [impl]
---
Write the proposed contract for `<id>` in `design-docs/motion-v2/` from the approved core design and the ticket plan. Apply `/laws:code`. State what each party supplies, requires and can observe, including rejected combinations. Keep proposals distinct from approved guarantees. Exclude the previous implementation. Record the design as specified in `design-docs/motion-v2/EVOLUTION.md`. Require `node scripts/check-motion.mjs exercise` to pass. Stop before foundation code.

Exercise the proposal for `<id>` only after `node scripts/check-motion.mjs exercise` passes. Trace two independent uses, a control, the section 9 scenarios and the combined application through acceptance, rejection, observations and remaining work. Record the distinguishing examples following `design-docs/motion-v2/EVOLUTION.md`. Require `node scripts/check-motion.mjs simplify` to pass.

Simplify the entire v2 specification for `<id>` only after `node scripts/check-motion.mjs simplify` passes. Remove unnecessary obligations, reconcile affected contracts and repeat the traces in `design-docs/motion-v2/CONFORMANCE.md`. Reconcile the foundation backlog. Record the changes and repeated results following `design-docs/motion-v2/EVOLUTION.md`. Require `node scripts/check-motion.mjs candidate` to pass before presenting the revision and decisions to Brandon. Leave the foundation blocked.
