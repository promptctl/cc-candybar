# AGENTS

## Code reviews

**You own the review decision.** Fix concrete bugs in the change, even when the fix adds code. Judge the diagnosis and remedy separately. On passes 1–2, accept other findings only for clear gains in design, simplicity or user experience worth the time, risk and upkeep. Reject unrelated work, speculation and polish. **Pass 3 onward is bug fixes only.**

**Stop at `NO MAJOR FINDINGS` or when you accept no major findings.** Edits, pushes and handoffs never restart review of that work. Otherwise, request another pass only for a substantial fix to an accepted major that needs independent verification. Batch fixes, check affected behavior and move on.

## Rapier

When Rapier seems to lack a capability, follow [Investigating Rapier bindings](design-docs/motion/rapier-bindings.md) before implementing physics in Candybar. Trace the installed package through WebAssembly to Rust and fix the gap at the layer that owns it.

<!-- BEGIN LIT INTEGRATION -->
## lit Agent-Native Workflow

This repository uses `lit` for agent-native issue tracking.

Start by running `lit quickstart` to load the workflow instructions. It prints how tickets are found, created, updated, and closed here, so running it first means the rest of your work follows the conventions this repo expects. It's a quick, read-only command — no need to check in before running it.

As you work a ticket, record its phase at each move: `lit phase <id> --to impl` when you start writing code, `lit phase <id> --to review` when its PR opens, `lit phase <id> --to merge` when review is done and the merge is under way. `lit start` puts it in `plan`, and `lit done <id>` ends it.

<!-- END LIT INTEGRATION -->
