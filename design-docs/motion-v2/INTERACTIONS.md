# A plate on a moving arm

**Second tranche proposal for Brandon’s review** · [Twelve selected capabilities](application/discovery/PRIORITIES.md) · [Product comparisons](application/comparison/README.md) · [First tranche](CAPABILITIES.md)

A developer hangs a marked plate from a moving arm, strikes it and changes how it is held. One bridge across the plate fails. The mark keeps moving with the whole plate. The other bridge fails. The marked half goes free, carrying its own motion. Grains launched from the moving mark encounter another population in a finite gust. A lamp moving with the arm sweeps across stationary probes.

The author can see the run, close the last view through separation, and reopen it to the current state. A second author can measure the plate, query connectivity, advance grains or sample the field without a window. **The review decision is whether these are the right physical promises and tests.** The implementation names in the authoring checks are illustrative.

## What the backlog delivers

Lit epic `candybar-motion-interactions-j9av` follows the [v2 foundation](FOUNDATION-REVIEW.md) and [the delivered plate study](../../packages/motion-v2/README.md). Run `lit show candybar-motion-interactions-j9av` for the approval gate and `lit show candybar-motion-interactions-j9av.32g --field plan` for a complete ticket. The first twelve children each own one observable capability. The last child belongs to an independent consumer.

| Order | Ticket | Author’s outcome | Independent challenge and invariant |
| --- | --- | --- | --- |
| 1 | `.bwv` | Strike two free bodies joined rigidly in our Rapier fork. Watch them move. | Hang a sign on a fixed support. Reverse admission order. Both local frames hold. |
| 2 | `.8fx` | Let the same plate swing around the shared corner. | Rotate the entire trial. The pin follows the carriage, the relative angle changes. |
| 3 | `.r95` | Release the joint in flight. | Release one of two sleeping signs. Preserve the other sign, both surviving identities and pending loads. |
| 4 | `.nth` | Identify the connected material with two independent bridges. | A three-region chain still touches after a break. Only the named edges determine connectivity. |
| 5 | `.d1i` | Fail a bond under a prescribed pull while another holds. | Fire two opposing jets on a mechanical star. Even with balanced thrust, the selected actuator can open its seam. |
| 6 | `.32g` | Replace one spinning carrier with independently moving pieces. | An unequal beam, a held remap and an impact on the retiring body test motion, authority and lineage. |
| 7 | `.0cu` | Admit and retire individual grains under a bulk owner. | Move real rows with an input pending. Another provider can reuse the same local numbers. |
| 8 | `.vtv` | Launch and advance each grain. | Launch from a turning point. Retire its neighbour. Match the isolated survivor. |
| 9 | `.nqo` | Apply one signed exchange per eligible pair. | Reverse storage and crowd a cell. Keep the complete set of pairs and each amount. |
| 10 | `.q8v` | Carry a directional source off the arm’s centre. | Substitute a supplied pose and translate the experiment. The same probes exchange illumination. |
| 11 | `.a5q` | Attenuate light and independently bound a fan. | Move the source instead of the probe. Enter, leave and return without stale forces. |
| 12 | `.cum` | Combine compatible sources at one point and time. | Remove either cancelling source, then align both. Equal weights give different results under addition and averaging. |
| 13 | `.pc3` | Run the whole trace from the installed public package. | Substitute stock, particle layout and field independently. Physical history is invariant to view count and playback. |

**Why this order.** Begin at the riskiest integration boundary with two real bodies. A pin changes one freedom and release changes their relationship. Connectivity can be measured on values alone. The failure rule uses both the mechanical release and material paths. Separation then has a known reason to change membership. Population membership precedes flight and pair interactions. Field queries can start with fixed data and reuse the earlier arm and grains for live checks. The single delivery lane orders reviews. It creates no requirement for an isolated field or particle author to load Rapier.

## Proposed decisions

