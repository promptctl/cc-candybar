# CandyMotion foundation review cases

Use the [approved design](README.md) to predict what an independent consumer should observe. Before writing code, choose the cases that challenge the ticket's decisions. Change a required input and an unrelated detail separately. Give the reviewer the contract and public entry point so they can devise another case before reading the implementation tests.

These cases come from the review of [the discarded foundation](https://github.com/promptctl/cc-candybar/tree/f3b99533fd2815e4fe87cbe0a8ab089b9815f778/packages/motion-v2). The numbers identify findings in that review. The examples describe failures, design risks and gaps in proof. The specification governs the new design. Suffixes identify tickets under `candybar-motion-foundation-lejn`.

## Failures to reproduce through a consumer

| Finding | Ticket | Distinguishing check |
| --- | --- | --- |
| 1. Provider storage became a role | b98 | Keep a symbol or inherited role. Change a private cache from a TypeScript field to a JavaScript private field. Both must work. Remove the required role and expect refusal. |
| 2. Static narrowing left extra runtime keys | 8ge, b98 | Give the same narrow type to two differently shaped providers. Identify the explicit source of runtime requirements after type erasure. |
| 3. An unused field was read and retained | s8p | Double width 3 to 6. Supply an unreadable label and withdraw its backing value. Neither operation needs the label. |
| 4. Timed evaluation read incidental data | 731, 5se | Repeat the width case as a scheduled calculation. Changing the label creates no work. Changing width does. |
| 5. A fictitious current edge formed a cycle | 731 | Point an unused property at the current output. Installation must succeed. Declare that edge and verify refusal of a genuine unresolved cycle. |
| 6. Waiting and lifetime disagreed | b98, 5se | A stateful wait on width ignored the label correctly but prevented its withdrawal. Check both behaviors together. |
| 7. Restoration revived an incidental edge | 70x | Repeat the withdrawal and wake predictions after disposing of the original and restoring into a fresh host. |
| 8. One declared subject was too broad | w4j, 5se | Declare the width reading actually needed. Replace the record containing both paint and width. A change to paint alone must leave width consumers idle. |
| 9. Copying a reading created physical work | 5se | Supply equal readings through reused and freshly copied storage before a deadline. Compare evaluations and actual wake requests. Repeated occurrences must still remain distinct. |
| 10. Responses could feed themselves | a00 | Bound the test listener and respond with an unchanged value. Verify that immediate work settles without the bound ending the loop. A real edit must still reach the next boundary. |
| 11. Failure hid previously accepted work | 3cr, omo | Fail interval two in derivation and in evolution. Compare the first accepted interval, time, outcomes and cleanup with separate calls. No partial second result may escape. |

## Capabilities and design decisions to challenge

| Finding | Ticket | What the reviewer should try |
| --- | --- | --- |
| 12. Direct calculations lost generality on installation | w4j, s8p | Use the same numeric operation directly and through a bound reading. Supply installation information at the point of composition. |
| 13. An event producer needed a dummy output | omo, a00 | Emit an occurrence with no invented physical reading. Two independent readers must receive it. |
| 14. Calculated contributions lacked a receiving path | s8p, khf | Produce a structured pressure load. Submit an equivalent authored load. Exercise the same compatible receiver and reject one missing the capability. |
| 15. A consequence could escape the interval that caused it | omo, khf | Derive a split from evolution. Refuse a required anchor, then resolve it. Verify that evolution, lineage, transfers and bindings are accepted together. |
| 16. Aliasing was tested with identical handles | cmb, 731 | Construct distinct overlapping selections addressing the same physical write. Compare a disjoint pair and a declared joint solve. |
| 17. Consumers knew unrelated storage variants | 8ge, w4j, cmb | Remove unused capabilities and change the provider's storage. Check which callers still need to understand the provider. |
| 18. One procedure decided unrelated policies | qkb, omo, khf | Vary the receiver's combination rule and separately vary the result being prepared. Identify what must change beyond the owner of each decision and why. |
| 19. Multiple paths reconstructed dependencies | b98, 731, 5se, m3h | Trace one declared fact into order, retention, wake and inspection. Change it once. Verify all derived views together and count the work. |
| 20. Continuation duplicated admission variants | 70x | Restore an independently supplied participant with new storage. Check what unrelated code must know about its representation. |
| 21. Type imports closed dependency cycles | m3h, 70x | Trace type and runtime dependencies in both directions between observation and inspection, then between world and continuation. Establish which contract each actually needs. |
| 22. Several paths made the same policy decision | s8p, omo, 5se | Compare the same declared reading through direct, installed and scheduled uses. Preserve intentional differences between current, prior and simultaneous results. |

## Evidence that can mislead

| Finding | Ticket | Check the claim |
| --- | --- | --- |
| 23. Local calls concealed global work | qkb, 731, bg3 | With 0, 32 and 64 unrelated calculations a local edit visited 2, 34 and 66 entries. Withdrawal visited 3, 99 and 195. Measure visits, copies and allocations as well as evaluations. These observations describe the old cost. They set no quota. |
| 24. A test passed before the claimed fix | as9, qkb, all passes | A compatibility counter returned 12 on both sides of a claimed scan removal. Exercise a case where the old decision would fail and prove the check detects that difference. For package isolation compare a forbidden helper with a permitted third-party dependency. |
| 25. Reordering handles simulated compaction | 7mg, cmb, bg3 | Move the underlying data. Verify identity, correspondence, results and costs through independent consumers. Limit claims about geometry to what the supplied partition demonstrates. |
| 26. Narrow passes missed shared responsibilities | Every behavior | From each starting revision reconsider the whole codebase and consumers. Try the change the pass claims is now local. Identify the coordination that went away and the obligations that remain. |
| 27. Passing examples missed architectural failures | Every ticket | All 16 examples and 12 consumer programs passed. Require independent judgment on the plan and the candidate, including a reviewer-designed case and both complete pass comparisons. |

Keep positive controls. A refused edit released provisional resources in reverse order and preserved both earlier values. A successful retry published both together. Independent readers received the same ordered occurrences. Refusing a transfer preserved 10 and 1. Acceptance produced 6 and 5 with one record. A real cycle failed and a genuine wait stayed idle.

Resolve a conflict between contract and behavior through the [evolution process](EVOLUTION.md#when-the-specification-and-reality-disagree). A visual cue needs no energy ledger. An unfinished transition alone gives the world no physical work.
