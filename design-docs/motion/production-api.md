# Physical motion for an existing UI

**Proposed TypeScript API.** Keep the control you already have. Give its drawing physical behavior. The host decides where it belongs and what it does. The simulation decides where its material is. The presenter records what the user could actually see and operate.

See the [package README](../../packages/motion/README.md) for the shipped API and [schema design](schema-design.md) for the reasoning behind input types and ownership. The examples here share [one set of proposed types](#check-the-examples).

Start with an existing build button. Invoke this once on mount and call the returned function on unmount.

```ts
function moveButton(button: HTMLButtonElement, device: Device) {
  const row = button.parentElement
  if (!row) throw Error("Mount the button in its row first")
  const layout = elements<"build">(row, signal<string | null>("build"))
  const world = motion(layout, device, w => {
    layout.bind("build", button, "stable")
    w.use(follow("build"), grab("build"))
  })
  return () => world.dispose()
}
```

Move a sibling. The button chases its layout target. Grab the edge, change the row order, then release. The grip ends at the old material point, with the body still moving toward its new target. The original button retains focus and activation.

## The hard case first

A renderer switch changes a whole drawing. The bar has several rows. Each segment is an independent piece of material. The new fit can have a different number of segments.

```ts
const exit = shatter({ front: "left-to-right", speed: 0.5 })
const enter = assemble({ supply: "new" })
const switches = signal<Policies<PanelKey>>({
  defaults: { transition: chain(exit, "lastBreak", enter), ink: scramble() },
  byKey: { badge: { ink: "instant" } }
})
```

**Proposed change policies.** Pass `switches` when mounting a layout. Show its first fit immediately. Resolve transition and ink independently. Each omitted property inherits its default, and an explicit `"instant"` suppresses that effect. Here the badge shows resolved lettering as its material arrives. It inherits the same chain as the other keys. The group's `lastBreak` trigger stays bound to their shared departure.

The same policies can scramble one label without assembly while another control exits.

```ts
const keyed: Policies<"tokens" | "cost"> = {
  byKey: { tokens: { ink: scramble() }, cost: { transition: exit } }
}
```

A chain supplies one exit and one entrance. A selection changing to null uses its exit. Null changing to a selection uses its entrance. Changing between selected drawings runs both at the chosen handoff. To animate just one side use `shatter` or `assemble` alone. On replacement the missing side retires instantly or appears upon clearance. The default transition, `"instant"`, leaves the physical rules on the placements alone. Each run captures the setting at its start.

Within one selection, changing readings, order, size and membership update the fit. Keep the current selection live while awaiting a new fit. Start the change only at a newer committed revision.

- Each replacement binds the trigger to its own departure. The front moves through each row from the left. A press loads one support, rupture travels out from its middle and reaching the tip loads its neighbor. The final support beginning to break starts the incoming left edge on that tick. Speed multiplies the speed of propagation at nominal load. It leaves gravity, cooling and arrival alone.
- Substitute `firstOpening` to start sooner or `cold` to wait for the last ember. All three still enforce local clearance. Intersect each incoming footprint with **remaining attached** material at the current fit. A formerly clear footprint may be blocked after reflow. Loose chips travel across regions. They can collide. They reserve no layout space.
- An exit alone leaves empty space once debris cools. An entrance alone can draw material from outside. New supply accounts for incoming mass and work. Recovery instead attracts eligible loose material, keeps its velocity and heat, and leaves a gap while material is missing.
- At actual retirement, freeze the outgoing impression including partial glyph resolution. A queued exit sees 2,944 if a reading advanced from 1,204 to 2,944 before retirement and then to 3,379. Detached material keeps that imprint. Incoming material samples live ink, including the latest reading and scramble progress. A glyph across two pieces is clipped twice. A gap has no ink.
- A new selection supersedes pending starts and future supply. Cancel their waits. Transfer any partially attached material to the next departure, with its current mass, pose and motion. Already released matter stays in the world. The first opening requires a free receiving footprint, last break requires no remaining unbroken support and cold additionally requires no remaining hot debris from that departure. Empty sets satisfy these last two tests immediately. A replacement with no surviving support can still wait for cooling.

**First production capability.** Animate one existing keyed control through a Three.js scene. Prove the seam immediately with two independently moving pieces of the same fitted drawing. Use measured geometry, supplied cuts and real rigid motion. Change a wide glyph while one piece is still in flight. Resize, interrupt, switch the action and release the old drawing. One panel must still light, pick and retire correctly. Vary only the ink and compare material trajectories. This tests representation before a fracture model chooses the cuts. It earns no credit for fracture or reassembly.

## Keep the host in charge

The dashboard uses MobX, and plain callers can pass `signal(0.42)` and call its setter. In React 19, use the stable `ref={controls.meterRef}` on the existing keyed button. Publish the selected drawing in a layout effect after callback refs run. The DOM adapter measures the committed nodes with that selection, assigning a fresh revision on every measurement, including resize. Keep a constant selection for a single persistent drawing. The adapter coalesces ref changes within a commit.

RichJS already produced the drawing. Publish that **completed** fit, including the original separator, into the strip's feed at each revision. The host keeps its rendering options, diagnostics and [validity handling](../../src/render/frame-validity.ts). It refits at the earliest deadline in host seconds, including hidden holds. Report a rejected fit through the same feed. For example, the host can publish these two outcomes.

```ts
function richFeed<K extends string>() {
  const feed = signal<RichCommit<K>>({ state: "pending" })
  return {
    feed,
    present(stamp: Stamp, fit: FlexStripFit<K>, geometry: Geometry, action: ActionAt<K>) {
      const { selection, revision } = stamp
      feed.set({ state: "ready", selection, revision, fit, geometry, action })
    },
    reject(revision: number, error: Error) { feed.set({ state: "failed", revision, error }) }
  }
}
```

Read styled segments and half-open cell intervals from `fit.lines`. A `StripPart<K>` is a body, a join naming its left and right owners (either can be null), or space. Use the same separator geometry for splitting paint and assigning physical footprints. Only `fit.spansByKey` determines membership, including zero-span keys. Resolve actions on the final anchors of those bodies at admission. A null action means display only.

| Owner | Commitment |
| --- | --- |
| Application | Reading, semantic action and identity of that binding. An activation reads current state. Two equal kicks are two occurrences, even inside one reactive transaction. |
| Layout adapter | Submit a coherent revision with selection, stable placement keys, ordered spans, advances, styled graphemes, clip and action regions. The host invalidates the fit on its clock. Measure unanimated layout. RichJS supplies final anchors. React supplies committed nodes and measured content. Limit the first DOM adapter to controls whose text and geometry it can reproduce. Keep the original drawing available when it cannot. |
| World | One history per independently fitted layout. A placement is addressed by key within that world. A body can span disjoint runs. A join is one measured footprint split into complementary areas for adjacent owners. It grants no extra action. Track each material piece in local coordinates through movement, splitting and pickup. |
| Presenter | Draw the accepted sample and commit its camera, depth, coverage, readable regions and action bindings together. Map hits back through those transforms. Keep host keyboard order. Use the original DOM control as the accessible target. Suppress its duplicate paint and stale pointer box only while the replacement is active. |

Inserting or reordering moves targets. Resizing updates fitted coverage and targets, with a mapping for surviving local anchors. Preserve momentum when redistributing mass. An optical zoom changes the camera alone. A clipped member keeps its history without exposed contact or hits. Removal cancels captures, bindings and target forces. On rapid reinsertion the host can reclaim a still-attached body by key with a fresh input lifetime. Retired fragments remain separate. Once retired, a new admission gets a new body.

**Input.** Enable an incoming region after seating, legibility and accepted presentation. `"stable"` promises one action for a node's whole binding. When its meaning can change, provide a generation reading instead. RichJS supplies a generation with each action. Increment on every semantic change, even twice in one MobX transaction. Reject regressions. Pressing Send, switching to Inspect and switching back cancels the press. A label change alone preserves it. Validate against the current binding, generation and presented hit on release.

**Lifetime.** `motion` releases the entire mount if setup throws. The caller creates one `three(report)` device and closes it after its worlds. Closing prevents new acquisitions and releases shared resources after the last user exits. Each world consumes one layout and releases all bindings (including the button above), observers, subscriptions, captures and drawing resources. Individual stops and disposal are idempotent in either order. A second camera can sample the same world. Separate fits share each broadcast once per world, with independent grips and histories.

**Failure.** Invalid synchronous commands, duplicate claims, foreign resources, expired reads and work after disposal throw `MotionError` before mutation. Device creation either succeeds or throws the same error. The device's required reporter receives asynchronous faults and traces skipped commands, stale revisions, interrupted runs and superseded submissions. Each submission names its host revision and sample. Only the latest can commit. Context loss invalidates the device's buffers, withdraws input and exposes `stale` with the last successful observation (null before first paint). Rebuild and repaint on restoration even at rest. Recoverable submission faults follow the same path on retry. A rejected fit or unsupported DOM content reports `failed` and leaves the original control visible until corrected.

## Material on a changing layout

Initial sheet density determines the mass admitted in each cut. A refit redistributes that same mass. A free portion retains its centre and linear and angular momentum. Read the resulting work on `frame.exchanges`. A camera zoom leaves the physical world alone.

Use [`transfer`](../../packages/motion/README.md#change-the-load-on-a-moving-control) to change the supply explicitly. Order it with strikes after the final rule changes in a single `world.commit`. Removal carries motion away. Supply brings its own velocity and spin. Complete replacement starts a new physical lifetime even if the host keeps the key.

## Undo a collision

Build is pinned beside Tests. Release Build with a push. It hits Tests. Later, the operator moves the stop and the host wraps the row. Undoing the release keeps the new layout.

The [installed example](../../packages/motion/README.md#undo-a-collision) exercises a collision beside a moving stop. It supports atomic changes to drives and subscriptions, replay of later pushes and refits, and exact restore against matching geometry. The broader examples below also describe the intended API for continued development, including independent forks.

| Caller intent | Call | Result |
| --- | --- | --- |
| Try again from the same instant | `world.restore(before)` | Once the app restores the matching layout, recover the old stop and remaining travel time. |
| Undo the release now | `history.undo(launch)` | Keep the move and refit. Build stays pinned. Tests never receives the impact. |
| Put the release back | `history.redo(launch)` | Reinstate the launch at its original time and recompute through the present. |

### One edit, one receipt

```ts
type RowKey = "build" | "tests" | "stop"

function releaseRow(world: World<RowKey>, speed: Reading<number>) {
  const surface = { friction: 0.3, restitution: 0.1 }
  world.use(solid("build", surface), solid("tests", surface), solid("stop", surface),
    follow("tests"), hold("stop", { speed }))
  const drive = world.use(hold("build"))
  const history = world.record({ seconds: 30 })

  function launch() {
    return world.commit(
      replace(drive, free("build")),
      strike("build", point(0.5, 0.5), impulse(0.001, 0)),
    )
  }
  return { launch, history, drive }
}
```

`use` returns a callable cleanup that also identifies its installation. Replacing the drive leaves the surface alone. Cleanup ends that installation, including its replacement. `select` keeps ownership of its own choices.

`strike` describes the same physical input as `world.impulse`. Nothing happens until commit. Keep using `world.impulse` for a direct push.

`batch` shares a timestamp. Two commits in a batch can succeed independently. **One commit succeeds or fails as a whole.** Independently authored behaviors contribute operation values. Resolve final ownership together, then apply strikes and transfers in order at that instant.

```ts
function failedLaunch(world: World<RowKey>, drive: Installation<RowKey>) {
  // The stop is pinned, so the last strike fails.
  world.commit(
    replace(drive, free("build")),
    strike("build", point(0.5, 0.5), impulse(0.001, 0)),
    strike("stop", point(0.5, 0.5), impulse(0.001, 0)),
  )
}
```

The call throws `MotionError`. Even after a partial solver mutation, Build stays pinned and the next step matches an untouched world. No receipt, success notification or partial paint escapes. Only Motion operations participate.

Resolve new readings and event routes before publishing the drive that uses them. An observer can apply another edit against that complete result. A retired input cannot affect the next edit. The application can update its own Undo stack and perform external actions after a successful return.

### Use the application's Undo stack

```ts
function connectRows(strip: World<RowKey>, panel: World<RowKey>,
                     store: { speed: number; launched: boolean }) {
  const speed = observe(() => store.speed)
  const row = releaseRow(strip, speed)
  panel.use(hold("stop", { speed }))

  return function launchFromStrip() {
    const previous = store.launched
    const launch = row.launch()
    const dispose = row.history.retain(launch)
    runInAction(() => { store.launched = true })
    return {
      dispose,
      undo() {
        row.history.undo(launch)
        runInAction(() => { store.launched = previous })
      },
      redo() {
        row.history.redo(launch)
        runInAction(() => { store.launched = true })
      },
    }
  }
}
```

The app keeps the returned entry on its Undo or Redo stack. `retain` keeps the launch and the inputs needed to reconstruct it available beyond the 30-second window. Move the cursor only on success. Call `dispose()` when the entry leaves both stacks. Keeping an old entry can extend the recording back to that edit.

`launched` changes a MobX label. The RichJS strip and React panel share a live speed. Undo changes the strip and all its cameras. The panel keeps its independent physical history. Updating both worlds takes two edits. Application writes stay outside those commits.

Undo omits one edit. Redo reinstates it at its original time. Both keep later edits, even those made after Undo. Replay accepted inputs once, in order through the present. Solve collisions afresh. Never reread MobX, rebroadcast a stream or repeat a host action during replay.

**A later input can depend on the release.** Suppose a second strike needs Build to be free. Omitting the launch leaves Build pinned. Undo throws `HistoryConflict` with the second edit in `dependent` and `"build"` in `target`. The current world and history remain intact. The same rule applies when a fragment no longer exists, even if a new body reused its key.

Each accepted input has an edit identity in this recording. A direct push, one stream delivery to this world or a whole drag can be the dependent edit even if the caller never received a receipt. The app can leave the launch alone or, when `dependent` is an edit, explicitly call `history.undo(error.dependent)` before retrying. A live rule change or a layout fit owns no edit, so its `dependent` is `null`. That choice affects only this world.

### Keep an instant or compare two futures

```ts
function compare(world: World<RowKey>) {
  const before = world.checkpoint()
  const coast = before.fork()
  const pushed = before.fork()
  try {
    pushed.commit(strike("tests", point(0.5, 0.5), impulse(0.001, 0)))
    return [coast.advance(0.25), pushed.advance(0.25)]
  } finally {
    coast.dispose()
    pushed.dispose()
    before.dispose()
  }
}
```

Each fork starts with the same accepted state, consumes only explicit inputs and advances independently in simulated seconds. Use saved readings or ordinary values. A fork owns no application history, so its commits return no Undo receipt. The returned observations survive disposal.

For exact recovery, keep `const before = world.checkpoint()` and call `world.restore(before)` after the experiment. Restore starts a fresh history at the saved instant. Map the host clock to that instant once. Keep deadlines and the last processed position in the world's own integer time, with 25,000 units per 120 Hz tick. Saving halfway through a 120 ms display gap still allows only 100 ms of catch-up. A fork accounts for that outstanding interval before advancing the full duration requested by its caller. Reuse the checkpoint for another run, then release it with `before.dispose()`. Fork to preserve the original timeline.

Treat a successful restore as opening a saved document. The app restores its matching label state and clears the old Undo and Redo entries for that world. Even retained receipts belong to the old timeline. A refused restore preserves both stacks. Also remove their entries when closing a recording or unmounting its world.

- **Live state.** Restore requires the original world, matching geometry, live installations and external input values. A mismatch throws `MotionError` without changing the world. A fork can still explore an old layout. Invalidate obsolete presses and camera samples on restore, Undo and Redo. Publish once against current actions. Host revisions and action generations never rewind.
- **Retention.** Recording is off by default. Receipts identify edits without retaining them. A recording keeps a rolling window on the world's clock. Expired, foreign and discarded receipts throw `MotionError`. Dispose the recording to release it. Explicit checkpoints work independently, even with recording off.
- **System authors.** Preserve physical identity, accepted relationships, pending work, fractional time and randomness across solver replacement. P05d must compare the next steps after restore with uninterrupted motion, and the outcome of selective Undo with a run that never received the omitted edit.

### Continuing a physical system after restore

Use the grip in [grip.ts](../../packages/motion/src/grip.ts) as a worked example. Each owner contributes to the same [Dynamics snapshot](../../packages/motion/src/dynamics.ts). A new editable relationship goes through [applyEdit](../../packages/motion/src/operations.ts) so live execution, [replay](../../packages/motion/src/history.ts) and [forks](../../packages/motion/src/fork.ts) all validate the target and apply the same operation. Use the world's [physical time](../../packages/motion/src/time.ts) for deadlines. Restoring on a different host clock changes that mapping once.

1. **Capture what determines the next step.** A pull saves its identity, anchors and joint handle. Rapier saves the joint itself. A moving pin keeps its goal and remaining travel. Contacts keep observations awaiting paint. Retain clock fractions, accepted choices and any evolving random state with their owners.
2. **Reconnect in the new solver.** Resolve native handles there. Derive geometry and scratch data from the saved material. A key and its original admission identify a sheet, and a cut interval identifies a piece within it. Replay preserves the admission of new material and checks each operation against its original targets.
3. **Keep the live host in charge.** Only the same hand can resume its pull. A camera follows the grip identity into the new solver. Motion publishes the result against current actions without replaying application callbacks. Each discarded solver releases its own joints, event queue and native world.

Compare the next pull, collision or wake against uninterrupted motion. A matching first image alone would miss a lost spring or an unpaid contact impulse. The [release rehearsal](../../packages/motion/example/rehearsal.ts) shows how to compare two futures through public observations, with no renderer or live input subscriptions in either branch.

## Independent lifetimes

```ts
type PanelKey = "context" | "badge" | "hook"
type Panel = {
  strip: HTMLElement; fits: Reading<RichCommit<PanelKey>>
  panel: HTMLElement; selection: Reading<string | null>
}

function monitor(hosts: Panel, device: Device, fill: Reading<number>) {
  const bumps = events<Impulse>(), linked = signal(true), light = signal(16)
  function equip(layout: Layout<PanelKey>) {
    return motion(layout, device, w => {
      w.use(follow("context"), grab("context"), vessel("context", { fill }),
        material("badge", { density: 755, cuts: [] }),
        solid("badge", { friction: 0.4, restitution: 0.1 }), grab("badge"),
        hold("hook"), lamp("hook", light), kick("context", bumps))
      w.select(linked, on => on ? [cord("hook", "badge")] : [])
    }, switches)
  }
  const html = elements<PanelKey>(hosts.panel, hosts.selection)
  const a = equip(rich(hosts.strip, hosts.fits))
  let b: World<PanelKey>
  try { b = equip(html) } catch (error) { a.dispose(); throw error }
  const ref = (key: PanelKey) => (node: HTMLElement | null) => {
    return node === null ? undefined : html.bind(key, node, "stable")
  }
  return {
    meterRef: ref("context"), hookRef: ref("hook"), badgeRef: ref("badge"),
    release: () => linked.set(false), light,
    doubleTap() { const tap = impulse(0.06, 0); bumps.emit(tap); bumps.emit(tap) },
    close() { a.dispose(); b.dispose() }
  }
}

function dashboard(hosts: Panel, device: Device, store: { used: number; capacity: number }) {
  return monitor(hosts, device, observe(() => {
    if (!(store.capacity > 0)) throw Error("The gauge needs a positive capacity")
    const fraction = store.used / store.capacity
    if (!(fraction >= 0 && fraction <= 1)) throw Error("Usage is outside capacity")
    return fraction
  }))
}
```

`use` installs rules and returns their shared removal function. Keys refer to this layout's current bindings. React 19 calls the returned cleanup on unmount. Installing before refs attach is valid. Rules await all their placements, suspend on removal and resolve fresh bindings on return. Reject duplicate live bindings and conflicting owners. A cleanup can release only its own binding. Air and populations must be installed in that world before use. Remove their dependents first.

`select` replaces just its rules on change. Prepare and validate before releasing the previous installation. Report failure with the source and retain the previous rules. Several relationships can exert force. One source prescribes fill in [0, 1]. Changing it leaves grips, fluid history and attachments intact. Releasing a drive cannot recall delivered impulses.

Grab the tag and set it swinging. Cut the cord by setting `linked` to false. The hook keeps the lamp. Gravity and the tag's existing momentum determine entry. Drag the vessel aside and the tag misses. There is then no buoyant reaction, displaced volume or splash. Change only the lamp and the reflected image changes while the water follows the same trajectory.

The network queue puts sent packets and retries in independent populations. The host maps observed queue depth to the position of a gate and keeps the exact count readable. Moving the gate displaces air. Both populations read and disturb the same field. Withdraw the two exposures to isolate the populations while retaining gravity, the gate and all existing packets. Withdraw the emitters instead and only future launches cease.

```ts
function queue(w: World<"out" | "retry" | "backlog">, sent: Stream<Launch>, delayed: Stream<Launch>) {
  const flow = air({ density: 1.2 })
  const leaf: Face = { area: 1e-4, drag: 1.2, offset: [0.002, 0], normal: [0, 1] }
  const a = population({ mass: 8e-7, face: leaf })
  const b = population({ mass: 9e-6, face: { ...leaf, area: 3e-5, drag: 0.9 } })
  w.use(flow, a, b)
  const stopLaunching = w.use(emit("out", a, sent), emit("retry", b, delayed))
  const stopCoupling = w.use(expose(a, flow, drag), expose(b, flow, drag))
  const gate = { key: "backlog", face: { ...leaf, area: 0.002 } } as const
  w.use(follow(gate.key), grab(gate.key), expose(gate, flow, drag))
  return {
    stopLaunching, stopCoupling,
    presentation: w.presentation,
    backlogWake: (frame: Frame) => frame.velocity(flow, [0.3, 0.1])
  }
}
```

The proposed `backlogWake` example uses `flow` as shorthand. A live frame query needs [a reference to the installed medium](schema-design.md#4-separate-a-well-formed-link-from-a-live-one) in that world.

## Contributing a physical relationship

Start with the simplest model containing the mechanisms the result needs. Compose and tune that one implementation. Reuse a solver when it already provides the relationship. Composition and cost come first, then visual quality, then additional precision. Substituting a cheaper response before the full physical baseline exists, or recognizing a particular material pair to create a bespoke effect, requires Brandon's explicit approval.

**One worked extension.** Give an exposed patch its projected area, drag coefficient and point velocity including rotation. Sample gas density and velocity there. The drag law returns the force on that patch and the maximum velocity slope. For relative speed `s`, the magnitude is `ρ C A s² / 2` and the slope is `ρ C A s`. Use the same law on the gate and on each member of a batch. Swap mass and area between two populations while keeping their ink. The response follows the material. A new source of warm air changes the sampled gas without knowing about either population.

```ts
const drag: DragLaw = (area, gas) => {
  const [u, v] = gas.velocity, [x, y] = area.velocityAtPoint
  const gain = gas.density * area.projected * area.drag * Math.hypot(u-x, v-y)
  return { force: [gain * (u-x) / 2, gain * (v-y) / 2], slope: gain }
}

function wind<K>(pairs: Pairs<K, Patch, Gas, DragResult>, law: DragLaw) {
  return exchange(pairs, law)
}

function conduction<K>(contacts: Pairs<K, Surface, Surface, Heat>, conductance: number) {
  return exchange(contacts, (a, b) => ({
    watts: conductance * (b.kelvin - a.kelvin), wattsPerKelvin: conductance
  }))
}
```

`expose` supplies `wind` with moving patches and gas samples. It computes the world point from the local offset, and its velocity from centre velocity plus angular velocity crossed with that arm. Project area along the relative flow using the rotated unit normal (zero force at rest). The pair captures the application point before the law runs and builds the load from that point, the returned force and its slope. Keep the gas cell indices and interpolation weights with the sample so the reaction uses exactly the same stencil. Weights must reproduce the point as well as sum to one. A boundary takes the missing reaction if the stencil crosses it. The law needs no grid access.

`exchange` evaluates each pair once per trial step. `maxSeconds` limits that pair. The ledger combines rates at common endpoints before accepting a step, since several individually stable loads can jointly overshoot. After rate limiting and any resampling, the owner commits the accepted result once through that pair. The commit records one signed transfer between its endpoints. For heat, positive watts flow into the first surface. For drag, the ledger derives the impulse and reaction from one load and uses the centre and stencil bound at sampling. After the solve it accounts for work using both endpoints' velocities. A transfer carries mass, momentum, energy and displaced volume together. Each exchange owner defines the admissible inputs, result and paired commit for its quantity. A load cannot stand in for a heat flow.

| Stage in one physical interval | Contributor obligation |
| --- | --- |
| Admit | Validate dependencies in this world. Declare owned state, required physical inputs and units, outputs, exclusive claims and lifetime. Use metres, kilograms, seconds, radians and kelvin. Declare local or world coordinates. Resolve screen scale at the adapter. Reject invalid settings and nonfinite updates at the input boundary. Ordinary motion, including inversion, must leave a defined state. |
| Sample | Advance elapsed time under previous inputs. Apply ordered commands at their dated boundary. A batch shares one instant. A value can coalesce. Every event goes to its then-active listeners exactly once. Trace an event sent to a suspended rule as skipped. Start from a specified support pose before a local release, independent of whether the surrounding air sleeps. |
| Exchange | Read one frozen state. Sample moving points, overlap and field cells in a common frame. Give each contribution a destination. Bound the **assembled** explicit rates using both endpoints, effective mass, lever arms, slope and transport limits. Divide the interval together and reassess after contact. Use the rigid solver's own implicit constraint when it supplies the same law. |
| Commit | Reduce simultaneous loads in stable source and material order. Apply one impulse at the patch and the opposite impulse through the sampling weights in the gas. Include torque about each centre. Account for work at actual velocities. Only the receiving system writes its state. Resolve contact, material transfer and reaction on the same physical interval. Publish solved impulses and actual contact times for subsequent responses. |
| Present | Publish a consistent completed sample. Keep large arrays with their owner. Lend spans only within a step or draw. A frame references the last accepted sample until replaced by a newer acceptance, invalidated by failure or disposed. Stale retains the previous physical sample. Copy small readings for retention. Reject expired frames, unregistered media and points outside the sample. Observing cannot advance time. |

The world balances each accepted exchange. A drive, incoming mass or fan can supply momentum and work. At fracture inherit point velocity and angular motion. Pay for separation, damage, heat and emission once from available work and stored energy. Material leaving the domain exports its remaining balance. Crossing the screen cannot fund an earlier impulse.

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
- [Crosswind 0.7.0 at 973863977](README.md#replay-the-retired-station) used its own measured React spans. It did not prove binding an existing React button. [The carriage comparison](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/design-docs/motion/architecture.md#f09--what-recomposition-changed) found that even a changed button label moved a pin. Its wake changed tracer flight by less than a pixel. The [sealed tank](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/src/motion/liquid.ts) proved feedback, leaving immersion and open water to prove separately.
- [Timing two Three.js views](README.md#cost-of-two-active-views) required a distinct measurement from checking their pixels. The resting views scheduled no frames. Compare at the same workload. A callback measurement cannot establish GPU completion or a portable frame budget.

## Check the examples

From the repository root, type-check every TypeScript block on this page together. The declarations describe the proposed surface. There is no runtime in this document.

```sh
(
  set -e
  dir=$(mktemp -d ./motion-check.XXXXXX)
  trap 'unlink "$dir/example.ts" && rmdir "$dir"' EXIT
  awk '/^```ts$/ {code=1; next} /^```$/ {code=0} code' design-docs/motion/production-api.md > "$dir/example.ts"
  pnpm exec tsc --strict --noEmit --target es2022 --module esnext --moduleResolution bundler \
    --lib es2022,dom --skipLibCheck "$dir/example.ts"
)
```

<details>
<summary>Proposed types and signatures</summary>

```ts
import type { FlexStripFit } from "@promptctl/rich-js"
import { runInAction } from "mobx"

type Vec = readonly [number, number]
declare const unit: unique symbol
type Impulse = Vec & { readonly [unit]: "N s" }
type ControlPoint = Vec & { readonly [unit]: "control" }
declare function point(u: number, v: number): ControlPoint
declare function impulse(x: number, y: number): Impulse
type Stop = () => void
interface Reading<T> { get(): T; subscribe(refresh: () => void): Stop }
interface Stream<T> { listen(receive: (event: T) => void): Stop }
declare function signal<T>(initial: T): Reading<T> & { set(value: T): void }
declare function observe<T>(mobxSelector: () => T): Reading<T>
declare function events<T>(): Stream<T> & { emit(event: T): void }

type Stamp = { revision: number; selection: string | null }
type Action = { generation: number; activate(): void }
type ActionAt<K> = (key: K, row: number, column: number) => Action | null
type Geometry = { cellPx: Vec; originPx: Vec }
type RichCommit<K> =
  | { state: "pending" }
  | { state: "failed"; revision: number; error: Error }
  | Stamp & { state: "ready"; fit: FlexStripFit<K>; geometry: Geometry; action: ActionAt<K> }
type Layout<K> = { kind: "rich"; root: HTMLElement; commits: Reading<RichCommit<K>> } | Elements<K>
type Elements<K> = {
  kind: "elements"
  root: HTMLElement; selection: Reading<string | null>
  bind(key: K, node: HTMLElement, action: "stable" | Reading<number>): Stop
}
declare function elements<K extends string>(root: HTMLElement, selection: Reading<string | null>): Elements<K>
declare function rich<K extends string>(root: HTMLElement, commits: Reading<RichCommit<K>>): Layout<K>

type Breakup = { kind: "shatter"; front: "left-to-right" | "right-to-left"; speed: number }
type Ink = { kind: "scramble" }
type Arrival = { kind: "assemble"; supply: "new" | "recover"; ink?: never }
type Trigger = "firstOpening" | "lastBreak" | "cold"
type Chain = { kind: "chain"; exit: Breakup; at: Trigger; enter: Arrival }
type Transition = "instant" | Breakup | Arrival | Chain
type Policy = Readonly<{ transition?: Transition; ink?: Ink | "instant" }>
type Policies<K extends string> = Readonly<{
  defaults?: Policy
  byKey?: Readonly<Partial<Record<K, Policy>>>
}>
declare function shatter(options: Omit<Breakup, "kind">): Breakup
declare function assemble(options: Omit<Arrival, "kind">): Arrival
declare function scramble(): Ink
declare function chain(exit: Breakup, at: Trigger, enter: Arrival): Chain

interface Device { dispose(): void }
declare class MotionError extends Error { readonly source: object }
type Report =
  | { kind: "fault"; error: MotionError }
  | { kind: "skipped"; revision: number; reason: string }
declare function three(report: (event: Report) => void): Device
interface Frame {
  readonly revision: number // Accepted host revision
  readonly sample: number
  velocity(medium: Air, at: Vec): Vec
}
type Presentation =
  | { state: "pending" | "disposed" }
  | { state: "current"; frame: Frame; activity: "running" | "idle" }
  | { state: "stale"; previous: Frame | null; error: MotionError }
  | { state: "failed"; error: MotionError }
// [LAW:types-are-the-program] Cleaning up a binding, editing it and replaying
// a committed edit require different capabilities.
declare const installation: unique symbol, operation: unique symbol, receipt: unique symbol
type Installation<K> = Stop & { readonly [installation]: (key: K) => void }
type Operation<K> = { readonly [operation]: K }
type Edit = { readonly [receipt]: true }
declare function replace<K>(group: Installation<K>, ...rules: Rule<NoInfer<K>>[]): Operation<K>
declare function strike<K extends string>(key: K, at: ControlPoint, push: Impulse): Operation<K>
interface Editor<K> {
  commit(first: Operation<K>, ...rest: Operation<K>[]): Edit
}
interface Recording {
  retain(edit: Edit): Stop
  undo(edit: Edit): void
  redo(edit: Edit): void
  dispose(): void
}
declare class HistoryConflict extends MotionError {
  readonly dependent: Edit | null
  readonly target: string
}
interface Checkpoint<K> {
  fork(): Fork<K>
  dispose(): void
}
interface Fork<K> {
  commit(first: Operation<K>, ...rest: Operation<K>[]): void
  advance(seconds: number): { readonly pieces: readonly {
    readonly key: K; readonly centre: Vec; readonly velocity: Vec
  }[] }
  dispose(): void
}
interface World<K> extends Editor<K> {
  record(options: { seconds: number; onGesture?: (edit: Edit, key: K) => void }): Recording
  checkpoint(): Checkpoint<K>
  restore(saved: Checkpoint<K>): void
  impulse(key: K, at: ControlPoint, push: Impulse): void
  use(...rules: Rule<K>[]): Installation<K>
  select<T>(input: Reading<T>, choose: (value: T) => Rule<K>[]): Stop
  batch(commands: () => void): void
  readonly presentation: Reading<Presentation>
  dispose(): void
}
declare function motion<K extends string>(layout: Layout<K>, device: Device,
  install: (world: World<K>) => void, changes?: Reading<Policies<NoInfer<K>>>): World<K>

// Rules carry the placement keys they require. The world resolves them locally.
declare const definition: unique symbol
type Rule<K> = { readonly [definition]: true; readonly keys: readonly K[] }
declare function follow<K>(key: K): Rule<K>
declare function free<K>(key: K): Rule<K>
declare function grab<K>(key: K): Rule<K>
type Setting = number | Reading<number>
declare function material<K>(key: K, sheet: { density: number; cuts: readonly number[] }): Rule<K>
declare function solid<K>(key: K, surface: { friction: Setting; restitution: Setting }): Rule<K>
declare function hold<K>(key: K, pin?: { speed?: Setting }): Rule<K>
declare function lamp<K>(key: K, intensity: Reading<number>): Rule<K>
declare function cord<K>(a: K, b: K): Rule<K>
type Anchor<K> = { key: K; at: ControlPoint }
declare function spring<K>(a: Anchor<K>, b: Anchor<K>,
  settings: { stiffness: Setting; damping?: Setting; length?: number }): Rule<K>
declare function kick<K>(key: K, impulses: Stream<Impulse>): Rule<K>
declare function vessel<K>(key: K, settings: { fill: Reading<number> }): Rule<K>

type Face = { area: number; drag: number; offset: Vec; normal: Vec }
type Air = Rule<never> & { kind: "air"; density: number }
type Population = Rule<never> & { kind: "population"; mass: number; face: Face }
type Launch = { count: number; velocity: Vec }
declare function air(settings: { density: number }): Air
declare function population(material: { mass: number; face: Face }): Population
declare function emit<K>(nozzle: K, into: Population, from: Stream<Launch>): Rule<K>
type Patch = Readonly<{ point: Vec; velocityAtPoint: Vec; projected: number; drag: number }>
type Gas = Readonly<{ velocity: Vec; density: number }>
type DragResult = Readonly<{ force: Vec; slope: number; at?: never }>
type DragLaw = Response<Patch, Gas, DragResult>
type Load = Omit<DragResult, "at"> & { readonly at: Vec }
type Surface = { kelvin: number }
type Heat = { watts: number; wattsPerKelvin: number }
type Response<A, B, T> = (a: A, b: B) => T
type BodyPoint = { id: number; centre: Vec }
type Stencil = readonly { cell: number; weight: number }[]
interface Ledger {
  impulse(body: BodyPoint, cells: Stencil, load: Load, seconds: number): void
  heat(a: number, b: number, heat: Heat, seconds: number): void
}
interface Pair<A, B, T> {
  readonly a: A; readonly b: B
  maxSeconds(rate: T): number
  commit(ledger: Ledger, rate: T, seconds: number): void
}
interface Pairs<K, A, B, T> {
  readonly keys: readonly K[]
  sample(visit: (pair: Pair<A, B, T>) => void): void
}
declare function exchange<K, A, B, T>(pairs: Pairs<K, A, B, T>, law: Response<A, B, T>): Rule<K>

function gasContact(body: BodyPoint, a: Patch, cells: Stencil, b: Gas,
                    maxSeconds: (rate: DragResult) => number): Pair<Patch, Gas, DragResult> {
  // [LAW:single-enforcer] The sampled point fixes the torque arm before any callback can move it.
  const [x, y] = a.point
  return {
    a, b, maxSeconds,
    commit(ledger, { force, slope }, dt) {
      ledger.impulse(body, cells, { at: [x, y], force, slope }, dt)
    }
  }
}
declare function expose<K = never>(subject: { key: K; face: Face } | Population, medium: Air,
  law: DragLaw): Rule<K>

function checkBoundaries(world: World<PanelKey>, first: Breakup, next: Arrival, flow: Air) {
  const pin = world.use(hold("badge"))
  // @ts-expect-error An installation has a lifetime but is not an edit to retain.
  world.record({ seconds: 10 }).retain(pin)
  // @ts-expect-error This placement does not belong to this fit.
  world.commit(replace(pin, free("other")))
  // @ts-expect-error A cleanup callback does not identify a rule installation.
  world.commit(replace(() => {}, free("badge")))
  // @ts-expect-error Coordinates cannot supply a physical impulse.
  world.commit(strike("badge", point(0.5, 0.5), point(0.1, 0.2)))
  // @ts-expect-error A proposed operation has no committed history.
  world.record({ seconds: 10 }).undo(replace(pin, free("badge")))
  // @ts-expect-error A receipt is not a saved state.
  world.restore(world.commit(replace(pin, free("badge"))))
  // @ts-expect-error Missing placement in this host
  world.use(grab("meter"))
  // @ts-expect-error A reading cannot deliver repeated equal impulses
  world.use(kick("context", signal(impulse(1, 0))))
  // @ts-expect-error A different run cannot be used as a trigger
  chain(first, chain(first, "cold", next), next)
  // @ts-expect-error The trigger must name an event on this departure
  chain(first, "unknown", next)
  // @ts-expect-error The policy owns ink, including on a chained entrance
  chain(first, "cold", { ...next, ink: scramble() })
  // @ts-expect-error Missing placement in this host
  const unrelated: Policies<PanelKey> = { byKey: { meter: { ink: "instant" } } }
  // @ts-expect-error Exposing a surface requires geometry
  expose({ key: "badge" }, flow, drag)
  expose({ key: "badge", face: { area: 1, drag: 1, offset: [0, 0], normal: [1, 0] } },
    // @ts-expect-error Rate of heat transfer cannot act as a force
    flow, (a, b) => ({ watts: 3, wattsPerKelvin: 1 }))
  // @ts-expect-error A force must have a point of application
  const load: Load = { force: [1, 0], slope: 1 }
  // @ts-expect-error A law cannot redirect the sampled force
  const redirect: DragLaw = (a, b) => ({ ...drag(a, b), at: [0, 0] })
  const stored: Load = { at: [0, 0], force: [1, 0], slope: 1 }
  // @ts-expect-error A stored load would also supply a point
  const reuse: DragLaw = () => stored
}
```

</details>
