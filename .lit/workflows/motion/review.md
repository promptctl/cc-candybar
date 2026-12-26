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

For Rapier bindings, apply the Rapier policy in `AGENTS.md`. Compare the JavaScript result with the existing upstream operation. Check API conventions, tests and the cost to existing callers. Reject avoidable scans, allocations and extra queries.

Check prior results first. Use the global law review for each new implementation. If Lit omitted it, run `/laws:law-review <pr> <pass>` once in a fresh context. Count passes across agents and commits. `NO MAJOR FINDINGS` or no accepted majors ends review of this work, even after edits or handoff. Otherwise re-review only substantial fixes to accepted majors that need independent verification.

Fix concrete bugs in the change even if the fix adds code. Judge the finding separately from its proposed remedy. On passes 1–2, accept other findings only for clear design, simplicity or usability gains worth the cost. From pass 3, bug fixes only. Batch fixes and recheck affected behavior.

For a requested tuning session or any change to a previously approved feel, show the working preview to Brandon and get his explicit approval for the affected version before merge. Keep the version and approval together on the ticket. A prototype can ship for its first tuning session.

Before deploying or entering merge, require the investigation, plan and running-result checks to pass, all applicable approvals, no unresolved accepted blockers and a clean core. When resuming, recover the first two checks with `lit workflows show motion-investigate`. Use the current plan, comparisons and reviews. Recheck anything you cannot verify.
