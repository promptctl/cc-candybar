# Adding a physical system

Historical Crosswind exercise. See the [production API design](production-api.md) for new work.

**F02 · Contributor design for [the station](authoring.md).** Try adding a damper between two moving supports. It needs two velocities at the same instant and a way to give each end an opposite impulse. It needs no knowledge of the tow, the liquid, the label or the host. [Run that exchange](#try-a-new-relationship) below.

## What lives together

`mount` returns the `View` that owns **one independent layout** and its simulation. Rapier’s `World` is the rigid solver inside that simulation. At 60 columns the earlier React panel wrapped a control that RichJS kept on the first row. Only the panel should pull its control downward. A second camera on that panel can consume the same completed samples. Its paint rate has no say in physics.

| Owner | Data and lifetime |
| --- | --- |
| Application | A subject, its current reading and a stable action per operation on that subject. Share them across views. One `control` per use in a layout. Two placements may read the same subject. |
| Host adapter | One committed fit per revision. Fit entry key → placement, zero or more disjoint spans, local geometry and support. React measures untransformed slots after commit. RichJS 0.37 keeps `FlexStrip.fit` and the final anchored lines from the same draw. |
| View | Membership by placement, an input lifetime per admission, attachments and one world clock. A placement owns a set of physical pieces. Its first real slot establishes a body frame. |
| Physical solver | One body handle per physical piece, including each separate fragment. It alone updates pose, velocity and mass properties. Geometry is expressed relative to the body. Several fitted rectangles can move rigidly together. A fracture can give one drawing several bodies. |
| Presenter | One accepted picture per output. Preserve its revision, fit, transforms, clip, depth order and binding per action range together. Keep inert exit artwork separate from live targets. |

A support is a target in world space. Convert adapter lengths once at the boundary, starting at 480 CSS px/m for Crosswind. Cells and device pixels are display units. Use metres, kilograms, seconds, radians, x right, y down, positive rotation clockwise. Store local grip coordinates in the body frame. Body sites move at `v + ω × r`. Render each span with its own offset from the same frame. Empty space between spans has no surface. An observer can change zoom without changing a force.

## From a reading to a press

1. Reserve any [property claim](authoring.md#start-with-one-button) before subscribing. Subscribe once per attachment or host input. Plain constants, setters and MobX selectors supply **values**. Coalesce dirtiness, read a consistent committed value, and treat a missing fit entry or duplicate key as a failed update under step 6. Keep the last valid order. A change to the action binding immediately cancels its old press, even if the old operation returns before release. A percentage change alone keeps the binding.
2. Reconcile committed membership and support changes in input order. Refit on a changed reading, resize or validity deadline. For two uses of one subject, require two distinct placements from the author. Reject `[sample, sample]` under step 6. Compare physical geometry, so an unchanged support applies no new force. A redraw of the same order cannot restart an exit.
3. A present fit entry with an empty span list reports deliberate clipping. A member with no visible spans cannot act. With no previous slot, its attachments wait. Clipping an established body preserves motion and the last support where the host supplies no new target. An empty fit withdraws contact until spans return. When a grip loses its visible target, release the capture and grip. Layout alone supplies no contact force. Packed controls can cross in either order. Give physical participants the `solid` behavior to make their fitted spans participate in contact. Moving a support preserves that choice. A shuttle on a physical rail still hits an obstacle on the rail.
4. Removal ends the input lifetime immediately and releases capture. Attachments that require this member wait. In Crosswind the view closes a clip over the last visible image for 180 ms of simulation time. Keep the moving body isolated until the clip closes, then retire it. With no visible image retire immediately. The clip changes no collision geometry. A return before retirement can reclaim the body with its velocity, new artwork and a fresh input lifetime. After retirement, allocate from the new support.
5. Stage a picture from one committed fit and one completed world sample. Publish the hit map **after** the output commits the pixels. Invert its displayed transform at the pointer, test the actual clipped spans front to back and resolve the final anchor against that fit. A join retains its adjacent owners. Route only declared actions. For Candybar, resolve into the final cell ranges in `src/render/hit-map.ts` after undoing the transform. That map already owns gesture bindings. Recheck hover under a stationary pointer. Keyboard activation goes through the same current binding.
6. Press and release must agree on membership lifetime, target and action, with no intervening revocation, drag or stale display. Consume the press once. If presenting Inspect fails after pressing Send, retain the last accepted geometry and [apply the stale input rule](authoring.md#change-one-thing-in-flight). Report the cause through the affected output's status. Neither action fires. The world follows the latest valid layout even during a display outage. `view.frame` stays on the last successfully displayed sample until recovery. On the first presentation failure schedule one recovery attempt on the next display tick, even at rest. A second failure leaves the error visible until an input, resize or host restoration invalidates the display. Commit the latest valid picture to recover. A rejected layout needs a corrected fit before recovery. A late completion from an older request cannot publish over it.

The renderer's accepted layout in `src/renderer/presented-frames.ts` establishes what it sent. In `src/window-app/panel.tsx` the panel reports its revision after DOM commit. This second boundary matters for every independent output. A stale mirror cannot disable the other presenter.

## One clock, one step

Use a monotonic clock per mount. On a timed change, first finish elapsed whole steps under the old inputs. Carry fractional time across calls and suspensions while moving. Only entering rest discards that fraction. Apply the change at the next available step boundary, preserving arrival order for changes sharing that boundary. Take `h = 1/240 s` initially. Eight steps in 1/30 s and two successive 1/60 s intervals of four steps each must agree given the same dated inputs. Sampling a settled result or presenting it again consumes no time.

**Occurrences** take the ordered path even inside a value transaction. At emission snapshot each payload for each then-active attachment and its particular piece lifetime. Apply these at the boundary in sequence with attach, detach and membership operations. Resolve any earlier accepted impulse on its original body before allowing retirement. Update participation synchronously for subsequent inputs. Drain only after catching up. For example, a push exactly 3/240 s after the last completed step leaves those three steps unchanged and affects the fourth. An input emitted during a step waits for its completion.

| Between paints | Effect |
| --- | --- |
| Emit 0.06 N·s twice, detach the listener, emit again | Two ordered contributions totalling 0.12 N·s on the original active body in each listening view. If only the strip detaches, the panel receives the third push too. |
| Read the fill twice and present twice | Latest fill once per change. No impulse. No replay to an attachment that was waiting. |
| Cut the tow while a pointer holds the corner | Remove the joint at the boundary. The grip force at its local site still produces torque. Releasing the grip removes only that load. Velocity and spin survive both edits. |

The view drains boundary inputs **once per fixed step**. Then it runs one or more complete intervals within that step. Each interval reads its predecessor's completed state. Contributors get read-only samples and produce contributions. Only the receiving owner commits the reduction.

| Stage | Reads → writes |
| --- | --- |
| Boundary, once | Drain dated inputs. Update supports, dimensions, mass flux, constraints and impulses. The result is the initial state of interval 1. |
| Exchange, each interval | Freeze current body sites, materials and fields. Sample springs, grips, attraction, exposed surfaces and particles from that snapshot. Evaluate each relationship once per interval. Accumulate external work, paired loads and transport fluxes in separate destination buffers. |
| Advance, each interval | Reduce per site and cell, including torque at offset sites. Update populations and fields from their old buffers. Supply body impulses to Rapier, then solve joints and contacts once. Read its resulting velocities and contacts. |
| Feedback, each interval | Reconcile relative liquid motion against that body step using saved columns. Commit one reaction through the body owner. The next contact solve sees it. Account for contact work, change bonds, split or reunite pieces, transfer heat and construct emitters. |
| Publish, once | Expose the last interval's result. Geometry, normals and sources describe that revision. Invalidate the presenter. |

Distinguish commands with a causal order from simultaneous forces. Group contributions by destination and sum scalar terms in ascending value order. A bulk kernel can use a fixed traversal of physical cells and particle slots instead. Both orders are independent of relationship registration. Allocate rigid bodies in admitted layout order, and constraints by the resulting body indices, kind, anchors and parameters. Identical constraints are interchangeable.

The simulation clock divides the remaining time in a fixed step into the fewest equal intervals satisfying the assembled rates. Take one interval together, then reassess. A contact can change the next surface velocity before the fixed step ends. For each such interval, the full output of Feedback, including new debris, supplies the next Exchange snapshot. The example's `advance` gives this order. Every solver gets the same interval duration. An occurrence belongs to one boundary. Continuous loads apply over each subinterval. A single damper's limit need not hold for a network.

## Try a new relationship

A relationship reads two sites at the start of the same interval. Each site can be a point on a body, a moving support or a pointer. Sample the world position and point velocity including spin. Apply the force at the first site, with the opposite reaction at the other. For an external support, account for that impulse as external exchange. At a body, the lever arm also gives torque.

Here a spring reads displacement and a damper reads velocity. For a grip or a spring following a support, bind both functions to the same sites. Change one binding while the other continues. The projection below works on each Cartesian component separately for an isotropic spring and damper.

```ts
type Site = Readonly<{ position: number, velocity: number }> // m, m/s on this axis
type Ends = Readonly<{ a: Site, b: Site }>
type Load = (ends: Ends) => number // N on a along this axis

function damper(kgPerSecond: number): Load {
  return ({ a, b }) => kgPerSecond * (b.velocity - a.velocity)
}

function spring(newtonsPerMetre: number): Load {
  return ({ a, b }) => newtonsPerMetre * (b.position - a.position)
}

function transfer(sites: Ends, forces: readonly Load[], seconds: number) {
  // [LAW:dataflow-not-control-flow] Read one snapshot, then reduce in canonical order.
  const loads = forces.map(read => read(sites)).sort((x, y) => x - y)
  const impulse = seconds * loads.reduce((sum, load) => sum + load, 0)
  return { impulseA: impulse, impulseB: -impulse } // N·s
}

// [LAW:one-source-of-truth] Only the completed interval supplies the next sites.
function advance<S>(start: S, h: number, count: number,
                    interval: (current: S, seconds: number) => S): S {
  let current = start
  for (let i = 0; i < count; ++i) current = interval(current, h / count)
  return current
}

const first = damper(0.12), second = damper(0.36)
const mass = { a: 0.005, b: 0.020 } // kg
const before: Ends = {
  a: { position: 0, velocity: 0.6 },
  b: { position: 0.1, velocity: 0.1 }
}
const h = 1 / 240
const pair = transfer(before, [first, second], h)
const va = before.a.velocity + pair.impulseA / mass.a
const vb = before.b.velocity + pair.impulseB / mass.b
const after: Ends = {
  a: { position: before.a.position + va * h, velocity: va },
  b: { position: before.b.position + vb * h, velocity: vb }
}

function near(actual: number, expected: number) {
  if (!(Math.abs(actual - expected) < 1e-12)) throw Error(actual + " != " + expected)
}
near(pair.impulseA, -0.001)
near(pair.impulseB, 0.001)
near(va, 0.4)
near(vb, 0.15)
near(transfer(after, [first], h).impulseA, -0.000125)
near(mass.a * va + mass.b * vb, 0.005)
near((mass.a * va ** 2 + mass.b * vb ** 2) / 2, 0.000625)

// The second interval reads the updated velocities. Reusing the initial sites gives 0.5.
const result = advance(before, h, 2, (sites, dt) => {
  const { impulseA, impulseB } = transfer(sites, [first, second], dt)
  const move = (site: Site, dv: number) => {
    const velocity = site.velocity + dv
    return { position: site.position + velocity * dt, velocity }
  }
  return { a: move(sites.a, impulseA / mass.a), b: move(sites.b, impulseB / mass.b) }
})
near(result.a.velocity, 0.425)
near(result.b.velocity, 0.14375)
near(transfer(before, [spring(3), first], h).impulseA, 0.001)
near(spring(3)(after), 0.296875)

// Two small loads together change the result. Adding each to 1 separately loses both.
const small = () => Number.EPSILON / 2, large = () => 1
for (const order of [[large, small, small], [small, small, large]]) {
  if (transfer(before, order, 1).impulseA !== 1 + Number.EPSILON) {
    throw Error("lost a simultaneous load")
  }
}
```

Here is how to bind the functions with the [author API](authoring.md). This axial binding uses the x component at each control's center. The view resolves sites at each interval. Detaching removes only the selected relationship.

```tsx
declare function axialLoad(a: Control, b: Control, force: Load): Contribution

function couple(view: View, a: Control, b: Control) {
  const low = view.attach(axialLoad(a, b, first))
  const high = view.attach(axialLoad(a, b, second))
  const returnSpring = view.attach(axialLoad(a, b, spring(3)))
  return { soften: () => high.detach(), low, returnSpring }
}
```

For the single interval with both dampers alone, kinetic energy fell from 1.0 to 0.625 mJ. The relative speed multiplier in this explicit step is `1 − h Σc (1/mₐ + 1/mᵦ) = 0.5`. Keep this multiplier nonnegative to avoid overshooting in a purely dissipative pair. The assembled solver evaluates its own bound for connected loads. The drawing code stays unchanged.

[Run the exchange and check both documents together](authoring.md#check-the-examples).

## Where a new system fits

| Addition | Change | First need |
| --- | --- | --- |
| A material | Supply mass, area, contact friction, heat capacity or optical properties (including the distinct optical roughness) to the mechanisms that use them. Swap properties under identical styling to separate appearance from behavior. | Body mass in F03, surface contact in F04 |
| A relationship | For a force defined by sampled displacement or speed, bind a load like the damper. For a geometric restriction on admissible motion, give the rigid owner a constraint with endpoint handles and anchors. A pin transfers reaction to the support. | Follow and grip in F03, tow and rail in F04, contributor trial in F09 |
| A solver | Own its state, step and convergence checks. Define the sites or cells it samples and the paired exchanges it contributes. Add the necessary dependency to the step order once. | Air in F05, bulk transport in F06, liquid in F07 |
| A presenter | Consume completed geometry, content and optional light data. Stage and acknowledge its own picture and route its own actions. | Two layouts in F03, shared optics in F08 |

**Air and populations.** Store a grid's mass and x/y momentum in contiguous arrays with separate current and next buffers. Advect through shared faces with opposite fluxes into neighbors. A fan supplies momentum. Open faces carry it out. A moving vane's surface samples local air relative to its site velocity. Deposit the opposite of each surface impulse back to cells with the same normalized interpolation weights. A held vane passes its reaction to the hinge. A free one turns. Removing it leaves the existing wake to evolve.

The [air implementation](../../src/motion/air-grid.ts) uses a 16 cm deep isothermal slab, 4 cm cells, 1.2 kg/m³ ambient density and a pressure wave speed of 2.5 m/s. This deliberately compressible material makes wakes and two-way transport tractable at UI scale. It cannot predict atmospheric acoustics. The [Rusanov flux](https://docs.mfem.org/html/classmfem_1_1RusanovFlux.html) smooths fine vortices. At every exposed span edge the [drag equation](https://www1.grc.nasa.gov/beginners-guide-to-aeronautics/drag-equation/) uses the windward projection of that patch and the local relative velocity. Use [matched velocity interpolation and force spreading](https://arxiv.org/abs/1701.07169) to exchange momentum. Here the weights are bilinear. A fan supplies a world-directed force in newtons at a fixed or attached site. A cropped cell carries its mass and momentum out. A new one starts at ambient.

The transport rate bounds wave travel on both axes. Add the largest assembled drag rate on a cell and the participating bodies' translational and angular rates. Leave a 20% margin for this exchange and bound patch travel to half a cell. Joint and grip rates can require shorter intervals. [Air trials](../../test/integration/motion-air.test.ts) reconstruct the impulse balance from probes, independently of the visualization.

**[Tracer populations](../../src/motion/particles.ts).** One mixed emission appends once per active listener after catching up under old inputs. A point inherits the nozzle's translation and rotation. The outlet supplies the entering mass and kinetic energy. Positions and velocities occupy a contiguous active prefix. Compaction keeps launch order and releases retired material and ink references. A stable snapshot copies only the live range.

Use the same drag and grid reaction as a vane, with constant projected area per point. The largest independent drag rate `k/m` adds to the rate bound. Each cell already receives the sum of its deposits. Drift at the initial velocity over the solids' short interval. Apply gravity and gas impulse for the time up to first contact or exit. Withdraw the unused part of the opposite deposit from the same grid sites before transport. Sum impulse times midpoint velocity separately for each cause. The gas source samples its local velocity at both ends to estimate fan work. The [tests](../../test/integration/motion-particles.test.ts) reconstruct the tracer energy budget and independently compare gas delivery with both the vane and population. This is a dilute cloud. Direct grain collisions and aerodynamic torque on fibers would need further state.

**[Collection](../../src/motion/sweep.ts).** A solid collects a point on first contact. Sweep relative to the fitted rectangles using the solved endpoints, linear translation and the shorter rotation over each interval. Intersect [box slabs](https://www.pbr-book.org/4ed/Shapes/Basic_Shape_Interface) and subdivide the curved local path until its chord error is at most 0.1 μm. The precise view edge can be closer than the last gas face. The earlier crossing wins, with an open edge winning ties. Initial overlap counts as a hit.

Resolve impacts from all fields in order at the end of the interval. At the local contact site, equalize both velocity components using the point and body inverse masses and the body's rotational response. The body receives the paired impulse, the collected mass leaves at its resulting velocity and the next interval sees the recoil. This is an open collector, with no stored payload. Record departing energy and the work of capture separately. The split assumes short intervals compared with body turns. The load on the shuttle stop continues to describe rigid contacts alone.

**[Moving liquid](../../src/motion/liquid.ts).** A 300 × 50 mm sealed chamber with configurable breadth (default 4 mm) rides on the same body. The fill fraction sets water mass `m` at 1000 kg/m³. [Staggered shallow-water equations](https://users.ime.usp.br/~pedrosp/courses/polimi-cgfd/lectures/06-finite-volumes/notes.html) transport the mean depth across each of 19 interior faces between 20 columns. Each face can draw half a column's available volume and occupy half its neighbor's remaining headroom in one interval. The two end faces are sealed. Gravity, the change in vessel velocity projected on its floor and linear drag (6 s⁻¹) drive relative flow. This is a [coupled shallow tank](https://www.sciencedirect.com/science/article/pii/0165212594900213) for horizontal translation and mild tilts up to ±0.16 rad. The constant mean depth sets wave speed in this linear model. Near dry patches and the lid, the volume bounds keep the water aboard but wave timing loses accuracy. A grip can take the tank past the shallow range. Project gravity along the tank and use the magnitude of its normal projection for pressure toward the lower wall. At vertical that pressure vanishes. Past vertical, depths measure from the opposite wall. This continuation preserves column volumes and axial flow. The gauge scales the resulting distribution to the fitted spans. Changing type never changes the chamber.

Rapier carries `M = dry mass + m` once through its additional mass. Along the rail total momentum is `M V + q`, with shell velocity `V` and relative liquid momentum `q = m Σu/20`. At zero elapsed time an axial impulse accelerates the dry shell and the two wall half cells. Interior faces retain their world velocity. Fill in proportion to available space, diluting relative motion. Drain proportionally, carrying material through a center port at shell velocity in both directions. Transfer lost relative momentum to the shell. Explicit detachment drains through the same port before removing the chamber.

After contacts and particle collection give trial velocity `V*`, solve the columns from the **same saved state** under the trial wall acceleration. Recompute `V = V* − (q_new − q_old)/M` and repeat from that saved state until the residual fits the physical tolerance. Commit the columns once and apply `−Δq` once to the free axis. If the iteration budget is exhausted, stop this simulation and report a solver failure with its residual. Keep the last completed picture stale and retire the failed solver. Do not replay the contact. A fixed support absorbs its share of the reaction. This split corrects velocity after the pose step. Position responds on the next step. With 30 g aboard including shell, `V* = 0.30 m/s` and `Δq = 0.0006 N·s`, expect `V = 0.28 m/s`. Check independently from column centroids against empty and rigidly carried controls. Tracking the transverse fall during a flip or angular flow would require additional state.

The [controlled comparisons](../../test/integration/motion-liquid.test.ts) include a passive arrest. The split applies the arrest to the loaded mass before returning the relative-flow impulse. For a co-moving payload striking a fixed stop with restitution `e`, the kinetic energy ratio in the short-interval limit is `e² + (1+e)² × mobile/immobile`. Restrict full capacity divided by dry mass to `(1−e)/(1+e)` so this arrest cannot add energy. The two wall half cells give additional margin. This bound belongs to this coupling method.

**Elasticity, fracture and reassembly.** Store rest lengths, stiffness, failure work and stored strain energy on bonds between material sites. Extension gives opposite restoring forces. A magnetic field can attract susceptible sites regardless of the text. Breaking bonds separates connected pieces. Give each the parent velocity at its centroid, including spin, and distribute mass and inertia from the same geometry. Resolve any additional separation impulses in balanced pairs using available energy.

For a head-on impact at a stationary stop, take a 20 g plate entering at 0.4 m/s and rebounding at −0.2 m/s. The stop takes 0.012 N·s and does no work. Of 1.60 mJ initially, 0.40 remains in rebound. The contact owner allocates the 1.20 mJ loss **once**.

| Destination | mJ | Independent check |
| --- | ---: | --- |
| Kinetic energy returned to the pieces | 0.10 | Two collinear 10 g pieces at −0.3 and −0.1 m/s carry the same net momentum and 0.50 mJ together. |
| Broken bonds | 0.30 | Retire the damaged bonds. |
| Heating | 0.70 | Divide by heat capacities to obtain temperature changes. |
| Direct flash | 0.10 | A brief source draws this allocation once. |

This example starts unstrained. For a coupled collision, balance the solved group once, including rotation, changes to stored elastic energy, motor work and moving boundaries. Exclude losses already spent elsewhere and numerical residuals. Record any unresolved balance on the group as unallocated energy with its cause. Only known losses can fund an effect. A chip leaving carries its own mass, momentum, kinetic and thermal energy out. Emitting debris subtracts it from the parent. An external heater or motor may add work explicitly.

Clip the outgoing impression into inert material pieces. Keep one live, accessible control at the support while the artwork is disjoint. A new label or action updates that control. Rebuild by driving the sites toward the latest support with external work, rebond on capture and account for remaining relative motion. Retire the impressions and display the current label. During and after reassembly only one control can act.

**Heat and light.** Transport heat between sites by temperature difference, conductance and elapsed time. In Feedback, read a single temperature snapshot and apply each transfer as a paired debit to the donor and credit to the receiver. Cooling to ambient is outgoing energy. Thermal radiation draws from the emitter's heat once. Build all light sources from the same completed geometry. Accumulate incident radiance in linear light with distance falloff and occlusion. Evaluate reflection and transmission with the receiving material and the current surface normal. Moving a lamp changes a neighboring card's shadow without changing a trajectory. Presenting a second view of a hot piece cannot spend more heat.

## Runtime and delivery

F03 needs the package boundary, input and presentation lifetimes, one fixed-step clock, the two adapters and **one** rigid owner. Start with Rapier 2D for the first moving body. Initialize its embedded WASM once per loaded runtime and create one world per mount. Until ready, keep the view pending and attachments waiting. Surface initialization errors. Free each world on disposal. Keep application declarations and optional MobX bindings outside the solver. Put each further abstraction into the package with the first use in the table.

- **Scale.** The earlier rail study (Lit `candybar-physical-motion-hmcb.m77`) found a false hit across 3 CSS px. Start with Rapier's `lengthUnit = 0.08` at the stated scale. Repeat the near miss, a true hit and a removed stop at UI size. Measure callbacks and presentation separately. Its 1.2 ms p95 for both views’ JS animation callbacks excluded paint.
- **Scheduling.** Use the display's clock and one cancellable wake per world. For a hidden document driving a visible panel, reuse the timer path of `scheduleAnimation` in `src/render/animation-scheduler.ts`. An explicit suspension pauses simulation time. Bound catch-up after an unsignalled stall to 100 ms and count the omitted time as suspended. Report comparisons across normal cadences within that bound.
- **Rest.** Sleep when loads balance, speeds and field changes are below the system's physical tolerances, and exits and input queues are empty. Use `frameDeadline` (`src/render/frame-deadline.ts`) for the earliest layout validity including hidden holds. Wake on a changed source, command, layout or interaction. Start elapsed time at wake. The [one recovery attempt](#from-a-reading-to-a-press) belongs to the presenter, independent of physics sleep. Disposal invalidates pending completion tokens, cancels work and capture, unsubscribes, releases resources, publishes detached and disposed states once and ends observation.
- **Residency.** Keep coupled state on CPU, including WASM. Transfer changed geometry, normals, materials and sources to a shared GPU renderer at presentation. F08 compares Three.js with direct drawing for a shared illumination pass. Batch by world with isolated targets. Reuse device resources across controls and release them with their owner. Stage asynchronous results by output, world and revision. Discard superseded results before display. Measure upload, compute and actual drawing. Avoid a GPU round trip in the step.
- **Host constraints.** The runtime probe (Lit `candybar-physical-motion-hmcb.g3a`) measured 16 WebGL contexts shared across panels on one machine. WebGPU compute readback left drawing unproven. The local script policy in `src/window-app/index.html` now allows embedded WASM. Bundle it with the local script for the packaged page. The probe's file URL could load classic scripts but failed sibling module imports and fetches. Use the main thread without requiring shared memory or a worker. Surface unavailable graphics capabilities on the presenter.

## F09 · What recomposition changed

**Choose the solver before the exchange boundary.** Rapier already solves resistance between two moving anchors. Its zero-stiffness spring gave 0.510 m/s relative speed after 250 ms for 0.2 and 0.4 kg starting 1 m/s apart in speed with 0.36 N·s/m resistance. The continuous model predicts 0.509 m/s. It handles both torques together with contact. That made the explicit rate calculation above unnecessary for this relationship. At zero stiffness and zero damping the installed solver instead locked the axis. Detach to turn a damper off.

**Make changing a group of relationships as easy as changing a value.** Swapping a lamp mount, freeing the stop, enabling a damper and cutting the tow needed the same subscription and lifetime management. The example dates each swap with a single view batch. Other attachments and the bodies survive. A production author should be able to express that ownership directly. The stop needed ordinary contact, drag, a pin or rail and a lamp in local coordinates. No collision logic knew it was a carrier.

**A release and an initial position are different commands.** Free rails cannot position a carriage along their axis. Start on the pin and release before enabling sustained fans. In the flex layout even “Inspect” replacing “Send” moved the pin about 3 px. The controlled comparison released 100 ms into the tow, after that refit. Both variants first showed contact in the same 25 ms sample per layout. After another 175 ms the released carriage had moved 35 mm on the strip and 42 mm in flex. The pinned one held. The water profiles differed by up to 6 mm. Holding the lamp at its earlier horizontal position at the same instant changed pixels on A17.

The unsupported fiber launched above contact moved only 0.034 and 0.076 mm differently after 75 ms. The wake was measurable. To make the wake visible in a later study, first choose the tracer scale and conditions under which a trajectory change spans several screen pixels.
