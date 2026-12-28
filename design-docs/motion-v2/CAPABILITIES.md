# A cut part in motion

**Proposal for Brandon’s review · [CandyMotion v2](README.md) · Lit `candybar-motion-capabilities-0tz4`**

An author cuts a flat part and keeps a mark on it. Another author strikes the mark after moving the part. They should agree on which material survived, even when storage moves. Only the second author needs a physical solver. You can watch the part collide, settle and wake. It remains installed even when the last view closes.

## What Brandon can run and see

**Start with our Rapier fork. The first ticket delivers a runnable view of the supported box.** The box and floor are native cuboids, so they need no planar geometry algorithm. Give the developer a single documented way to open the example. A marked box falls under gravity, hits a visible floor and settles. Its off-centre mark makes rotation visible. Leave the box on screen at rest. A fresh physical strike makes that same box lift and rotate. Provide a host control to strike again. Use the existing recovery fixture and our Rapier fork inside CandyMotion. The early strike can be the fixture’s own accepted input. The later demonstration uses the public point-load capability.

The working view is required evidence. Attaching it to a simulation is optional. A small browser example can draw these shapes directly. Keep the same presenter when the rectangular outline becomes a cut piece, including its open notch and surviving mark.

| Owner | Supplies | Can be removed independently |
| --- | --- | --- |
| Simulation host | Elapsed time and accepted edits, including a strike. Honors the world’s next physical wake. | Run with no display or repaint callback. Keep explicit input available after the last view closes. |
| Mechanical integration | Accepted pose, physical activity and supported impact facts. Owns the Rapier objects. | Omit the integration for pure geometry. Drawing code has no native handle. |
| Presenter | Projects an accepted shape, pose and mark from one revision and tick into a view. Owns drawing resources and pending repaints. | Unsubscribe while falling. The host still advances the same body. Reattach from the current accepted reading. |
| Visual effect | A short highlight with its own presentation time and last repaint. | Cancel the highlight during motion or let it finish while physics sleeps. Neither action edits the world. |

**How to challenge the separation**

1. Watch the fall and first contact in a real window. Force a late refusal after a native step that would visibly change the pose. Observe the display before retry. Only accepted poses may appear, even for a single frame. Check the drawn mark against a projected accepted point. Change an accepted input before retry so the rejected pose differs from both the last accepted one and the retry. A static picture or an event log alone cannot pass.
2. Compare identical physical inputs at identical simulation ticks headlessly, with one view, with two views at different scales and with irregular or missing repaint opportunities. Detach the last view in flight, advance through impact, then reattach. Record the accepted contact while no view exists, before requesting reattachment. On the early box use the accepted motion at the support. On the cut piece use the solved contact evidence. The first new drawing must show the current pose. No replayed impact or duplicate strike. Compare pose, velocities, physical event counts and order, membership, sleep and wake ticks and native advances. Count repaints separately. A passive view can skip drawing intermediate frames.
3. At rest, request a 200 ms presentation-only highlight in one view. Show brightness 1, 0.5 and 0 at 0, 100 and 200 ms of presentation time. Let the last repaint clear it. Expect zero native steps, physical wake requests or membership changes. In a second run cancel it midway and check that this view stops requesting frames for it. A different view and the body remain live. Press **Strike** and verify a new accepted impulse, movement and a second rest. Repeat with no view using the same input.
4. Keep evidence from the actual run. Include a launch command, a short recording of fall, impact, rest and wake, the matching accepted ticks and the result of the no-view comparison. The first recording uses the native box. The final one uses the cut part and the same presenter.

