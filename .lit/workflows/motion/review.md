---
id: motion-review
name: Check the working result before merge
labels: [motion-study]
states: [review]
---
## 4. Review the running result

1. Did changing or removing the cause affect exactly what we predicted?
2. Does another source or material work through the shared physics without a hidden shortcut?
3. At actual size and normal speed, do the materials and their interactions look intentional and distinct?
4. Can users still read and act on current information during interruption and resize?
5. Does the combined scene do only necessary work, including when idle, and wake correctly?

Run `/laws:law-review` in a fresh context after each implementation. Inspect the core yourself. Fix causes, migrate affected uses and repeat behavior checks and review on changed code.

Before deploying or entering merge, require all three checks to pass, no major findings and a clean core. Check the ticket and parent for required approvals. For tuning, share a runnable preview and obtain Brandon's explicit approval of that version before advancing. Keep the approved version and reply together on the ticket.

When resuming, use the plan, working comparisons and reviews for the current revision. Recover the first two checks with `lit workflows show motion-investigate`. Recheck anything you cannot verify.
