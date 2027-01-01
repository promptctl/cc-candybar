# Native motion for shattering and reassembling material

**Capability proposal · `candybar-shatter-engine-pcym` · held for review**

Give an author a piece of printed material, a cause for it to break, and a moving destination. They can send a wave through the material, release spinning fragments, let them bounce and exchange momentum, and capture them in a different arrangement. They can change the destination while pieces are in flight. They can drive a glow, a trail or a dissolve from the same event without changing the forces.

**The result is a library an author can compose.** Shatter is one demonstration. A second installed consumer must make something else with the same operations, different geometry and a different sequence of events. Judge both by the inputs they can express, the consequences those inputs produce, and how much work the engine performs. The example numbers below distinguish physical or timing rules. They set no visual style, preset, piece count or choreography for Shatter.

## What belongs in CandyMotion

| The author supplies | The installed library supplies | Evidence of independence |
| --- | --- | --- |
| Measured outline, source samples and local marks | Coverage, correspondence, placement, attribute sampling and retained projection | An inspection author omits the display. A folding map omits physics. |
| Selection of members and a load or release field | Ownership of supported mass, release, coupled evolution, contact and reaction | A flywheel can shed weights with no letters, camera or animation timeline. |
| Target marks, admissible approach and claim policy | Relative motion at crossing, compatible claims, accepted attachment and updated mass properties | A gauge observes a crossing without acquiring the object. |
| Ordering, trigger, curve domain and pacing choices | Stable selections, event history, deadlines, branching and interruption | A rack waits for space. A lighting sequence needs only ordered channels. |
| A coverage function, material response, light or emission parameters | Local sampling, clipped rendering, measured illumination, lifetimes and presentation | A radar display draws a trailing sweep with no rigid provider. |

A host can own controls, art, styles and a backend that submits public draw work. It can select an authored operation or compute a pure mapping. It must be possible to delete every app-owned integration loop, collision or capture algorithm, deferred action queue, evolving effect buffer and private fragment renderer. A public callback that asks the consumer to implement one of these mechanisms leaves the capability unfinished.

Use the [core design](CORE.DESIGN.md), [world model](MODEL.md), [participation](PARTICIPATION.md) and [conformance cases](CONFORMANCE.md). Try the installed public operations first. For each gap, retain the smallest failing independent consumer and put the missing operation with the owner of its inputs and lifetime. If composition already works, ship the reusable example and evidence. Avoid a parallel API. Keep calculation-only use free of world, solver and display requirements wherever the result depends just on values. Use [Rapier through its existing JS operations](../motion/rapier-bindings.md) for rigid mechanics.

## The three decisions to resolve early

### 1. Which pieces need independent motion?

A partition is a set of material identities and coverage. Two stocks may reuse the same partition. An addressable live member always belongs to a particular stock. A supported remainder can have many separately addressable faces sharing motion. Releasing a subset changes the supported mass, centre and inertia. Every released centre inherits the support's point velocity before any authored kick. An unrelated retessellation, camera edit or color change leaves that mechanical state alone. Distinguish sleeping bodies, supported members, moving bodies and visible remnants. Choose storage after measuring the cost of changing just the active subset.

A headless author can check the accounting. For a body moving at (3, −2) m/s and spinning at 2 rad/s, a point 0.5 m to the right moves at (3, −1) m/s. Giving every child the centre velocity loses that difference. On a separate 2 kg piece of inertia 1 kg·m², a rightward 2 N·s impulse 0.25 m above its centre adds 1 m/s and −0.5 rad/s. Move the application to the centre. Only the angular change disappears. Vary an opposing couple to change spin independently. Account for the support reaction or identify the external source.

### 2. What makes a catch real?

Separate a measured crossing, a claim and a mechanical transfer. The [existing reception path](../../packages/motion-v2/src/reception.ts) covers translating axis-aligned cases. The added proof uses moving off-centre marks with relative orientation and approach velocity at the same instant. If both endpoints miss but the sweep crosses the capture band, endpoint distance is insufficient. Rotate only the receiving mark so the alignment is outside the author's limit. The geometric observation remains available. The attachment must fail.

Use one numerical owner for the coupled bodies. Resolve compatible simultaneous arrivals from a common state. For separated events, evolve to the earlier catch and reassess the later forecast under the new motion. If a blocker prevents the crossing, the claim cannot create a receipt. Keep changes to other bodies in that owner's interval subject to the same acceptance. Expose any restrictions on supported trajectories at admission.

A distinguishing simultaneous trial uses a freely moving receiver at rest, centre at the origin, mass 2 kg and central inertia 2 kg·m². At one instant two aligned, non-spinning weights dock at x = −2 and +1 m on y = 0. Their masses are 1 and 2 kg, central inertias .25 and .75 kg·m² and vertical velocities +2 and −1 m/s. With no external impulse, one rigid result has mass 5 kg, centre at the origin, zero linear momentum, angular momentum −6 kg·m²/s and inertia 9 kg·m². Its spin is −2/3 rad/s. A subsequent +5 N·s at its centre adds +1 m/s without changing spin. Reverse the submission order. A design that only matches final position or total linear momentum can still fail both angular checks.

