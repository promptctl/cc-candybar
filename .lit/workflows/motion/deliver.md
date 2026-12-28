---
id: motion-deliver
name: Verify the reviewed revision and its delivery
labels: [motion-build]
states: [merge]
---
Verify `<id>` against `lit workflows show motion-review` and require `node scripts/check-motion.mjs review <id>` before merge. Recheck affected behavior after edits and obtain any missing approval. Keep the review verdict and pass count across revisions.

Verify the delivered result for `<id>` through its documented entry point after merge, with the existing package absent. Record a reproducible way to try it before closing. Require the independent headless demonstration to pass before closing the foundation.