| Author | Smallest required input and result | What the author can omit |
| --- | --- | --- |
| Connection | Two live bodies of one mechanical owner, local anchors, the relative freedoms and any reference orientation. A separately addressable relationship. | Native handles, the picture and the joint’s failure rule |
| Material | Surviving regions, bond identities and endpoints, mass distribution, correspondence and the policy for an ambiguous attachment. Connected components can be computed directly. | A particular solver and a copy of the artwork |
| Failure calculation | The signed load on the identified path, units, instant or interval and the authored predicate. A proposed change identifying the failed connection. | Net force on the body, rendering and a general damage history |
| Rigid integration | Owns the connected solve, retained history and final covered states. Supplies available solved observations. | Particle storage and any opinion about which bridge should fail |
| Population | Bulk access to the selected positions, velocities and required masses, independent member lifetimes and a path for accepted changes. | A world object per grain, a display style and a permanently live emitter |
| Interaction | One configuration at a declared time, compatible targets and the rule for each eligible pair. Both signed effects or one already integrated exchange. | A particular search structure, storage order and callbacks into another solver |
| Source and sampler | A domain, frame, quantity, explicit instant where needed and boundary meaning. Each consumer selects the facts it reads. | Feedback authority for a prescribed field, a recipient for a pure probe and any camera |
| Host and views | Host owns elapsed time and inputs. Each view owns its projection and visual work from a stamped accepted reading. | A draw callback for simulation, native state and access to another reader’s cursor |

Keep [v2 participation](PARTICIPATION.md), the [world model](MODEL.md) and the existing clock, membership, ordering, observation and transfer machinery. The pinned fork already declares fixed and revolute impulse joints, angular initial conditions and point velocity. Follow the [binding guide](../motion/rapier-bindings.md) for a demonstrated gap. Expose only an existing upstream operation through JavaScript. Stop any binding work if that operation is missing. The implementation starts from the delivered v2 package and new work written from scratch. The rejected architecture, APIs, physical models and copies of prior applications or effects supply no design input.

## Connections on the fork

**Joining live bodies (.bwv).** Advance a free carriage, plate and counterweight before either link exists. A second author attaches the plate using only live endpoints and local frames. Another author mounts the counterweight on that moving carriage. Address each connection by its own lifetime. Refuse an invalid replacement of the first link while the second has a pending input. In .r95 release the first link and later admit a replacement. Compare the surviving link’s identity, one application of its input, subsequent motion, contacts and sleep to the same edits without a preceding refusal. A stale command to the old link must reach neither replacement nor neighbour.

Both authors submit to the numerical owner already responsible for these bodies. Two active integrations can share a CandyMotion world without sharing a solve. In the absence of a declared common solve or handoff, reject a link between their bodies **before either native world is copied or changed**. Test a mismatched pair with equal local names, and a valid link after that refusal. Count native calls on each side.

**Shared support control.** On the pinned fork at 10 ms with 16 iterations and zero gravity, three 1 kg squares at x = −2, 0 and 2 m travel at +1 m/s. Admit the two fixed links in either order on the moving middle square, with midpoint anchors. A +3 N s impulse there brings each speed to 2 m/s within 0.0001 m/s. Queue +12 N on one outer square and disconnect the other. After one interval the attached pair reach 2.06 m/s within the same bound and the free square keeps its release speed. We observed this directly on the fork in both orders, including after restoring a snapshot. Check admission and refusal through the public package.

[Comparison 1–3](application/comparison/CONNECTIONS.md) shows why looking at centres alone is misleading. Start two unit-density 1 m squares at (−0.5, −0.5) and (0.5, 0.5) m, no initial motion, zero gravity and pair contacts disabled while joined. Put their local anchors at (+0.5,+0.5) and (−0.5,−0.5) m respectively. Apply +2 N s along Y at world (1,0.5) on the second. Use positive counterclockwise rotation.

| Ideal immediately after the impulse | Fixed | Pin |
| --- | --- | --- |
| Centre velocities in m/s | (0.75,0.25) and (−0.75,1.75) | Same |
| Spins in rad/s | +1.5 and +1.5 | −1.5 and +4.5 |
| Shared point velocity in m/s | (0,1) | (1.5,−0.5) |

**Direct fork experiment.** I ran `@promptctl/rapier2d-compat@0.21.0-promptctl.10` with 16 solver iterations, default remaining numerical settings, two dynamic cuboids, `JointData.fixed` or `JointData.revolute` and `applyImpulseAtPoint`. These measurements precede any new CandyMotion integration.

