---
id: motion-review
name: Obtain an independent design and architecture verdict
labels: [motion-build]
states: [review]
---
Run `node scripts/check-motion.mjs review <id>` to check readiness. Assign a fresh reviewer who did not design or implement `<id>`. The reviewer owns the substantive assessment and final decision.

When `<id>` ships or changes a public demo, have the reviewer start from the guide on the proposed commit’s GitHub Pages preview at desktop and phone widths. Ask them to play before reading the author’s walkthrough or tests. Have them follow what the page invites, try something of their own and describe in their verdict how they shaped the motion and acted on the result in the scene. Apply EVOLUTION.md → Public delivery. Return `changes` for missing or stale entries, scripted outcomes, unusable controls, diagnostic panels or effects discernible only from readouts. If they cannot see what to do or follow the result at normal speed, withhold approval even if the tests pass.

Supply the ticket, approved design, relevant cases in `design-docs/motion-v2/FOUNDATION-REVIEW.md`, base and proposed commit. Have the independent reviewer exercise `<id>` against CORE.DESIGN.md, MODEL.md, PARTICIPATION.md, CONFORMANCE.md and authoring.ts in design-docs/motion-v2. They must derive a distinguishing case before reading author tests and exercise it through the public surface. Verify the public library drives any demo interaction. Exercise failure and recovery separately in the installed tests. Change a declared cause, then change unrelated provider storage while preserving its promises. Compare observations, lifetime, work and actual costs where applicable. Require independent builds in both directions. Check migrated behavior at actual speed and size, including interaction during interruption and resize. Apply AGENTS.md to Rapier bindings.

Have the reviewer compare the build and both full consistency passes for each behavior of `<id>` to their immediate predecessors under EVOLUTION.md. Require them to challenge both stopping decisions across the whole application, trace what must change together and reject hidden dependencies, moved complexity or lost behavior. Apply `/laws:law-review <pr> <pass>` if missing. Count passes across revisions. Verify corrections to accepted findings without restarting completed review.

Require the reviewer to record their own verdict for `<id>` directly with `lit comment add <id> --by "$CODEX_THREAD_ID" --body-file -`. The first line is `Architecture review | full commit SHA | approved or changes | design clause and independent result`. Require one decision, predictions, actual results, reproduction and judgment on both passes. Only the reviewer may approve or clear their findings.

Fix accepted findings for `<id>` and return changed candidates to the same reviewer for verification. Obtain all applicable approvals, including Brandon's approval of requested tuning or a change to an approved feel. Require `node scripts/check-motion.mjs merge <id>` to pass. For merge or auto-merge use `gh pr merge --match-head-commit <verified-sha>` with the full SHA printed by that check. Stop on a mismatch and return the new candidate to the reviewer.
