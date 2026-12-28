---
id: motion-review
name: Check the working result before merge
labels: [motion-build]
states: [review]
---
Verify the evidence for every behavior on `<id>` with `node scripts/check-motion.mjs review <id>`. Compare each recorded revision or diff to its predecessor under `design-docs/motion-v2/EVOLUTION.md`. For each pass, challenge its stopping decision across the entire application. Trace each responsibility and try the changes claimed to be local. Verify that each part serves one purpose, the old coordination code is gone and unrelated parts can change independently. Check the results yourself. Reject unfinished simplifications, moved complexity or lost behavior. Resolve every discrepancy before merge.

Review the running result of `<id>` against the v2 specification. Verify independence in both directions, including type imports, re-exports, tests and generated artifacts. Each package must build and run its tests without the other. Exercise the foundation without a UI. Check migrated behavior through the public composition against the original use case.

Exercise the controls for `<id>`. Change or remove the cause, compare the response with the prediction and try another provider or material. Check idle work and wake-up in combination. For visible work verify the intended appearance at actual size and speed. For interaction verify that users can still read and act on current information during interruption and resize.

For Rapier bindings, apply the Rapier policy in `AGENTS.md`. Compare the JavaScript result with the existing upstream operation. Check API conventions, tests and the cost to existing callers. Reject avoidable scans, allocations and extra queries.

Check prior results first. Use the global law review for each new implementation. If Lit omitted it, run `/laws:law-review <pr> <pass>` once in a fresh context. Count passes across agents and commits. `NO MAJOR FINDINGS` or no accepted majors ends review of this work, even after edits or handoff. Otherwise re-review only substantial fixes to accepted majors that need independent verification.

Fix concrete bugs in the change even if the fix adds code. Judge the finding separately from its proposed remedy. On passes 1–2, accept other findings only for clear design, simplicity or usability gains worth the cost. From pass 3, bug fixes only. Batch fixes and recheck affected behavior.

For a requested tuning session or any change to a previously approved feel, show the working preview to Brandon and get his explicit approval for the affected version before merge. Keep the version and approval together on the ticket. A prototype can ship for its first tuning session.

Before deploying or entering merge, require the investigation, plan and running-result checks to pass, all applicable approvals, no unresolved accepted blockers and a clean core. When resuming, recover the first two checks with `lit workflows show motion-investigate`. Use the current plan, comparisons and reviews. Recheck anything you cannot verify.
