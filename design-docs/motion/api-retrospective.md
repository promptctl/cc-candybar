# If we designed the motion API again

**Crosswind through F07 · 0.5.0** · [Replay and compare the final station](README.md#replay-the-retired-station)

This retrospective records the original API experiments. For new work, follow the [approved CandyMotion v2 design](../motion-v2/README.md).

Start a transfer. Grab A17, change the fill, cut the tow and release your grip. While the water is still moving, press **Inspect**. Now ask what the application developer had to say to make all that happen.

**I’d keep the small API we gave the first button. I’d redesign what happens when the application changes its mind.** The author should be able to say which relationships exist *now*, change one of them and leave everything else in flight. Today the physics allows this. The [station](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/examples/crosswind/station.ts) still has to do much of the bookkeeping.

This is a design retrospective. The [package guide](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/packages/motion/README.md) describes what shipped in that experiment. The [original authoring exercise](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/design-docs/motion/authoring.md) and [contributor design](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/design-docs/motion/architecture.md) record what we expected. The proposed calls below are experiments to try before more systems acquire callers.

## The program I wish we had written

Here’s the core of the transfer in the current API, with the other controls omitted.

```ts
const view = mount(host, row)
view.attach(rail(shuttle, { axis: "x", resistance: 0.24 }))
view.attach(solid(shuttle))
view.attach(liquid(shuttle, { fill: level }))
view.attach(draggable(shuttle))
```

That’s already the right size. It also describes how the pieces relate. You can drag the vessel because it’s a control. You can load it with water because it has a body. Neither the rail nor the grip has to know about water.

Now the application wants to send it, cut it loose or call it home. Today `connect` keeps a mutable handle, detaches it, switches on travel, installs a replacement and remembers when it asked for the tow. The caller runs it once, subscribes it to changes and arranges cleanup on failure and disposal. The stop does this again. The vane keeps an array of handles.

My first change would give a view one operation for a relationship selected by a value. Here’s a sketch of the rest of that same program.

```ts
const driveMode = view.select(travel, mode => {
  switch (mode) {
    case "home":     return follow(shuttle)
    case "linked":   return link(drive, shuttle)
    case "released":
    case "absent":   return undefined
  }
})

view.select(free, released => released
  ? rail(stop, { axis: "x", resistance: 0.55 })
  : pin(stop, { offset }))
```

`select` would read once, then replace only its own attachment when the selected value changes. It would expose the actual selected attachment, including its request time and waiting state. Detaching the selection or ending the view would stop the subscription. A conflicting replacement should leave the old relationship intact.

The second call is the important one. Raising the pinned stop changes `offset`. It leaves `free` alone. Recreating the pin would recapture the body’s angle. **Changing a parameter and replacing a relationship have different physical meanings.** A generic “rerun setup whenever anything it read changes” would get this wrong.

I’d keep `const tow = view.attach(link(drive, shuttle))` and `tow.detach()` for a direct cut. A change that must happen even if the same tow is requested again within one transaction is an event. A state selector can skip that intermediate value. The [single-button program](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/examples/crosswind/one-button.ts) should stay just as short.

## What survived contact with two layouts

### Let layout move the destination

Narrow only the React panel until something wraps. RichJS still fits its strip. A17 has one reading, one operation and **two legitimate positions and velocities**. A body stored on the application object would force one layout to win.

Keep the application's subject, a stable control for each placement, and a body per admitted placement in each view. Reordering moves a destination. Resizing changes fitted geometry. Inserting the two-line QC tag changes its neighbors’ targets without giving them an impulse. A spring or a support decides how each responds. Two siblings can trade places. Opt into contact with `solid` on both when an actual obstruction is wanted.

A second camera on the *same* layout should read its completed sample. A second layout needs another world. Make this distinction at `mount` so the component author never manages simulation steps or a render loop. The [React adapter in the example](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/examples/crosswind/panel.tsx) needs a stable ref and cleanup.

### Name the lifetimes separately

| Intervention | What should survive |
| --- | --- |
| Update 42% to 64% under a press | Same action and placement. The eventual Inspect reads the current amount. |
| Replace Send with Inspect under a press | Same body. Cancel the press, even if the old label comes back. |
| Clip the shuttle completely | Retain its motion. Withdraw its hit surface and contact spans. |
| Remove and quickly restore it | Reuse the moving payload during the 180 ms exit. Start a new input lifetime. After retirement, start a fresh body. |
| Cut the tow while dragging | Keep the grip, rail, water and current velocities. |
| Remove the nozzle | The launched particles belong to the world. They keep flying. |

These distinctions make a single “component mounted” flag inadequate. They also explain why an action deserves an identity distinct from label text, and why a relationship handle should own only what it installed. See the [control](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/test/integration/motion-control.test.ts), [constraint](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/test/integration/motion-constraints.test.ts) and [particle](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/test/integration/motion-particles.test.ts) experiments.

## Values, events and observations have different clocks

**Keep MobX at the edge.** A constant, a setter and a MobX selector can all supply the current fill. One observable edit feeds both the label and the vessel. There’s a trap here. Layout could read the new label before the tank’s subscriber ran. Refreshing the writer when accepting a fit closes that gap. The [test that makes layout observe first](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/test/integration/motion-liquid.test.ts) matters more than picking a convenient subscription order.

**Preserve every occurrence.** Double push emits two identical 0.06 N·s impulses inside one MobX action. Every active listener receives both. A late listener receives neither. Turning a push into a latest-value signal would silently erase work. The same distinction applies to a burst and a continuous fan setting.

**Let the view date causes.** Advance elapsed physics under the previous input, then apply the new one. A push followed by a refill accelerates only the water already aboard at the push. `view.batch` can give related commands a single simulation time while preserving their order. A MobX transaction controls observation. It doesn’t synchronize two physical clocks.

**Publish what was seen.** A hit before Send can be painted after Send. Crosswind compares `lastContact` with the tow’s `requestedAt`, so a late paint cannot turn an earlier impact into a new one. A failed presentation retains the last accepted sample but revokes input. The next frame reader must be able to inspect that sample without advancing the simulation. Keep command time, completed physics and accepted display distinct even if the happy path usually makes them look simultaneous.

Replay still makes the author work too hard. Today React remounts both views, the station maintains a set of outlets and each view subscribes until its own supports settle. Only then does that view start its fans and release its burst together. I’d first try a view-owned, cancellable “once settled” subscription that also handles an already idle view. Keep the choice of starting conditions in the example. A replay engine in the library would be premature.

## What I’d change for people adding systems

### Make the interaction legible in the API

The [air study](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/test/integration/motion-air.test.ts) is the strongest design precedent. The fan contributes to a medium. An exposed vane samples it and pushes back. A second source or an unrelated plate can join. In the [tracer study](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/examples/crosswind/tracers.ts), swapping material properties while retaining the marks changes which color falls first. The physics never needs to recognize a mint thread.

The [liquid comparison](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/test/integration/motion-liquid.test.ts) is harder to fake. Load one carriage with 25.2 g of water and another with the same mass in rigid ballast. Give them the same impulse on a free rail. Measure the moving liquid centroid from sampled depths. The shell trades momentum with the water. An attractive wave painted over a rigid weight would fail that test.

From the first system I’d distinguish **contributions** that add, **claims** that require one owner, and **state** that outlives a cause. Two fans can run together. Two fill writers on one placement conflict even while waiting for its first fit. Removing power leaves moving air. Unloading a vessel transfers mass and momentum through its port. The system that owns the state must define the physical consequence of withdrawal. In an early version, detaching a tank lost the water’s relative momentum while draining it to zero returned that momentum to the shell. Now the same port handles both. A universal unsubscribe operation alone can’t do that.

Give writers a distinct type from day one. Inferring ownership from the presence of a field let TypeScript accept a writer without the refresh step that keeps a refit consistent. The [binding types](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/motion/behavior.ts) now require that step.

### Know which failures belong to the author

The first tank threw when its floor tilted past 0.16 radians. A user grabbing the end of a vessel on a pivot could end the entire view. We had turned a limit on the accuracy of wave timing into a precondition on every possible gesture.

I’d ask of every proposed restriction, *can an ordinary action elsewhere in the world produce this condition?* A second owner of the same fill is a setup error. A bad reading from a selector is an input failure that should identify its source. A steep tilt is valid motion. The [tank](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/motion/liquid.ts) continues solving along its axis using the lower wall. It conserves volume even though it can’t describe tumbling. The [pivot test](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/test/integration/motion-liquid.test.ts) also pushes a neighbor to check the rest of the world survives.

### Give authors small readings and solvers bulk access

Today adding water touches [the body](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/motion/rigid.ts), the [public pose](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/motion/host.ts), [picture assembly](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/motion/view.ts) and [presentation](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/motion/dom.ts). Adding air took a different route through `frame.air(medium)` and `pose.airLoad`. A growing list of optional fields on every pose will make the next system everybody’s concern.

I’d try typed readings owned by the system, taken from **one already accepted frame**. Here’s how I’d try reading the same transfer.

```ts
const frame = view.frame.get()
const pose = frame.pose(shuttle)
const water = frame.read(liquid.surface(shuttle))
const wind = frame.read(air.velocityAt(probe))
```

The question is whether adding a reading can become local while keeping the lifetime of the data obvious. A surface belongs to the vessel. A surviving burst belongs to the medium, so a nozzle attachment would be the wrong key. If this costs one subscription or allocation per grain, discard the design. Keep field and particle work in batches. The [measured runs](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/examples/crosswind/README.md#check-behavior-and-cost-offscreen) include 72 and 360 particles per view and zero scheduled frames after settling.

I’d also separate the package entry points earlier. The [root export](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/motion/index.ts) pulls in the flex host. The [behavior declarations](https://github.com/promptctl/cc-candybar/blob/67fe224bf7f49d8a9fcdaf4c7b00de8e06a574f3/src/motion/behavior.ts) describe internal binding in terms of parts and atmosphere. A headless consumer should be able to type-check a control and an attachment without DOM declarations or knowledge of Rapier internals. Keep a typed internal path for contributors. An opaque public recipe needn’t be a general plugin API.

## What would change my mind

**Lighting** should tell us whether a renderer can consume the same accepted geometry, water and material information as another reader. Move the lamp alone. If the vessel changes motion, the dependency runs the wrong way. If the renderer needs a special reference to A17 to find a surface, the boundary is too narrow.

**Recomposition** should tell us whether the proposed changes earn their cost. Put the lamp on a free receiver, pin it, release it and remove it. Do this in both layouts from the installed package. Try writing the relationships with ordinary handles first. Keep a new selection primitive only if it removes repeated cleanup without restarting unrelated motion or losing the timing of a cut. Try adding an independent behavior before choosing a general extension interface.

I’d settle those questions before copying today’s conventions across the remaining systems. The most valuable thing to preserve is already visible in Crosswind. **The operator can interrupt the experiment at any point and the world carries on from there.**