| Joint / step | First step spins in rad/s | Maximum anchor gap in 100 ms | Relative angle at 100 ms |
| --- | --- | --- | --- |
| Fixed / 10 ms | 1.499992, 1.499992 | 0.77 μm | 0 |
| Pin / 10 ms | −1.494416, 4.496120 | 3.14 μm | 0.57104 rad |
| Pin / 1 ms | −1.499944, 4.499961 | 0.16 μm | 0.57126 rad |

The pinned first body’s Y speed after a 10 ms step was 0.30318 m/s. At 1 ms it was 0.25528. The joint has moved during that time. At 10 ms I propose a peak gap below 0.1 mm, first-step spins within 0.01 rad/s of the ideal, fixed relative angle error below 0.001 rad in magnitude and a pin angle between 0.55 and 0.59 rad after 100 ms. Require smaller first velocity error at 1 ms. These fixture checks leave ample separation from the wrong joint. Before each other numerical trial state units, native settings, reference and error bound. A world pin fails the moving-anchor check.

I also restored the native snapshot and observed the disabled pair-contact flag on the restored joint. Removing the joint on the original world with wake enabled preserved both bodies’ immediate linear and angular velocities. The integration must still prove recovery before any output is staged and after a later refusal. Re-enable ordinary pair contact after the last suppressing connection leaves. Compare velocities **at release**, then measure any subsequent collision separately. From a shared 4 m/s translation, a later −2 N s impulse on the 1 kg carriage alone leaves speeds 2 and 4 m/s.

**Nonzero reference.** Keep the bracket at (0,1) m and place a 1 kg sign at (0.5,0.5) m turned +π/2, with the same +Y strike. Use local anchors (0,0) and (0.5,0.5) m. Under gravity (0,−10) m/s² on the fork at 10 ms, I measured a peak error of 4.4 × 10⁻⁸ rad from the quarter turn and a gap of 3.1 × 10⁻⁸ m over ten steps. Restoring a pre-strike snapshot and repeating gave the same result. Setting both reference angles to zero instead lost the entire quarter turn. The integrated trial must retain the shared point and the nonzero reference through a refused step and retry.

**Release (.r95).** Overlap two colliders and give their pair two links. Suppress contact on just one, reverse creation order, then suppress it on both. Remove each link in turn. Only removing the last suppressing link restores ordinary pair contact. Keep a third collider eligible. Resolve each surviving joint in the active native world after recovery. A wrapper from the discarded world is unusable. In a gravity-only trial disconnect a sleeping sign from a fixed bracket. Its velocity stays zero at release. Schedule the next solve even if the native active set is still empty. After 10 ms at −10 m/s² expect about −0.1 m/s. A refused disconnect schedules nothing.

## Failure is observable before separation

[Comparison 4–6](application/comparison/FRACTURE.md) distinguishes the author’s rule from solver impulses and cluster strain. Use the first tranche’s 4 × 4 m plate with a centred 2 × 2 m hole. Precompute the two regions from the cut at x = 2. Leave the material joined by two named bridges over the separate seam intervals. Upper then lower or lower then upper gives 2 → 1 → 0 live bonds and 1 → 1 → 2 connected components. Start with **one** mechanical carrier. The first failure changes connectivity evidence while the carrier and both material regions survive. Apply a fresh pull at the far half to check the surviving load path.

An authored pull names the exact connection and supplies signed axial force. The same accepted input explains its mechanical contribution and the failure decision. Break under tension strictly above 10 N. Test +9, +10, +12 and −12 N independently at 10 and 5 ms. Only +12 breaks the connection. A different balancing load can leave zero net force. The selected pull is still +12 N. A prescribed disconnect produces no overload event. This is an applied-load rule. It makes no claim that the fork exposes a general signed reaction for every constraint.

### .d1i · Burst a neon star into two comets

Two halves of a luminous star meet along a vertical seam. Fire a cyan jet on the left and an amber jet on the right. As the seam flashes open, both halves still have the same velocity. On the next beat a pair of outward impulses sends them across the display. Leave a short trail on each in one view. Hide both trails in another. A premature opening draws two paths a tick too soon.

