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

Review every implementation in a fresh context. Use the PR and pass number from the law review guidance, or `/laws:law-review <pr> <pass>` if omitted. Trace the core yourself for duplicate owners, hidden special cases and unnecessary work. Fix causes, migrate affected uses and repeat behavior checks and review on changed code.

For a requested tuning session or any change to a previously approved feel, show the working preview to Brandon and get his explicit approval for the affected version before merge. Keep the version and approval together on the ticket. A prototype can ship for its first tuning session.

Before deploying or entering merge, require the investigation, plan and running-result checks to pass, all applicable approvals, no major findings and a clean core. When resuming, recover the first two checks with `lit workflows show motion-investigate`. Use the current plan, comparisons and reviews. Recheck anything you cannot verify.
