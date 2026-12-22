---
id: motion-review
name: Review the running result and its physical cause
labels: [motion-study]
states: [review]
---
## 4. Review the running result

Inspect the code and run the result, including prototypes. A polished recording can hide a timer.

1. Did changing or removing the cause affect exactly what we predicted?
2. Does another source or material work through the same physics without a hidden shortcut?
3. At actual size and normal speed, can you see what happened and feel the difference between materials?
4. During interruption or refit, can users still read and act on the current information?
5. At the intended workload, can we account for simulation and presentation cost, sleep and wake?

After each implementation, including prototypes and tuning changes, run `/laws:law-review` in a fresh context. Check the core yourself against `/laws:code`. Fix root causes, revisiting investigation or planning if needed. Recheck behavior and repeat review on changed code until all checks pass, no major findings remain and the core is clean.