Use two 1 kg halves at rest. Apply −8 N on the left and +12 N on the right through their centres for 10 ms. The seam holds through the solve. Net force is +4 N on 2 kg, so both halves gain +0.02 m/s. The ideal joint reaction is 10 N, right at the limit. Only the right actuator’s **applied** +12 N exceeds it. Balance the jets at ±12 N to open the seam with zero net force. Turn the selected force perpendicular to its axis to test zero tension. On the sheet, the same rule tests the pull applied at a particular bridge. One rigid carrier cannot measure the separate internal tensions in its bridges.

**Owner boundary.** A separate consequence writing the advancing assembly meets the [competing-writer check](../../packages/motion-v2/src/writes.ts). Keep that refusal. An ordinary [membership edit](../../packages/motion-v2/src/rigid.ts) copies the [last accepted state](../../packages/motion-v2/src/recovery.ts). That copy would discard this step. The failure author supplies a decision about the named link. Only the mechanical owner applies it to the provisional **evolved** state before returning its single proposed result. It keeps the just-completed solve’s participants and receipts while publishing the survivors for the next interval.

Refuse once immediately after native advancement and once after staging removal, with an accepted prefix. Keep the old joint, its contact policy, poses, both pending inputs, unused time and prior facts. Retry at zero elapsed time. Accept one revision with one application of each load, one failure naming the historical seam and both evolved halves now free. Then apply −2 and +2 N s to the left and right halves respectively. Compare with an uninterrupted control and retain the negative test for a second writer.

**Direct fork control.** Use the pinned fork with 16 solver iterations, zero gravity and two unit squares centred at x = ±0.5 m joined at the origin. Suppress pair contact. After one quiet interval apply the jets, clear the forces and open the seam. The outward impulses follow on the next interval. We measured these signed X velocities in m/s, rounded to two decimal places.

| Trial | After the jets, left / right | After the burst, left / right |
| --- | --- | --- |
| 10 ms | +0.02 / +0.02 | −1.98 / +2.02 |
| 5 ms | +0.01 / +0.01 | −1.99 / +2.01 |
| Open before the jets at 10 ms | −0.08 / +0.12 | −2.08 / +2.12 |
| Open on a pre-step copy at 10 ms | 0 / 0 | −2.00 / +2.00 |
| Retain the joint at 10 ms | +0.02 / +0.02 | +0.02 / +0.02 |

Restoring the pre-load snapshot recovered the joint and its contact flag. Retry matched 128 further steps at both step sizes. These direct native results establish the predictions. The integration must still prove atomic publication.

### Extending the same result to a split in .32g

1. Resolve active endpoints, loads and required consumers at the accepted start. A release requested at this boundary takes effect before the next solve. A connection failing under this interval’s load participates through the interval.
2. The owner retains exactly the members entering this solve after start-boundary edits. Keep the named input before reduction loses attribution. Advance once and evaluate failure with the actual end motion and contact evidence available. Only actual participants can explain an exchange.
3. For a last failure, derive successor states from the evolved carrier. Account for material, mass and momentum. Resolve all required anchors, pending input and recipients. A shared point requires a declared choice or release. Missing required coverage refuses. A changed source invalidates a stale partition even if its area matches.
4. Accept the new topology, histories, retained failure and transfer evidence at the same end tick. Required live uses and fresh commands resolve against the final membership. Each child first advances in the following interval. Fail both bridges together in a separate trial. Keep both failure identities and distribute the material once. On failure publish none of this interval, preserve prior accepted work and intervening independent edits, and unwind staged resources. A retry consumes the retained inputs once.

**The hard case.** A real impact and a last failure occur together. An exchange belongs to the old body covered during the solve. A fresh command can address only a surviving or newly admitted body. Try attributing that collision to a genuine new child, then to a fabricated identity. Refuse both. The child exists at publication but never took part in the solve. After acceptance reject a new command to the retired body. In a free trial push the right half outward through its centre, away from the other half, and compare the untouched left trajectory against a control. The current [assembly](../../packages/motion-v2/src/rigid.ts) admits individual edits, the [write path](../../packages/motion-v2/src/writes.ts) prevents competing writers and [exchange checks](../../packages/motion-v2/src/dependencies.ts) use the prepared membership. Test this case before choosing the minimum change. One owner prepares the final roster from the actual step. A later observer edit would expose an intermediate state. Copying the previous accepted world would erase the very impact at issue.

### Independent motion prediction

