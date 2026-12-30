---
id: motion-deliver
name: Verify the reviewed revision and its delivery
labels: [motion-build]
states: [merge]
---
Verify `<id>` against `lit workflows show motion-review` and require `node scripts/check-motion.mjs merge <id>` to pass. Merge with `gh pr merge --match-head-commit <verified-sha>` using the full SHA printed by that check. Stop on a mismatch. Recheck affected behavior after edits and return changes to the same reviewer before retrying. Preserve the review history and pass count.

Verify the delivered result for `<id>` through its documented entry point after merge, with the existing package absent. Record a reproducible way to try it before closing. Require the independent headless demonstration to pass before closing the foundation.

Every tranche, study and demo must ship on public GitHub Pages. Before closing `<id>` or its tranche, run `node scripts/check-motion-pages.mjs <merged-sha> <public-route>...` for all its experiences. Follow the guide on production to each one, exercise the actual behavior and record the deployed SHA, public links and results in Lit as required by EVOLUTION.md → Public delivery. Leave the work open until this succeeds.
