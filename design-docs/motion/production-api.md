# Physical motion for an existing UI

**Proposed TypeScript API.** Keep the control you already have. Give its drawing physical behavior. The host decides where it belongs and what it does. The simulation decides where its material is. The presenter records what the user could actually see and operate.

Start with an existing build button. Invoke this once on mount and call the returned function on unmount.

```ts
function moveButton(button: HTMLButtonElement, device: Device) {
  const row = button.parentElement
  if (!row) throw Error("Mount the button in its row first")
  const layout = elements(row)
  const build = place("build")
  const unbind = layout.bind(build, button)
  const world = motion(layout, device)
  world.use(follow(build), grab(build))
  return () => { world.dispose(); unbind() }
}
```

Move a sibling. The button chases its layout target. Grab the edge, change the row order, then release. The grip ends at the old material point, with the body still moving toward its new target. The original button retains focus and activation.

[Read the connected examples and proposed signatures](usage.ts). They compile in isolation. They describe the design and make no runtime claims.

```sh
pnpm exec tsc --strict --noEmit --target es2022 --module esnext --moduleResolution bundler --lib es2022,dom --skipLibCheck design-docs/motion/usage.ts
```

## The hard case first

A renderer switch changes a whole drawing. The bar has several rows. Each segment is an independent piece of material. The new fit can have a different number of segments.

```ts
function change({ leaving, arriving }: Replacement) {
  const exit = shatter(leaving, { front: "left-to-right", speed: 0.5 })
  return [
    exit,
    after(exit.lastBreak, assemble(arriving, { supply: "new" }), scramble(arriving))
  ]
}
```

Install once with `world.replace("bar", change)`. A group binds a name and the application's **current selection** to the host drawing. Changing selection requests a replacement. The adapter pairs that selection with its committed host revision. A new token count, width or frame of the same selection updates its fit. Hold the request until the destination has a usable committed fit for that selection. A newly opened view starts with the current selection.

- Each call creates one run. Siblings start together. `after` waits on a fact from that run. The front moves through each row from the left. A press loads one support, rupture travels out from its middle and reaching the tip loads its neighbor. The final support beginning to break starts the incoming left edge on that tick. The half-speed setting affects only the outward process.
- Substitute `firstOpening` to start sooner or `cold` to wait for the last ember. All three still enforce local clearance. Intersect each incoming footprint with **remaining attached** material at the current fit. A formerly clear footprint may be blocked after reflow. Loose chips travel across regions. They can collide. They reserve no layout space.
- An exit alone leaves empty space. An entrance alone can draw material from outside. [The notification example](usage.ts) installs those separately. On replacement the replacement plan owns both sides. No implicit second entrance runs. New supply accounts for incoming mass and work. Recovery instead attracts eligible loose material, keeps its velocity and heat, and leaves a gap while material is missing.
- At actual retirement, freeze the outgoing impression including partial glyph resolution. A queued exit sees 2,944 if a reading advanced from 1,204 to 2,944 before retirement and then to 3,379. Detached material keeps that imprint. Incoming material samples live ink, including the latest reading and scramble progress. A glyph across two pieces is clipped twice. A gap has no ink.
- A new selection supersedes pending starts and future supply. Cancel their waits. Transfer any partially attached material to the next departure, with its current mass, pose and motion. Already released matter stays in the world. If no support survives, the exit conditions for vacancy and rupture are immediately satisfied. Removing a registration stops its future work and releases its active drives. It cannot recall delivered impulses.

**First production capability.** Animate one existing keyed control through a Three.js scene. Prove the seam immediately with two independently moving pieces of the same fitted drawing. Use measured geometry, supplied cuts and real rigid motion. Change a wide glyph while one piece is still in flight. Resize, interrupt, switch the action and release the old drawing. One panel must still light, pick and retire correctly. Vary only the ink and compare material trajectories. This tests representation before a fracture model chooses the cuts. It earns no credit for fracture or reassembly.

## Keep the host in charge

The [monitor](usage.ts) binds one reading and a shared cord switch to two worlds. For plain state pass `signal(0.42)` and `signal("web")` and call their setters. The dashboard supplies MobX selectors instead. For a React 19 button, use the stable `ref={controls.meterRef}` on the existing keyed node. RichJS fits the same placement keys through its own strip. The GPU device can be shared. Two cameras on the same fit sample one world.