For the free split, arrange the following **end state** in axes aligned with the plate. Account separately for the forces that produced it. At density 1 kg/m² the carrier has mass 12 kg, central inertia 40 kg·m², centre velocity (2,0) m/s and spin 6/7 rad/s. With no extra separation impulse, each 6 kg half keeps that spin. Add the point velocity from its world offset to the centre translation exactly once.

| Reading | Upright | Plate rotated +π/2, same translation |
| --- | --- | --- |
| Left and right centre velocities, m/s | (2,−1) and (2,+1) | (3,0) and (1,0) |
| Mark at source (3.5,2), m/s | (2,9/7) | (5/7,0) |
| Total momentum, kg·m/s | (24,0) | (24,0) |
| Angular momentum about the old centre, kg·m²/s | 240/7 | 240/7 |

Each central inertia is 71/6 kg·m². The centres’ ±7/6 m offsets contribute **14 kg·m²/s** of orbital angular momentum. Copying the parent velocity to both halves loses all 14 while preserving linear momentum. The mark’s lever changes from 3/2 to 1/3 m on the right. Rotate the offsets too. Preserve its actual ink and assign a new mechanical identity to each half. Remap a surviving pin through the same correspondence, with the held case accounting for its external reaction separately. A body on an independent support keeps its own history and pending input.

## Populations with independent lifetimes

[Comparison 7–9](application/comparison/PARTICLES.md) gives three ways to get a convincing but incorrect result. Trace the live member, both absolute trajectories and the actual exchanges.

- **Reusing a row.** Emit three grains. Withdraw the emitter. Keep a capture of the last at x = 3 m and queue a +2 m displacement for it. Remove the middle member, move the last row into its place and fill the vacated row with a replacement. In a second population restart numbering at zero. A stale edit reaches nobody. Only that member reaches 5 m and stays there through the next tick. A duplicate would reach 7 m. An independently held reading still reports 3 through disposal.
- **Omitting the acceleration.** Launch at 1 and 3 m/s along X from the origin with zero vertical speed. For constant acceleration −2 m/s² along Y use the exact interval displacement `v Δt + a Δt² / 2` and velocity change `a Δt` in this fixture. After 1 s at 250 or 125 ms steps, expect x = 1 and 3 m, y = −1 m and vertical speed −2 m/s. A velocity-first Euler trial at 250 ms gives −1.25 m. Compare to a survivor after compaction and a true flight from a moving emitter. The integrator owns the rule.
- **Missing or doubling a pair.** Use strict distance below 1 m between A and B, with 1 kg A at 0, 2 kg B at 0.5 m and a distant grain at 3 m. The authored one-shot rule delivers +0.6 N s along world X to A and the opposite to B. Expect +0.6 and −0.3 m/s from rest and one shared exchange. Add another B at −0.5 m. Expect +1.2, −0.3, −0.3 and two records. Include a tie, a distinct coincident member, an exact boundary and more than ten partners. Within one population four mutually reachable grains give six unordered pairs. Compare against exhaustive enumeration on small data. Decide every pair from one configuration, then apply both effects once. A receiver refusal preserves both states. Report an already integrated exchange without feeding it back.

**Two independent owners (.nqo).** For the first pair apply the pulse at interval start. Use the [existing two-ended transfer](../../packages/motion-v2/example/solar-loads.ts) between authors with different packed layouts and separate numerical histories. Both integrations consume the signed input before drifting. At 0.1 s require x = 0.06 and 0.47 m, as well as the velocities. A host that corrects velocities after flight would leave x = 0 and 0.5. Refuse the second side after the first evolves, then separately refuse a later output. Retry with zero elapsed time. Preserve both old trajectories and the pending pulse until one successful exchange. For a genuinely coupled solver the alternative is one owner advancing both covered states and reporting the already solved exchange. Keep that evidence out of both inboxes.

**Clocked birth (.vtv).** Schedule one external supply for an interval ending at tick 4. With 100 ms steps, arm it at 3. In [3,4] the existing population advances its old rows and takes the mark’s **current solved** position and point velocity at 4, plus the specified relative launch velocity expressed in world axes. Accept the birth, one supply receipt and the old rows’ motion together. The newborn has zero elapsed flight. Remove the emitter. Both rows fly over [4,5]. Refuse admission late, keep only the old rows at 3 and retry the owed interval once. A separate alarm delivered after tick 4 cannot establish simultaneous acceptance.

