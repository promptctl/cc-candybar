---
id: motion-deliver
name: Verify the reviewed revision and its delivery
labels: [motion-build]
states: [merge]
---
Verify `<id>` against `lit workflows show motion-review` and require `node scripts/check-motion.mjs merge <id>` to pass. Merge with `gh pr merge --match-head-commit <verified-sha>` using the full SHA printed by that check. Stop on a mismatch. Recheck affected behavior after edits and return changes to the same reviewer before retrying. Preserve the review history and pass count.

Verify the delivered result for `<id>` through its documented entry point after merge, with the existing package absent. Record a reproducible way to try it. Require the independent headless demonstration to pass before closing the foundation.

When `<id>` ships or changes a public demo, run `node scripts/check-motion-pages.mjs <merged-sha> <public-route>...` with its catalogue entry to verify deployment. Follow the guide on production at desktop and phone widths. Repeat the hands-on review under EVOLUTION.md → Public delivery. Record what you changed in the scene, how the motion responded, what you could do next, the deployed SHA and the public link on the ticket and epic. Keep both open until the visitor experience passes in production.