| Owner | Commitment |
| --- | --- |
| Application | Reading, semantic action and identity of that binding. An activation reads current state. Two equal kicks are two occurrences, even inside one reactive transaction. |
| Layout adapter | Submit a coherent revision with selection, stable placement keys, ordered spans, advances, styled graphemes, clip, action regions and earliest validity including hidden holds. Measure unanimated layout. RichJS supplies final anchors. React supplies committed nodes and measured content. Limit the first DOM adapter to controls whose text and geometry it can reproduce. Keep the original drawing available when it cannot. |
| World | One history per independently fitted layout. A placement is addressed by key within that world. A body can span disjoint runs. A join is one measured footprint split into complementary areas for adjacent owners. It grants no extra action. Track each material piece in local coordinates through movement, splitting and pickup. |
| Presenter | Draw the accepted sample and commit its camera, depth, coverage, readable regions and action bindings together. Map hits back through those transforms. Keep host keyboard order. Use the original DOM control as the accessible target. Suppress its duplicate paint and stale pointer box only while the replacement is active. |

Inserting or reordering moves targets. Resizing updates fitted coverage and targets, with a mapping for surviving local anchors. Preserve momentum when redistributing mass. An optical zoom changes the camera alone. A clipped member keeps its history without exposed contact or hits. Removal cancels captures, bindings and target forces. On rapid reinsertion the host can reclaim a still-attached body by key with a fresh input lifetime. Retired fragments remain separate. Once retired, a new admission gets a new body.

Enable an incoming region only once its support is seated, the ink legible and presentation successful. By default a bound DOM node has one stable action. If its meaning changes in place, supply a monotonically increasing action revision to `bind` or rebind it. Pressing Send, changing it to Inspect and changing it back cancels the press even when both changes occur between paints. A label update under the same action leaves the press valid. Reject late results from an older revision. A failed submission retains the previous observation marked stale and withdraws input until recovery. On context loss release device resources and schedule a repaint on restoration, even at rest. Disposing a world cancels callbacks, listeners and captures and frees its resources. The last user of the device releases the shared resources.

## Independent lifetimes

```ts
w.use(follow(meter), grab(meter), vessel(meter, { fill }), solid(tag), grab(tag),
  hold(pin), lamp(pin), kick(meter, bumps))
w.select(linked, on => on ? [cord(pin, tag)] : [])
```

`use` installs a group and returns one removable lease. `select` replaces just its group when a choice changes. Validate ownership and prepare the replacement before releasing the previous group. A failed change identifies the source and retains the prior installation. Several relationships can exert force. One source prescribes the vessel's fill. Updating that reading leaves grips, fluid and attachments intact.

Grab the tag and set it swinging. Cut the cord by setting `linked` to false. The hook keeps the lamp. Gravity and the tag's existing momentum determine entry. Drag the vessel aside and the tag misses. There is then no buoyant reaction, displaced volume or splash. Change only the lamp and the reflected image changes while the water follows the same trajectory.

The [network queue](usage.ts) puts sent packets and retries in independent populations. The host maps observed queue depth to the position of a gate and keeps the exact count readable. Moving the gate displaces air. Both populations read and disturb the same field. Withdraw the two exposures to isolate the populations while retaining gravity, the gate and all existing packets. Withdraw the emitters instead and only future launches cease.

## Contributing a physical relationship

Start with the simplest model containing the mechanisms the result needs. Compose and tune that one implementation. Reuse a solver when it already provides the relationship. Composition and cost come first, then visual quality, then additional precision. Substituting a cheaper response before the full physical baseline exists, or recognizing a particular material pair to create a bespoke effect, requires Brandon's explicit approval.

**One worked extension.** Give an exposed patch its projected area, drag coefficient and point velocity including rotation. Sample gas density and velocity there. The [drag law](usage.ts) returns the force on that patch and the maximum velocity slope. For relative speed `s`, the magnitude is `ρ C A s² / 2` and the slope is `ρ C A s`. Use the same law on the gate and on each member of a batch. Swap mass and area between two populations while keeping their ink. The response follows the material. A new source of warm air changes the sampled gas without knowing about either population.

| Stage in one physical interval | Contributor obligation |
| --- | --- |
| Admit | Resolve references in this world. Declare owned state, required physical inputs and units, outputs, exclusive claims and lifetime. Use metres, kilograms, seconds, radians and kelvin. Declare local or world coordinates. Resolve screen scale at the adapter. Invalid settings fail at admission. Ordinary motion, including inversion, must leave a defined state. |
| Sample | Advance elapsed time under previous inputs. Apply ordered commands at their dated boundary. A batch shares one instant. A value can coalesce. Every event goes to its then-active listeners exactly once. Start from a specified support pose before a local release, independent of whether the surrounding air sleeps. |
| Exchange | Read one frozen state. Sample moving points, overlap and field cells in a common frame. Give each contribution a destination. Bound the **assembled** explicit rates using both endpoints, effective mass, lever arms, slope and transport limits. Divide the interval together and reassess after contact. Use the rigid solver's own implicit constraint when it supplies the same law. |
| Commit | Reduce simultaneous loads in stable physical order. Apply one impulse at the patch and the opposite impulse through the sampling weights in the gas. Include torque about each centre. Account for work at actual velocities. Only the receiving system writes its state. Resolve contact, material transfer and reaction on the same physical interval. Publish solved impulses and actual contact times for subsequent responses. |
| Present | Publish a consistent completed sample. Keep large arrays with their owner. Lend bounded spans to solvers and the renderer and expose small typed readings such as `frame.read(velocity(flow, point))`. One accepted frame stays readable after later steps. Observing it cannot advance time. |