**Public-package timing control.** A headless experiment used the shipped `current` reading, a scheduled input, a contributor and an already advancing receiver with ordinary arrays. A 1 kg square moves at 2 m/s along +X from the origin and spins at 3 rad/s, with a mark at local (0.25,0) m. Add 1 m/s along world +X at launch. At tick 4 the fork gave position (0.891112,0.232806) m and launch velocity (2.301582,0.273335) m/s. Reading the previous pose gave (0.755732,0.195570) m. Using the centre speed gave (3,0) m/s. At tick 5 with vertical acceleration −2 m/s² the new position was (1.121270,0.250140) m. A late refusal followed by zero elapsed time matched the clean trial. Use the actual measured pose for the independent point calculation. The planned packed providers must still demonstrate individual lifetimes and compaction.

## A field is useful before anything responds

[Comparison 10–12](application/comparison/FIELDS.md) separates an authored value from the response it causes. Make queries on values, then bind the same laws to selected live inputs. Declare when a time change matters. A steady source needs no polling. An authored gust must end at its specified time even for a co-moving grain whose velocity stayed constant.

| Experiment | Prediction | Control |
| --- | --- | --- |
| Pivot (2,1) m, tip 1 m along +X, rotate by π/2. Probe (4,1), (5,1), (2,3), (2,4) m. Dot product with normalized displacement must exceed 0.9. | Tip moves (3,1)→(2,2) m. Probe masks 1100→0011, then 1100 on return. | At (4,1.75) initially the dot is 0.8 from the tip and about 0.936 from the pivot. Expect outside. Translate the trial and turn only the drawing separately. Distinguish parallel and radial directions just inside the cone. |
| Normal receiver, ideal unobstructed point lamp of 1 W/sr | 1 and 0.25 W/m² at 1 and 2 m. Double intensity and both double. | Resolve the singular origin explicitly. A shifted inverse square gives the wrong ratio. Test the pressure consumer without looking at pixels. |
| Finite parallel fan in the same cone, strictly below 1.5 m | At 1.25, 1.50, 1.75 and 1.25 m presence is 1, 0, 0, 1. Another probe at 1 m stays inside. | Move the fan past a moving recipient. Outside means no delivery. A present zero wind speed can still brake it. |
| Prescribed accelerations +2 and −2 m/s² at one point and tick | Both give a present zero. Removing one restores the other. Removing both leaves no contributors. Aligned +2 and +2 give +4. | Combine (2,0) and (0,2) to get (2,2), then rotate both by +π/2 to get (−2,2). A 1/1024 m/s² residual survives reversal. Equal-resistance winds at 2 m/s have target speed 2, with doubled resistance. Addition belongs to the selected quantity. |

Reject incompatible frames, units or instants before combining values. Refuse a source change and check no extra application or phantom wake. After removing the negative acceleration, the first 100 ms gives a resting grain +0.2 m/s. Withdrawing the remaining source leaves that speed intact. The lamp’s radiometric reading, a prescribed wind and a magnetic vector can share spatial queries. Torque, light transport and retained grips each require a separate physical justification.

## Authoring checks

These are planning examples against the public v2 declarations. The proposed declarations have no implementations. The fixture checks concrete type evidence. A dynamic lookup still has to resolve the actual lifetime, frame and world at use.

