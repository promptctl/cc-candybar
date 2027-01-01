---
id: motion-deliver
name: Verify the reviewed revision and its delivery
labels: [motion-build]
states: [merge]
---
Verify `<id>` against `lit workflows show motion-review` and require `node scripts/check-motion.mjs merge <id>` to pass. Merge with `gh pr merge --match-head-commit <verified-sha>` using the full SHA printed by that check. Stop on a mismatch. Recheck affected behavior after edits and return changes to the same reviewer before retrying. Preserve the review history and pass count.

Verify the delivered result for `<id>` through its documented entry point after merge, with the existing package absent. Record a reproducible way to try it before closing. Require the independent headless demonstration to pass before closing the foundation.

When `<id>` ships or changes a tranche demo, run `node scripts/check-motion-pages.mjs <merged-sha> <public-route>...` with its catalogue entry before closing the ticket. Follow the guide on production at desktop and phone widths and verify the live standalone demo meets the Demo Standard in EVOLUTION.md → Public delivery (immediate 1-second clarity like `threejsdemos.com` / `dimforge/rapier/examples2d`, polished visual craft preserving useful styles, zero horizontal overflow, direct canvas manipulation, compact controls, and below-the-fold "How it works" + copyable public-API code — never exposing internal "tranche" categories/codenames, a deprecated study, diagnostics dashboard, or contrived narrative contraption like the Foundry departure board). Try the visitor’s action and a second choice, then record both visible results, the deployed SHA and the public link in Lit under EVOLUTION.md → Public delivery. The tranche stays open until its public demos pass those checks in production.