A drive, incoming mass or fan can supply momentum and work. At fracture inherit point velocity and angular motion. Pay for separation, damage, heat and emission once from available work and stored energy. Material leaving the domain exports its remaining balance. Crossing the screen cannot fund an earlier impulse.

Three.js owns shared scene resources from the first drawing. Batch moving pieces, keep material coordinates independent of the glyph atlas, and accumulate incident light across control boundaries. A retiring draw may release only resources it owns. Keep simulation feedback off the graphics readback path. Wake for a dated cause, layout deadline or outstanding physical change. A lamp-only edit at rest costs one redraw. Exclude hidden time, preserve fractional steps, and stop all callbacks when quiet. Compare JS submission and actual presentation separately.

## Scope check for the backlog

Numbers refer to the original 33 outcomes preserved on Lit `candybar-motion-foundation-jqac.a4p`. This table records what the design must allow. It assigns no production credit to the studies.

| Outcomes | Exercise |
| --- | --- |
| 01–04 · live control, values, temporary grip, contact | Grab through a refit. Send two equal impulses. Change the action under the press. Measure opposing impulses at a moving obstacle and zero across a real gap. |
| 05–11 · fracture, attraction, particles, heat, collision emission, illumination, Welding | Change the floor during flight. Separation, impact, abrasion, hot debris, cooling, shadows and light follow solved motion and energy. Obstruct the gathering pieces. Vary only the scrambling glyphs across a seam. |
| 12–15 · joints, elasticity, Machinery, first revisit | Drive a load against a stop, store strain and cut a moving support. Remove the stop and lose the corresponding recoil and heating. Revisit Welding with the same machinery. |
| 16–18 · glyph material, distributed attraction, Magnetic Type | Change 128,497 to 9,102 during flight. Refit targets and release surplus material. Keep surviving trajectories and the live action. Changing ink alone leaves mass unchanged. |
| 19–24 · spatial air, reactions, orientation, thermal currents, Dandelion, second revisit | Turn asymmetric paper and seeds in overlapping gusts. Heat drives buoyant flow. Dust travels and scatters light. Isolate the air between two swarms. Revisit all four studies with shared fields. |
| 25–30 · waves, displacement, splash, reflection, transmission, Liquid Glass | Combine impulses on a moving vessel. Vary tag density, timing and fill. Balance displacement, buoyancy, ejected and returned volume. Change roughness, absorption and refractive index separately. Check reflections, transmitted images and focused light. |
| 31–33 · complete world, five revisits, independent authorship | Check exchanges in both directions. Revisit all five with the full library and tune with Brandon. Build a sixth useful application from a clean installation, including interruption, idle and teardown. |

## Evidence to keep

- [Actual joined runs](../../src/render/part.ts) and [the handoff](../../src/window-app/handoff.ts) motivate distinct historical and live drawings. [Shatter](rendering-lessons.md#the-threejs-first-study--shatter--assemble--scramble) tested simultaneous arrival and changing ink. Disposing a previous drawing once deleted buffers still in use by its successor.
- [Crosswind 0.7.0 at 973863977](https://github.com/promptctl/cc-candybar/tree/9738639776d82f68a712614c7ec78ed38382ca5f/examples/crosswind) used its own measured React spans. It did not prove binding an existing React button. [The carriage comparison](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/design-docs/motion/architecture.md#f09--what-recomposition-changed) found that even a changed button label moved a pin. Its wake changed tracer flight by less than a pixel. The [sealed tank](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/src/motion/liquid.ts) proved feedback, leaving immersion and open water to prove separately.
- [Two Three views](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/examples/crosswind/README.md#check-behavior-and-cost-offscreen) with the moving lamp, both dampers and 72 launches each took 4.7 ms p95 for JS including submission in a local Chrome run. The resting views scheduled no frames. Compare at the same workload. A callback measurement cannot establish GPU completion or a portable frame budget.