```ts
import { pointVelocity } from "@promptctl/candymotion"
import type {
  Point, Quantity, SurfacePoint, Tick, Velocity
} from "@promptctl/candymotion"
import type { BodyId, Pose } from "@promptctl/candymotion/rapier"

// [LAW:types-are-the-program] The selected endpoint fixes the anchor frame.
declare const a: unique symbol, b: unique symbol, ink: unique symbol
declare const left: typeof a & BodyId, right: typeof b & BodyId
declare const tip: Point<{local: typeof left}>
declare function anchor<I extends BodyId>(
  body: I, at: Point<{local: NoInfer<I>}>
): void
anchor(left, tip)
// @ts-expect-error This local mark belongs to the other endpoint.
anchor(right, tip)

// [LAW:types-are-the-program] A common world can contain two different solves.
declare const first: unique symbol, second: unique symbol
type Member<S extends symbol> = {readonly solver: S, readonly body: BodyId}
declare const arm: Member<typeof first>, plate: Member<typeof first>
declare const other: Member<typeof second>
declare function join<S extends symbol>(a: Member<S>, b: Member<NoInfer<S>>): void
join(arm, plate)
// @ts-expect-error The two integrations have no common solve.
join(arm, other)

// [LAW:decomposition] The failure calculation only sees signed tension.
declare const fails: (pull: Quantity<"N">) => boolean
fails({unit: "N", value: 12})
// @ts-expect-error An impulse lacks the force history.
fails({unit: "N s", value: 12})

declare const carrier: Pose, centre: Point<"world">
const launch: Velocity = pointVelocity(carrier, centre)
declare const printed: SurfacePoint<typeof ink>
// @ts-expect-error The material point needs a physical conversion.
pointVelocity(carrier, printed.local)

declare const dust: unique symbol, seed: unique symbol
type Grain<P extends symbol> = {readonly population: P, readonly life: symbol}
declare const d: Grain<typeof dust>, s: Grain<typeof seed>
declare const sampleDust: (who: Grain<typeof dust>, when: Tick) => Velocity
declare const t: Tick
sampleDust(d, t)
// @ts-expect-error A different population can have the same local numbering.
sampleDust(s, t)

// [LAW:composability] The same probe can read a lamp or an acceleration.
type Probe<Q> = (at: Point<"world">, when: Tick) => Q | undefined
type Acceleration = Readonly<{x: Quantity<"m/s²">, y: Quantity<"m/s²">}>
declare const lamp: Probe<Quantity<"W/m²">>
declare const east: Probe<Acceleration>, west: Probe<Acceleration>
declare const add: (a: Probe<Acceleration>, b: Probe<Acceleration>) => Probe<Acceleration>
add(east, west)(centre, t)
// @ts-expect-error The samples represent different quantities.
add(east, lamp)
// @ts-expect-error The measurement needs simulation time.
lamp(centre, {unit:"host ms", value:1000})
```

Extract the block as `author.mts` beside a clean installation of the package and its fork. Run `tsc --strict --noUncheckedIndexedAccess --noImplicitReturns --module NodeNext --target ES2022 --noEmit author.mts`. Remove the seven expected-error lines in a disposable copy. Require seven diagnostics at the intended calls. The current types cannot prove that a dynamically supplied symbol is still admitted. Check a retired and reused body or grain through the public package as well.

## What the independent author demonstrates

Give the author the installed package, fork, contracts, fixture data and predictions. Use one documented launch command with optional views. Keep the controller, physical clock and pending inputs alive through view detachment.

1. Show the two joint trials and burst the neon star. Check the two accepted paths with and without their trails. In the combined run, pivot the lamp with the arm. Hang the plate from a pin on the left region. Apply a signed load to one bridge, show one failure with the plate whole, then exercise the last bridge. Show the right half carrying the mark and the left still held. A separate release drops the left body without a kick.
2. Detach all views before the last failure. Reject its first attempt after the solve. At the unchanged tick preserve the pin, carrier, mark, last accepted failure and all pending work. Change a valid input or resolve the ambiguous pin before zero-elapsed retry so the failed state differs from the retry. Keep the views detached through the scheduled birth below. Reattach to the current picture after the first flight. Retrieve the missed fact once from an independent reader. In a run with a view, force a paint before retry. It must show the last accepted sample.
3. Launch two identifiable populations from the moving mark and an independent source. Use a prescribed emitter with an explicit external supply so the plate keeps its mass. Schedule a birth into an already advancing population using the solved mark at the selected end tick. Repeat the .nqo pulse through two separately authored owners without a per-tick host loop. Remove the emitter, retain both members and carry the grains across the fan boundary. Cancel and restore an acceleration source. Check delivery, a survivor after compaction, then retire the remaining grains through an authored exit with a stated destination or loss.
4. Let the remaining parts settle on real supports. Leave a reading and an unread event live. Fade or cancel a highlight without a native step. After a quiet host gap account for elapsed time, then strike the same sleeping piece. Check the first affected interval and the second rest. Supply a short actual recording and the corresponding stamped headless trace.
5. Repeat with altered stock, a different population layout and another author’s source. Compare identical physical inputs at identical simulation ticks with no view, one view, two independent views and irregular presentation at 1×, 0.045× and a mid-flight rate change. Compare poses, marks, identities, exchanged amounts, event order, rest, wake and real advances. Count draws separately. An appearance edit alone leaves physics unchanged.

