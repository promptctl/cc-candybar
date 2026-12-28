---
id: motion-deliver
name: Verify the reviewed revision and its delivery
labels: [motion-build]
states: [merge]
---
Verify `<id>` against `lit workflows show motion-review` and require `node scripts/check-motion.mjs merge <id>` to pass. Merge with `gh pr merge --match-head-commit <verified-sha>` using the full SHA printed by that check. Stop on a mismatch. Recheck affected behavior after edits and return changes to the same reviewer before retrying. Preserve the review history and pass count.

Verify the delivered result for `<id>` through its documented entry point after merge, with the existing package absent. Record a reproducible way to try it before closing. Require the independent headless demonstration to pass before closing the foundation.
