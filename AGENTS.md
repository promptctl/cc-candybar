# AGENTS

## Design and simplification

**Make illegal states impossible to represent by construction.** Evaluate all new and changed code against this requirement by leveraging the type system: encode invariants, valid combinations and lifecycle transitions in types rather than defending against invalid states with runtime branches, tolerances or synchronized side tables.

**Our primary goal is simplification.** Something is simple when you can understand or change any one part correctly without knowing the rest. To apply it, take a part and ask what someone would need to know to change it safely that the part itself doesn't tell them, such as who calls it, what has to run first, or how something else works inside. Each answer is a hidden dependency: remove the need for it, make it an explicit and enforced part of the contract, or, if the two things always change together, make them one part. Apply this at every level, from a function to a whole system, because splitting something up only makes it simpler if the pieces no longer need to know about each other.

## Tests

**Never write automated tests of instructions or text documents. Delete any such test on sight.** This applies across all of Brandon’s projects. It includes checking prompts, skills, workflow prose, help text or documentation for particular words, headings, order or formatting.

Testing whether the instructions say “review the demo” is fucking stupid. A human who can’t write a line of code can still tell that the test passes when nobody reviews the demo. Only a uselessly stupid agent would take that as proof. Read the instructions, exercise the behavior and judge the result. When someone improves the wording, there should be no test to update.

## CandyMotion

Start new motion work with the [approved v2 direction](design-docs/motion-v2/README.md) and [core design](design-docs/motion-v2/CORE.DESIGN.md). Specify the data and participation contracts, implement the fundamental systems and their components, then migrate capabilities. Apply `laws:code` throughout.

**Give each part one purpose.** A width calculation that takes a whole sheet still knows about mechanics even if it imports nothing. Let it take the dimensions it uses. Keep decisions that change together in one place. After each behavior run [`/consistency-pass`](.agents/skills/consistency-pass/SKILL.md) twice on the whole application and its consumers. Each [pass](design-docs/motion-v2/EVOLUTION.md#the-full-pass) starts fresh from the result it receives.

Use the repository’s `lit-workflow` skill for each CandyMotion phase. Follow the [evidence checks](design-docs/motion-v2/EVOLUTION.md#lit-evidence) before advancing. Keep the previous implementation out of specification and foundation decisions. During migration it can answer a named question about observable behavior only.

**A public CandyMotion demo puts a library capability in the visitor’s hands.** What can I make happen here? How does my choice change the motion? What do I want to try next? The scene itself must answer all three. Build the experience with the installed public library. Keep technical proof in tests, reports and Lit. The published studies, including the original Impact Lab, are engineering examples. Do not copy their interfaces or use their past approvals as the standard for a demo.

Apply [Public delivery](design-docs/motion-v2/EVOLUTION.md#public-delivery) when planning, building and reviewing. If a ticket asks for an evidence panel or turns a test sequence into the activity, correct the plan before building. Withhold approval if the experience fails in the browser, even when every engineering check passes. Keep the epic open until visitors can find and use its demos on GitHub Pages.

**No imports in either direction between `packages/motion` and `packages/motion-v2`.** Even a temporary type import or test helper would make one codebase depend on the other. Use the [new Lit epics](design-docs/motion-v2/README.md#order-of-work) for scope and order. The previous CandyMotion backlog is historical.

## GitHub

**Use the GitHub CLI (`gh`) for all GitHub operations.** Use `gh api` for REST or GraphQL requests. Avoid the GitHub connector.

## Code reviews

For each CandyMotion implementation ticket an independent reviewer owns the design and architecture decision. Require direct review of the current plan before coding and of the proposed commit before merge. The author implements and tests corrections. Follow `lit workflows show motion-investigate` and `lit workflows show motion-review`.

Fix concrete bugs in the change, even when the fix adds code. Judge the diagnosis and remedy separately. On passes 1–2, accept other findings only for clear gains in design, simplicity or user experience worth the time, risk and upkeep. Reject unrelated work, speculation and polish. **Pass 3 onward is bug fixes only.**

**Stop at `NO MAJOR FINDINGS` or when you accept no major findings.** Edits, pushes and handoffs never restart review of that work. Otherwise, request another pass only for a substantial fix to an accepted major that needs independent verification. Batch fixes, check affected behavior and move on.

## Rapier

**Use Rapier as it exists upstream.** Use the JavaScript API first. The only Rapier development in scope is exposing existing upstream functionality to JavaScript through [our fork](https://github.com/brandon-fryslie/rapier). Identify the native operation or data at the upstream revision the fork builds on. If it is missing, stop the binding work and report the gap. Do not change the engine or implement missing behavior inside a binding.

Follow the [binding guide](design-docs/motion/rapier-bindings.md). Meet upstream standards for API design, performance and tests. Preserve native semantics, spatial pruning and the cost of existing calls. **Do not open Rapier pull requests.**

<!-- BEGIN LIT INTEGRATION -->

## lit Agent-Native Workflow

This repository uses `lit` for agent-native issue tracking.

Start by running `lit quickstart` to load the workflow instructions. It prints how tickets are found, created, updated, and closed here, so running it first means the rest of your work follows the conventions this repo expects. It's a quick, read-only command — no need to check in before running it.

As you work a ticket, record its phase at each move: `lit phase <id> --to impl` when you start writing code, `lit phase <id> --to review` when its PR opens, `lit phase <id> --to merge` when review is done and the merge is under way. `lit start` puts it in `plan`, and `lit done <id>` ends it.

<!-- END LIT INTEGRATION -->