## Shared checks and later work

**Recovery.** Refuse the second interval in a grouped advance. Keep the first accepted tick and facts, unspent input, owed time, earlier history and a separately accepted edit. Unwind provisional resources once in reverse order. Compare a retry to an uninterrupted future through a later collision, settlement and wake. If a native instance has irreversibly lost its state, identify the owner and stop. For continuation use fresh bindings under the supported guarantee or identify the limiting participant. Recovery within one live world does not imply a portable native checkpoint.

**Cost.** Record setup, membership changes, steady updates, crossing into rest, quiet skips and recovery separately. Compare 0, 32 and 64 unrelated sleepers, one changed input and two real consumers. For grains use [the measured Shatter populations](application/EVIDENCE.md) of 108 and 216 without drawing. Double distant rows separately from local density. Count index creation and refits, candidate visits, true pairs, reductions, moved rows and bytes, captures and allocations, native steps and restores, requested wakes and evaluations. Compare one quiet tick with 360,000. Include a known scan and an idle poll to demonstrate sensitivity. JS collection counters miss typed-array traversal and native internal work. Display rates give no throughput guarantee for a rigid solve.

**Wider design.** Challenge these choices against [the architecture scenarios](CONFORMANCE.md#the-architecture-checks) before implementation.

| Cases | What could be lost | Check |
| --- | --- | --- |
| 1–4, 14, 26 | Separation of physical work, unfinished goals and appearance | Cancel the cue and inspect the supported plate without a wake. |
| 5–7, 13, 19–22 | Independent laws, media, sources and participants | Replace one provider. Sampling needs no receiver. A requested two-way transfer needs both ends. |
| 8–11, 23–24 | Time and delivery independent of the screen | Change host rate, skip frames and recover a view. Count every occurrence once per surviving cursor. |
| 12, 18, 25 | Preserved commitments across edits and continuation | Maintain live identities through retargeting, rebind saved choices or report a specific unsupported guarantee. |
| 15–17 | Geometry and the previously displayed object | Reverse material order, change live ink and reuse a retired key. Captures survive without authorizing a new target. |

In Welding the printed mark must survive an appearance change. In Machinery the letterpress must unlatch a printing block without adding another impulse. Magnetic Type needs a claim independently of the pull and actual attachment. Dandelion needs the actual velocity of a moving release point. Liquid Glass needs a real boundary and a receiving side for retained material. In the combined application one mechanical owner must account for the shared support even when independently authored operations affect it.

**Later assemblies.** Keep `candybar-motion-assemblies-gdu0` behind these deliveries. Its `.plc` still owns propagation, clearance and support recoil. Its `.9yd` adds a changing, reacting medium and independent outcomes of settlement, exit and collection. After the first drag exchange a 2 kg air cell goes from 4 to 3.9 m/s, giving next impulses +0.35 and −0.19 N s versus +0.36 and −0.18 with prescribed air. Preserve `.ni0` for changing claims, `.i0w` for swept capture and reconnection, `.h15` for group readiness and `.bh4` for the complete release-to-capture consumer. Keep the existing claims mechanism. The WebKit bar remains an independent application.

**Review boundary.** The epic plan pins this document by path and content, the epic and child titles, descriptions and prompts, and all thirteen child plans in delivery order. Brandon’s explicit approval of the current parent revision is required at implementation entry. Later implementation details can be appended under a final `## Implementation notes` heading. They cannot add behaviors or change approved requirements. The independent reviewer checks the complete current plan. A changed promise returns to tranche review. Before code, reconcile each ticket with its predecessors and obtain a fresh independent decision on its actual plan digest. For each named behavior preserve the working result and perform two fresh [whole-application passes](EVOLUTION.md#the-full-pass). Require independent assessment of both comparisons and the proposed commit. Verify the installed consumer, package isolation, root checks, CI and delivered revision before proceeding. Follow [the evidence rules](EVOLUTION.md#lit-evidence) when a public case forces a contract change.
