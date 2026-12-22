---
id: motion-investigate
name: Scope the physical system before planning
labels: [motion-study]
states: [plan]
---
Read the parent epic and the current ticket together. Start from the proposed author and contributor API in `design-docs/motion/production-api.md`. The comparisons in `design-docs/motion/README.md` preserve the experiments that shaped it. Check the current implementation before reusing a finding.

## Principles

**Build, tune, ship and maintain B.** B is the simplest physical model that explains the behavior as conditions change. Keep every essential phenomenon, even when slow. Optimize how you solve B. C replaces a modeled relationship with a cheaper approximation. Defer C until the full set of B behaviors works together. Even then, C is optional. Maintain one implementation.

**Composition and performance come first.** Materials respond through their properties to shared fields, contacts, energy and constraints. One gust can carry a seed and barely deflect a chip. Give each fact one owner. The host supplies time, fitted targets and current actions. The simulation owns motion. A presentation commits visible coverage and input together.

**Craft the interaction.** Visual quality comes next, ahead of extra physical precision. Tune how glass catches light so any source can produce a beautiful reflection. A shader that plays a glint when it recognizes a weld bypasses the physics.

Get Brandon's explicit approval before any early C or one-off interaction between specific materials or effects, including in prototypes. Approval of the look covers the look alone.

## 1. Investigate before writing the plan

Investigate the capability in this ticket. Reuse accepted work from earlier steps. For a tuning or integration ticket, concentrate on what changed in this use. At every check, correct a failed item and try again. Skip written checklist answers.

1. What should the user see and be able to do?
2. Which physical relationships predict what changes and what stays fixed when one input varies?
3. Where does the existing implementation work or fail?
4. Which established models, solvers, simplifications or rendering techniques can we reuse or improve?
5. How will we judge the combined cost in normal use?

Check prior work and resolve gaps that affect the design before planning.