### 3. Which facts can start other work?

An author chooses the event, the group of live identities and a threshold. Start a delay from the accepted crossing of that threshold even when later starters overtake earlier ones. A rejected attempt spends nothing. Multiple records for one member do not advance the same milestone twice. A replacement with the same label is a different life. A source-local reveal, mechanical clearance, actual attachment and readable content can all finish at different times.

For a delay from a physical event, use the time of the accepted occurrence. Acceptance authorizes the action. Choose the first grid boundary at or after the event plus the delay, never earlier than publication. A 10 ms grid, a crossing at 11 ms committed at 20 ms, and a 12 ms delay give 30 ms. A veto schedules nothing. If the corrected run crosses at 19 ms, only the 40 ms activation survives. A host call advancing through 50 ms must agree with stepping each interval. A response needed within the original interval belongs in the coupled computation.

A declared order holds a ready successor behind its predecessor. Preserve the remaining spacing when an obstruction clears. Independent work can proceed. Swapping a readability dependency for a seating dependency changes the handoff. Adding an overlay alone cannot. A curve over four members samples the second at 1/3. A curve over the three intervening gaps samples the second at 1/2. Evaluate each in its own domain and accumulate durations before choosing scheduled boundaries.

## Work in dependency order

Each row is a Lit child under `candybar-shatter-engine-pcym`. Sibling rank gives implementation order. The final column names the additional proof over the prerequisite. The library is the deliverable throughout.

| Step | Child | Native capability | Distinguishing use |
| --- | --- | --- | --- |
| S01 | .7qw | Moving surface samples | An obliquely cut, perforated map retains a source reading through a turn and a second cut. |
| S02 | .xan | Incremental physical separation | Release one member and later another. Measure the actual inertia of what remains. |
| S03 | .xf9 | Distributed load and recoil | Control throw and tumble separately on an unequal group, including an anchored source. |
| S04 | .ycl | Coupled flight, interaction and rest | Resolve authored neighbor loads and real glancing contact once. An afterimage can outlive the body. |
| S05 | .2uj | Bulk work proportional to activity | Change the dormant tail without another full evolution or recovery pass. |
| S06 | .qoy | Swept compatibility and multi-piece capture | Independently test the rotating gauge and simultaneous or successive dockings. |
| S07 | .7js | Group milestones and conditional order | A loader starts from actual progress. Obstruction holds only declared dependents. |
| S08 | .bmv | Curves over different domains | Vary local intensity independently of the spacing between starts. |
| S09 | .1hs | Animated material fields | A sweep, reveal or dissolve follows a moving surface, including holes and soft edges. |
| S10 | .7c7 | Redirect a partially assembled group | Preserve actual transfers and free momentum across destinations of different sizes. |
| S11 | .1g2 | Event-driven light, emission and trails | An apparent glow and a real light give different readings. A burst inherits point velocity once. |
| S12 | .xui | Live and captured attributes | Ink changes on the supported parts. Departing samples retain the accepted value. |
| S13 | .5cg | Continuous presentation and branchable history | Cross a cut, capture or display loss without invented intermediate pieces or duplicate cues. |
| S14 | .3lh | Typed selection of mixed operations | Change one member's behavior without a global effect registry or unrelated provider. |
| S15 | .7f6 | Measured capacity and response | Attribute the cost of full-quality interaction and recovery under sustained coupled load. |
| S16 | .fqq | Independent installed compositions | Build a playable shatter and reassembly scene and an unrelated working consumer. |

## Existing work to build on

- **Available now.** Use placed regions, correspondence, supported cuts, measured material fronts, world acceptance, flight, contact reports, claims, retained display, displayed input and light sampling through the [public package](../../packages/motion-v2/README.md). A passing example for one primitive establishes only that primitive.
- **[Break Room](MVP-FRACTURE.md)** (`candybar-break-room-4tjb`) owns site partitions, independent meshes and corner transfer, departure reaction, persistent claims, group completion and basic interruption. Its moved .gbz, .ni0 and .h15 keep the `candybar-motion-assemblies-gdu0` prefix. The additional work here concerns arbitrary selected subsets, multiple rotating arrivals, event thresholds and changes between unequal layouts.
- **[Impact Lab](IMPACT-LAB.md)** (`candybar-impact-lab-81wd`) owns general emission and particle operations. Use its moving emission and lifetime results in S11. S04 still needs actual orientation, inertia and contact for a shaped member. It can share an established pair selection or load operation when that contract fits.
- **[Whole Bar](MVP-CANDYBAR.md)** (`candybar-whole-bar-g58j`) owns the general curve, trail, cue, seek and quiet presentation prerequisites. Compose those results here with changing topology and live effects. The product's integrations, content, controls and compatibility tests stay in their existing tickets. No product delivery blocks this library on its own eventual consumer.

Lit records the specific cross-epic inputs. Verify their installed results before each consumer. Leave existing epic approvals, ordering and the production application unchanged.

## Current public boundary

This strict ES2022 author runs against `@promptctl/candymotion` installed from `c0ac4cb349be7ceec1b71880f6b1bebdfb4e822f`. It needs neither a world nor a canvas.

