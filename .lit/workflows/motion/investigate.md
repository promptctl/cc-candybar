---
id: motion-investigate
name: Investigate and check the plan before implementation
labels: [motion-study]
states: [plan]
---
Read the ticket and its parent together. Check the lane order, the parent's definition of B and the approvals this work needs. Start from `design-docs/motion/production-api.md` and the current implementation. The comparisons in `design-docs/motion/README.md` preserve the experiments that shaped the design.

At each of the three checks, go back to the cause of any failure, fix it and check again. Skip written checklist answers.

## 1. Investigate before writing the plan

Investigate within this ticket. For tuning and integration, focus on what changed in this use.

1. What should the user see and be able to do?
2. Which physical relationships predict what changes and what stays fixed when one input varies?
3. Where does existing work succeed or fail?
4. Which established models, simplifications, approximations, libraries and rendering techniques can we reuse or improve?
5. How will we judge the cost in combination at the intended scale?

## 2. Check the implementation plan

1. Can we trace the planned changes from input through B to the visible result?
2. Does each physical fact have one owner, independent of how often we paint?
3. Can other materials and sources participate without code for a specific pair?
4. Will the intended look follow from the model when the surroundings change?
5. Will the checks expose a convincing fake, a stale action or a broken combination?

Apply these questions to the recorded plan before leaving plan. Use the independent `/laws:plan-review` on plan exit. Revise and repeat until it passes before writing code.