The [presenter and host roles](PARTICIPATION.md#12-presenter) already describe this separation. No display callback steps the solver. A drawing can request another frame without requesting another physical interval.

### Strike after an idle interval

Use the actual **Strike** action at 1× on a 10 ms grid. With no queued work or fractional remainder, let the host receive no callbacks for 850 ms after the body settles. On input, first account for elapsed time under [the clock contract](MODEL.md#clock-and-work). The world skips 85 ticks without a single native advance. Then submit the impulse. If sleep began at tick 407, the first affected interval runs from 492 to 493. A fresh hit cannot change what already happened.

In a timed-world check, reversing the two actions ran 85 extra intervals but still advertised tick 493 as the next wake. Record the start of the first affected interval, native step count and subsequent impact tick. Compare the visible trial to the same physical input after an explicit headless skip. Repeat on the cut part with a rate change and a saved fractional step.

## What needs a decision

The [approved world model](MODEL.md) already defines identity, timing, publication and work. This proposal applies it to the first real geometry operations and our Rapier integration. The [participation contracts](PARTICIPATION.md) continue to govern. The scope proposed here is straight-sided planar material, straight cuts on supplied data, rigid mechanics, contact evidence, rest and a small live view of the accepted results. A cut before installation and the remapping of a logical attachment do not require a physical failure law or a native joint.

| Question | Proposed answer | Case that would give a different answer |
| --- | --- | --- |
| Who owns correspondence? | The conversion that creates new material regions reports inherited, missing, shared and newly exposed locations. Each consumer decides what to do with the answer. | Two faces meet at a seam. Choosing the first face silently changes the attachment when the rows move. |
| At what instant is a load located? | Resolve a body-local point in the accepted starting pose of each intended interval, after edits at that boundary. A world-space point stays fixed. Supply the direction in world axes for these tests. | Move or rotate the body after submitting the load and before the tick. A cached point gives the wrong moment. |
| What survives rejection? | The prior numerical state, unspent inputs and pending work, including the history that decides future rest. Preserve any independently accepted edit. | A body can have the right pose and velocity and still sleep dozens of ticks late. |
| Who owns a pending input? | Keep each accepted input attributable to its intended lifetime. An edit that cannot preserve a survivor’s pending input must fail intact. Explicitly withdrawing the input’s own receiver still cancels its pending work under the existing contract. | Replacing A changes the group that advances B. B’s impulse vanishes if that change silently retires B’s receiver too. |
| What makes an impulse observable? | Report an exchange only for the interval whose solve supplied it, once. A retained reading keeps its original instant. | A supported pair sleeps while a third body moves. Re-reading the last nonzero manifold must leave the current transfer count at zero for that pair. |

## Removing the view and removing the floor

After a quiet interval, close a view. The box stays asleep on its support. In a separate trial, with every view already closed, withdraw or lower the physical support. The affected solve must run the next interval. Reject that same edit and no wake is due. A distant box on its own floor stays asleep in all cases.

**Direct fork check.** Use 10 ms steps, gravity (0,−10) m/s², unit density and two boxes with half-extents (1,0.5) m starting at y = 2 m. Place the centres at x = 0 and 20 m. Each floor has half-extents (6,0.25) m at y = −0.25 m. Both boxes slept at tick 114. After removing the first support, or lowering it to y = −4 m, the box still reported asleep and the active iterator counted zero. One step gave vertical velocity −0.1 m/s. After twelve steps its height fell from 0.49988 to 0.42638 m. The second box stayed asleep. The unchanged control held its height. Even an upward impulse woke the body before the active iterator reflected it.

After a late refusal, leave all views detached and strike only the distant box in the same integration. Compare twelve intervals with a control in which nobody tried to change the floor. The first box must remain supported and asleep at the same height. A leaked floor removal or displacement would pass the immediate checks and make it fall on the next native step.

An accepted edit can require physical work before native activity reveals it. The integration must express this need through the existing scheduler. Waiting for the next draw strands a headless body. Keeping a poll running at rest defeats the sleep contract.

## One physical prediction across the tickets

Start with the [lettering fixture](CONFORMANCE.md#lettering-and-material) in local coordinates, with one metre per unit for this calculation. The square spans (0,0) to (4,4). Its hole spans (1,1) to (3,3). Use density 1 kg/m².

1. **Measure and cut.** The area is 12. The centroid (2,2) is in the hole. Cut at x = 2. The right piece has area 6 and centre (19/6, 2) in the original frame. Its central inertia is 71/6 kg·m². Half the original inertia about (2,2) is 20. Moving that axis to the piece’s own centre subtracts 6 × (7/6)².
2. **Read the mark.** A source point at (3.5,2) survives on the right, 1/3 m to the right of its centre. Move the drawing by +10 in x. Its mark at (13.5,2) still samples the same source. Neither that drawing change nor a new ink color moves the physical point.
3. **Apply an impulse.** With the centre at the world origin, at rest, gravity off and no other contacts, a horizontal (+1,0) N s impulse through this mark adds 1/6 m/s and no spin. Repeat after rotating the part by a positive quarter turn in a right-handed frame. The point is now (0,1/3). The same world-directed impulse adds the same translation and −2/71 rad/s. A world-fixed application point at (1/3,0) still produces zero spin.
4. **Observe and wait.** In a separate gravity trial, drop the part onto a fixed support. Observe contact, let native activity cease, retain a sample and leave a false condition waiting. Inspect, skip 360000 ticks and strike again. The body stays live. Idle time costs no physical steps. A different playback rate changes the host duration to the strike, while the physical tick and resulting motion agree.

Independently repeat the point-load comparison with an uncut 2 × 1 rectangle, mass 2 kg and central inertia 5/6 kg·m². At a vertical offset of 0.5 m the same impulse gives +0.5 m/s and −0.6 rad/s. No correspondence, appearance or lettering data is required for a caller that already has the physical point.

**Direct fork check.** Supply three rectangular regions of the right half by hand. They cover [3,4] × [0,4], [2,3] × [0,1] and [2,3] × [3,4]. In the three trials above the native body measured 6 kg and 11.83333397 kg·m². The angular speeds immediately after the impulse were 0, −0.028169014 and 0 rad/s. The separate rectangle gave −0.599999964 rad/s. The checks used an absolute error below 0.00001 per component in the stated units. The planned consumer still has to generate the geometry and demonstrate the real acceptance and refusal paths.

## What each author must supply

| Consumer | Minimum facts or authority | What the consumer can omit | What the consumer can retain |
| --- | --- | --- | --- |
| Region query | Selection, frame, geometric data required by that measurement | World, density, paint and native resources | A value with its unit or frame |
| Ink lookup | Result face and local point, reverse correspondence, corner attribute on the source | Forward search, attachment choice and body | An explicit capture before reuse of borrowed data |
| Anchor policy | Original point, surviving choices and the author’s selection or release decision | Ink, renderer and solver slot | The accepted endpoint for its lifetime |
| Mechanical conversion | Material coverage, mapping into metres, body frame, density and supported shape information | Artwork, host layout and application policy | The mapping for that representation, with any losses stated |
| Load source | Target, quantity, application point, intended timing and declared readings | Native handle, solver history, contact list and unrelated fields | An accepted receipt with source and direction |
| Coupled solver | Bodies, physical relationships, accepted inputs, this interval’s batch, step and owned state | Views, transition status and destination | Private numerical history, work requests and supported continuation |
| Impact reader | Attributed solved observation and its interval, with a retention guarantee when needed | Mutable manifold, submission authority and other readers | The accepted facts even if a later native step reuses the buffer |

## Authoring checks

These are proposed uses, checked together against the published v2 **types**. Declarations stand in for inputs and future operations. Their names are illustrative. The calls have no implementation here.

```ts
import type {
  AppliedLoad, Attribute, LoadReceiver, Partition, Point, Quantity,
  Receiving, SurfacePoint, TimedEdit,
} from "@promptctl/candymotion"

declare const source: unique symbol, pieces: unique symbol
declare const mapping: Partition<typeof source, typeof pieces>
declare const mark: SurfacePoint<typeof source>
declare const sample: SurfacePoint<typeof pieces>
type Corner = Readonly<{
  representation: typeof source
  domain: "corner"
  face: typeof mark.face
  index: number
}>
declare const ink: Attribute<Corner, Point<"artwork">>
declare const flat: Attribute<typeof mark.face, Point<"artwork">>
declare const first: Corner, adjacent: Corner
ink.read(first)
ink.read(adjacent)
// @ts-expect-error A surface location needs a corner selection or interpolation.
ink.read(mark)
declare function interpolate(attribute: typeof ink, p: typeof mark): Point<"artwork">
declare function pin(p: typeof sample): void

declare const reverse: Pick<typeof mapping, "sourceAt">
const origin = reverse.sourceAt(sample)
// @ts-expect-error A new edge or an uncovered point has no inherited ink.
interpolate(ink, origin)
if (origin !== undefined && origin !== "new surface") {
  interpolate(ink, origin)
  // @ts-expect-error Faces cannot supply distinct values per corner.
  interpolate(flat, origin)
}
// @ts-expect-error The result face and its local frame must agree.
reverse.sourceAt({face: sample.face, local: mark.local})

declare const forward: Pick<typeof mapping, "survivors">
const matches = forward.survivors(mark)
if (matches.kind === "unique") pin(matches.value)
// @ts-expect-error An unresolved match may have zero or several answers.
pin(matches.value)
```

The corner index is local to a face in the selected representation. Two corners at one position can sample (0,0) and (1,0) in artwork coordinates. A provider may move their storage independently. Interpolation is explicit and belongs to the sampling operation.

The mechanical consumer needs an explicit conversion from a chosen face location to the body’s physical frame. A caller with an existing world-space location bypasses that conversion. A matching frame is necessary. At run time the conversion must also establish that the addressed face belongs to that live body.

```ts
declare const scope: unique symbol, body: unique symbol, other: unique symbol
type Kick = AppliedLoad<LoadReceiver<typeof body, "N s">>
declare const draft: TimedEdit<typeof scope>
declare const port: Receiving<typeof scope, Kick>
declare const target: Kick["target"], alongX: Kick["x"], zero: Kick["y"]
declare const copy: (kick: Kick) => Kick
declare const localPoint: (p: typeof sample) => Point<{readonly local: typeof body}>
declare const worldPoint: Point<"world">, screen: Point<"screen">
declare const elsewhere: Point<{readonly local: typeof other}>
declare const force: Quantity<"N">
const hit = {target, x: alongX, y: zero, at: localPoint(sample)}
draft.submit(port, "mark", hit, copy)
draft.submit(port, "fixed", {...hit, at: worldPoint}, copy)
// @ts-expect-error A geometric location alone lacks a body conversion.
draft.submit(port, "mark", {...hit, at: sample.local}, copy)
// @ts-expect-error A screen point needs an explicit physical mapping.
draft.submit(port, "pick", {...hit, at: screen}, copy)
// @ts-expect-error A local point on another body is incompatible.
draft.submit(port, "wrong body", {...hit, at: elsewhere}, copy)
// @ts-expect-error A force cannot replace an impulse component.
draft.submit(port, "wrong unit", {...hit, x: force}, copy)
```

The concrete symbols catch mismatched declarations. A symbol on a load describes a body. The installed receiver supplies a lifetime. If one receiver serves several bodies, the selected member also needs a live identity. Replace A with a body using the same description symbol and native slot. A’s queued impulse must never reach its replacement, and a surviving B must keep its own input. An author may deliberately submit a new load to the new binding.

The presenter can subscribe through the existing public observation contract. For a fixed outline and mark, one selected pose carries all changing coordinates. A changing outline would need to be selected with that pose at the same accepted instant.

```ts
import type { InputAt, Sample, Tick, Watch } from "@promptctl/candymotion"
type Pose = Readonly<{ centre: Point<"world">, angle: Quantity<"rad"> }>
type Stamp = Readonly<{ tick: Tick }>
declare const watchPose: Watch<typeof scope, Stamp>
declare const committed: InputAt<typeof scope, Pose, "accepted">
declare const provisional: InputAt<typeof scope, Pose, "current">
declare const draw: (frame: Sample<Pose> & Stamp) => void
const view = watchPose([committed], pose => pose, draw)
if (view.accepted) view.result.unsubscribe()
// @ts-expect-error Current interval inputs may still be rejected.
watchPose([provisional], pose => pose, draw)
declare const untimed: Sample<Pose>
// @ts-expect-error A revision alone cannot date a picture after an idle skip.
draw(untimed)
```

The stamp identifies the simulation instant of the sample. The host may provide many, one or no display opportunities before the next accepted change.

## Acceptance, refusal and the next interval

A mutable Rapier world can advance before another participant refuses. The foundation delays publication of a new history value. That alone cannot undo mutations behind a handle. Recovery has to cover the first native mutation through final publication. Test a failure while obtaining the first output and a refusal after another participant has prepared. The first case has no staged destination to clean up.

**Direct failure check.** A deliberately incomplete consumer advanced our fork and then failed to read the second output. Only tick 1 had reached output preparation. The accepted position was 0.03 m, the native position was 0.06 m and there was no discard callback for the failed step. Retrying without recovery published 0.09 m at tick 2. The first ticket must instead deliver the result below without a full-world snapshot on every successful interval.

| Test | Expected observation | What must remain true |
| --- | --- | --- |
| Advance 25 ms at 10 ms per tick. A free body moves at 3 m/s. Fail the second proposal before output preparation and, separately, after preparation. | Only tick 1 and x = 0.03 m are accepted. One step and 5 ms remain. Retry with zero elapsed and reach x = 0.06 at tick 2. | Match 10 then 15 ms. No duplicate load or event. An unrelated accepted edit survives. |
| Refuse the attempt just before native sleep. | Compare the next sleep tick and subsequent wake against an uninterrupted control with identical physical inputs and solver settings. | A planning probe on the pinned fork moved sleep from tick 52 to 101 by restoring only pose and velocity after a rejected step 51. Snapshot recovery was the control. Those ticks belong to that fixture. |
| Lose the solver's ability to recover. | Report the failed owner and accepted prefix. The damaged solver cannot be entered again. | Another world and retained samples survive. Refusing a request for exact continuation does not itself damage the live solver. |
| Submit to B, then replace A with C in the same coupled solve before delivery. | B receives exactly one correctly attributed input or the membership edit fails before altering the group. Try the replacement again after delivery. | B’s pose alone cannot prove its inbox survived. An obsolete A command never reaches C. |
| Keep a third body moving after a supported pair sleeps. | A cached contact reading may stay nonzero. Only a new solve for the pair supplies a new exchange. | A retained reading keeps its original interval. Equal genuine impacts still yield distinct identities. Removing a reader cannot change either physical history. |

Recovery from an attempted interval and continuation in a different host are separate promises. Measure native calls, copies, allocations and releases on the successful path as well as refusal. An unconditional whole-world copy per step conflicts with [the cost contract](MODEL.md#boundaries-to-measure). If the integration cannot save exact state, it must identify the participant that prevents the save. If the participant boundary cannot represent recovery, use the [specification decision process](EVOLUTION.md#when-the-specification-and-reality-disagree) with the smallest failing example.

## Which ticket proves what

| Lit suffix | First use | Independent challenge | What stays unchanged |
| --- | --- | --- | --- |
| `.xbz` | See a Rapier box fall, settle and wake | Fail before the first output, then separately after preparation. Force a repaint before retry and strike after idle time. | Accepted prefix, hidden history, peer state and the last accepted picture |
| `.37o` | Region and boundary queries on the ring | Bind the same measure to a triangle, move the data in packed storage, change only paint | Frame, selected coverage and idle work |
| `.7u8` | Recover source artwork after a cut | Follow an edited anchor on an unpainted sheet using the same computed mapping | A refused ambiguous remap leaves the original connection intact |
| `.kj6` | Hollow rigid shape | Rotate a concave part and compare an independently measured probe and centre | Voids, mass properties and unrelated identity |
| `.fqs` | A submitted impulse at a mark | A computed second impulse creates a pure couple. Replace a different group member before delivery. | Correct force duration, target, points and transfer count |
| `.jy6` | A solved collision | A sensor overlap, static support and a separate moving pair | No fabricated impulse, duplicated exchange or mutation by observation |
| `.dqs` | See the cut part wake on a direct strike | A moving peer hits the sleeping body. Cancel a highlight or close both views. | The other sleepers remain installed and quiet |
| `.4sf` | A clean package consumer runs the trace visibly and headlessly | An independent outline and load source substitute through declared capabilities | No runtime, solver or host branch for the example |

## Check against the wider design

These are paper predictions for [the section 9 scenarios](CONFORMANCE.md#the-architecture-checks). Numbers follow that table. They limit what the first tranche can assume. The box and cut-piece views exercise presentation directly. The larger application studies remain design checks.

| Cases | Constraint on this tranche | Discriminating change |
| --- | --- | --- |
| 1–4, 14, 26 · activity and lifetime | The solver can run headlessly and sleep with unresolved goals, live geometry or a pending display effect. | Cancel an instruction, leave a condition false, remove glow or inspect at rest. Only a physical input or due work should restart physical advancement. |
| 5–7, 19, 20, 22 · independent participants | A shape, region, input or exchange retains its physical meaning independently of particle storage, field type, fracture rule or view. | Replace the source, vessel or field. Require the same physical inputs for the same response. A missing return path for a two-way transfer must fail. |
| 8–11 · clocks and views | A second camera and an irregular host schedule cannot change physical decisions at equal simulation instants. | Move only the physical deadline and the order can change. Change playback alone and it cannot. |
| 12, 18, 25 · continuity | Target, claim, material, physical admission and numerical history are different facts. | Retarget while moving or remove a continuation capability. Preserve the surviving motion or identify the unavailable guarantee. |
| 13, 21, 24 · contributions and observations | A newly authored load can reach an existing compatible receiver. A visual cue needs no solver evidence. | An overlap cannot produce a solved impulse. Four equal accepted facts between paints are still four. |
| 15–17, 23 · representation | A cut has lineage. A selection has a frame and a representation lifetime. A view has a separate lifetime. | Refit the live source, reuse a storage slot or lose a device. Captured artwork survives, stale input gains no new authority and recovery takes no physical step. |

For **Welding** a mark can survive while the live label changes. **Machinery** can observe a stop without reapplying its impulse. **Magnetic Type** can keep a moving body through a different target assignment. **Dandelion** can use the same point-load rule for a different population. **Liquid Glass** needs the real boundary, including holes, independently of shading. In the combined case a support shared by two mechanisms has one numerical owner. Adding a second integration for the same physical outputs must fail. A free body, an attached body and material received by a liquid can have different future work even when their current speeds coincide.

## Review and delivery

The proposal and all eight Lit plans form one review candidate. They cover 29 observable behaviors. The first ticket uses native cuboids and the v2 foundation to settle recovery, visible motion and host timing. The second measures the region independently of the solver. The cut depends only on the planar region. Bring the two paths together when converting material into a rigid shape.

The combined demonstration tests composition. It must require no additional runtime behavior. A missing capability belongs with the ticket that owns it.

The specification files behind revision `77ceebe644581655` remain unchanged. Earlier CandyMotion implementations, APIs and physical models are excluded. Use the existing v2 contracts, our [Rapier fork](../motion/rapier-bindings.md) and new work written from scratch. The early probes used `@promptctl/rapier2d-compat@0.21.0-promptctl.10`.

Brandon reviews the combined proposal before implementation. At each ticket, check the plan against the actual preceding delivery. An independent reviewer must challenge its current digest before code. Each observable behavior gets a working revision and two fresh [whole-application passes](EVOLUTION.md#the-full-pass) before the next. The reviewer examines both comparisons and the proposed commit directly. Check the installed consumer with `npm --prefix packages/motion-v2 test`, run `npm run check:motion` and the root typecheck and lint. The last proof belongs to an independent author given the installed public package, approved contracts and physical problem.