```ts
import { Region, area, cut, dividePlate, mapCut } from "@promptctl/candymotion"

const stock = Symbol(), display = Symbol()
const at = (x: number, y: number) => ({ frame: stock, x, y } as const)
const pane = new Region(stock, [[at(0,0), at(4,0), at(4,2), at(0,2)]])
const face = { representation: stock, domain: "face", id: Symbol() } as const

export const readings = [2, 5].map(x => {
  const parts = cut(pane, at(x,0), at(x,2))
  const paint = mapCut(face, display, parts)
  const mark = paint.survivors({ face, local: at(2,1) })
  const count = parts.length === 1 ? 1 : dividePlate(pane, at(x,0), at(x,2)).parts.length
  return { areas: parts.map(part => area(part.region)), mark: mark.kind, count }
})

if (false) {
  // @ts-expect-error a display coordinate cannot address the source face
  cut(pane, { frame: display, x: 2, y: 0 }, at(2,2))
  // @ts-expect-error the corner domain cannot supply a face
  mapCut({ ...face, domain: "corner" }, display, [])
}
```

The centre cut yields areas 4 and 4 and a shared mark. The outside cut retains one area-8 region and a unique mark. Forcing the outside cut through the mechanical division operation refuses. Both invalid typed calls fail when the directives are removed. This establishes a usable source correspondence. S01 follows that correspondence through a transformed, resampled surface. S02 changes its live mechanical ownership.

## Test the composed result

**Run a single continuing world.** Release unequal portions, turn the target, admit a subset, obstruct another seat, then change the destination. Let already detached material keep moving. Explicitly supply or remove material across differing layouts. Check total mass, momentum including external exchanges, actual live identities and the topology behind every visible change. Reusing a name or a drawing slot conveys no live authority.

**Challenge atomicity.** Refuse an incompatible input before any native work. Independently veto after prepared catches and an emission. With a 10 ms test grid and 25 ms supplied at 1×, let the first interval succeed and the second fail. Retain the first interval, one owed interval and 5 ms remainder. The rejected attempt yields no usable child, light, cue, seat or transfer. Move the destination in an accepted edit, retry with zero additional time, and compare the continuation with a clean branch receiving that same edit. A historical reader cannot change a proposed solve. Same-interval effects use declared causal inputs before publication.

**Change how the result is observed.** Compare the same authored inputs with no view, two views at different exposures, late attachment, irregular presentation, a rate change, discarded output and shared device loss. Compare accepted decisions and physical invariants at equal simulation instants. Project only within continuous accepted lifetimes. Check trails at equal presentation time and release resources at actual last use. Removing a display cannot change physical demand.

**Measure before optimizing.** At S05 run an early scale trial. Hold active members fixed while doubling resting geometry, then vary the active fraction and contact density separately. Count visits, transforms, prepared and restored bytes, native work, proposed and accepted transfers, uploads and presentations. Distinguish visible faces, supported shares, awake bodies, emitters and recorded history. Change storage layout while an input is pending and reuse the vacated slot. Show the input reaches its original lifetime exactly once. Use the shared dense workload in [MVP-FRACTURE](MVP-FRACTURE.md) for reproducible sizing. Match load by actual awake members, interactions and rendered coverage. Vary partition and motion independently of those benchmarks. Resolve measured bottlenecks without silently dropping physical interactions.

**Verify sustained performance.** S15 declares representative active and dense workloads, including lighting, before measuring. Use the [MVP visible protocol](MVP.md#visible-performance), with the reference 120 Hz machine, calibrated fixed-rate control, five-minute active sequences, at least 200 inputs per workload and matched accepted, projected and displayed stamps. Require at least 60 meaningful presentations per rolling active second at 1×, p95 and p99 gaps ≤16.67 ms, worst ≤25 ms, and p95/p99 input-to-visible ≤33.34/50 ms. Apply the full pacing, memory and acceptance limits in that protocol. Separate feedback from first eligible physical consequence under slow playback. Report actual scaling limits. After all activity ends, retained evidence costs no periodic solve or draw. These are acceptance targets.

## Release proof

Install the package tarball and its supported peers outside the workspace. Remove application implementations and private imports from the dependency graph. One author makes a printed object burst and gathers the pieces into a moving target. Let a visitor change the impulse, interrupt the gathering motion, then change the surface treatment without changing the forces. Use the shared design kit for the controls. Publish the actual library composition as readable example code.

Another author builds a sorting rail using unequal weights, different data storage and a different order condition. Run it with no theme or display. It must be able to use the same operations independently of the Shatter application. Changing the approach angle alone must be able to change what the rail receives. Keep these independent checks in the installed suite.

Follow [EVOLUTION](EVOLUTION.md) for each child. Require independent plan review, a working revision and two fresh consistency passes per behavior, independent candidate review, CI, exact reviewed delivery and installed verification. Publish the single integrated Shatter example on GitHub Pages. Check it from the guide in preview and production, verify the deployed revision and exercise actual changed outcomes at two viewport sizes. Record evidence on the owner and epic. Keep implementation held pending approval of this proposal.
