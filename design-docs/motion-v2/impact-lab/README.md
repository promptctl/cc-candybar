# Impact Lab design trials

These are headless experiments for [the indexed candidate](../IMPACT-LAB.md) on `candybar-impact-lab-81wd`. Each child’s Lit comment records the decision and the work to carry into its plan. The trials leave the library and public studies unchanged.

Run from this repository with Node 22.12+ and npm. The script packs V2 from Git revision `c3433c2a03da03cc381c05815b29174862e49481`, installs it with the pinned Rapier fork in a temporary consumer, checks the TypeScript, and runs the selected trials serially. The second command selects one ticket.

```sh
sh design-docs/motion-v2/impact-lab/check.sh
sh design-docs/motion-v2/impact-lab/check.sh --test-name-pattern=nzq
```

| Ticket | Evidence | Boundary of the experiment |
| --- | --- | --- |
| .nzq | [Stock](stock.test.ts) | Two perpendicular through-lines. Final contours recover both walls. The small incidence check assumes matching subdivisions. Use the library’s exact rim arrangement for arbitrary partitions. |
| .nx0 | [Stock](stock.test.ts) and [rigid bodies](rigid.test.ts) | The rotating cross tests conservation. A comb gives four live children in one installed split. Separate native convex-sector tests measure opening and closure on all four rotated seams. |
| .if0 | [Rigid bodies](rigid.test.ts), [workbench](workbench.test.ts) and [sequence](sequence.test.ts) | The native fixture checks the subshape transform. The live threshold fires a supplied seam. It uses the existing zero-force actuation to reach the split path. |
| .fhn .26a .2kf .usu | [Emission](emission.test.ts) | Installed arrivals, playback, point motion, retirement and compaction. Name selection, count phase and cap decisions are small models. The end-deadline trial supplies the forecast explicitly to isolate the current scheduler’s start-time semantics. |
| .ayj .c0r .3yi | [Pairs](pairs.test.ts) | Real same-owner receipts and two-owner transfers, drag from two fans and sparse/dense callbacks. The spring is a radial reference calculation. Callback counts exclude internal tree visits. |
| .1ov | [Discs](discs.test.ts) | Accelerated pair, two-output retry and a collinear event loop with successive impacts, simultaneous contacts and sustained compression. A rebound that closes another touching pair gets one dissipative projection, even at unit restitution. The chain’s spatial ordering makes adjacent pairs sufficient. A planar implementation needs swept candidates and a general normal constraint solve. |
| .qmh .sxz | [Workbench](workbench.test.ts), [sequence](sequence.test.ts) and [pairs](pairs.test.ts) | Public geometry queries, a real hit → split → birth → flight, late refusals, changed child load, observer and playback variants, quiet ticks and first action. Browser controls and hosted delivery belong to .sxz. |

[Authoring](authoring.ts) proposes type signatures alongside installed types. Its declarations are compile-time examples. The runnable trials import only public package entries and local measurement helpers. In each implementation ticket, turn the distinguishing cases into installed tests against the new public operation. Keep the historical build pinned so a change in the new API cannot silently change the comparison.
