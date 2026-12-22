# Physical motion for an existing UI

**Proposed TypeScript API.** Keep the control you already have. Give its drawing physical behavior. The host decides where it belongs and what it does. The simulation decides where its material is. The presenter records what the user could actually see and operate.

Start with an existing build button. Invoke this once on mount and call the returned function on unmount.

```ts
function moveButton(button: HTMLButtonElement, device: Device) {
  const row = button.parentElement
  if (!row) throw Error("Mount the button in its row first")
  const layout = elements<"build">(row)
  layout.bind("build", button, "stable")
  const world = motion(layout, device)
  world.use(follow("build"), grab("build"))
  return () => world.dispose()
}
```

Move a sibling. The button chases its layout target. Grab the edge, change the row order, then release. The grip ends at the old material point, with the body still moving toward its new target. The original button retains focus and activation.

The examples share [one set of proposed types](#check-the-examples). They type-check independently of the prototype.

## The hard case first

A renderer switch changes a whole drawing. The bar has several rows. Each segment is an independent piece of material. The new fit can have a different number of segments.

```ts
const exit = shatter({ front: "left-to-right", speed: 0.5 })
const enter = assemble({ supply: "new", ink: scramble() })
const switches: Changes = { exit, enter, replace: chain(exit, "lastBreak", enter) }
```

Pass `switches` when mounting a layout. Its first fit appears immediately. Subsequent **committed** revisions choose exactly one operation for the layout. A selection changing to null exits, null changing to a selection enters, and changing between two selected drawings replaces. An omitted operation snaps to the committed state. Changes within a selection update the fit, including its reading, width, order and membership. Ignore stale revisions. A request awaiting a destination fit leaves the current selection live.

- Each replacement binds the trigger to its own departure. The front moves through each row from the left. A press loads one support, rupture travels out from its middle and reaching the tip loads its neighbor. The final support beginning to break starts the incoming left edge on that tick. Speed multiplies the speed of propagation at nominal load. It leaves gravity, cooling and arrival alone.
- Substitute `firstOpening` to start sooner or `cold` to wait for the last ember. All three still enforce local clearance. Intersect each incoming footprint with **remaining attached** material at the current fit. A formerly clear footprint may be blocked after reflow. Loose chips travel across regions. They can collide. They reserve no layout space.
- An exit alone leaves empty space once debris cools. An entrance alone can draw material from outside. New supply accounts for incoming mass and work. Recovery instead attracts eligible loose material, keeps its velocity and heat, and leaves a gap while material is missing.
- At actual retirement, freeze the outgoing impression including partial glyph resolution. A queued exit sees 2,944 if a reading advanced from 1,204 to 2,944 before retirement and then to 3,379. Detached material keeps that imprint. Incoming material samples live ink, including the latest reading and scramble progress. A glyph across two pieces is clipped twice. A gap has no ink.
- A new selection supersedes pending starts and future supply. Cancel their waits. Transfer any partially attached material to the next departure, with its current mass, pose and motion. Already released matter stays in the world. The first opening requires a free receiving footprint, last break requires no remaining unbroken support and cold additionally requires no remaining hot debris from that departure. Empty sets satisfy these last two tests immediately. A replacement with no surviving support can still wait for cooling.

**First production capability.** Animate one existing keyed control through a Three.js scene. Prove the seam immediately with two independently moving pieces of the same fitted drawing. Use measured geometry, supplied cuts and real rigid motion. Change a wide glyph while one piece is still in flight. Resize, interrupt, switch the action and release the old drawing. One panel must still light, pick and retire correctly. Vary only the ink and compare material trajectories. This tests representation before a fracture model chooses the cuts. It earns no credit for fracture or reassembly.

## Keep the host in charge

The monitor below binds a changing reading to two fits. Plain callers pass `signal(0.42)` and call its setter. The dashboard uses MobX. A React 19 layout effect publishes the committed selection and increasing revision after its callback refs run. Bind an existing keyed button with the stable `ref={controls.meterRef}`. Without a selection feed, the DOM adapter observes committed layout changes directly. With either adapter, a selection change and its geometry must come from the same commit.

For RichJS, publish the return value below to a signal on every refit. `validity` is a fresh [Candybar drawing validity collector](../../src/render/frame-validity.ts). The RichJS host owns the next fit at its deadline, including holds with no visible cells.

```ts
function fitted<K extends string>(
  entries: readonly { key: K; content: StyledRenderable }[], options: RenderOptions,
  placement: Stamp & { cellPx: Vec; originPx: Vec; actions: ReadonlyMap<K, Action> },
  validity: { options: Pick<RenderOptions, "onValidity" | "onStyleError">
              deadline(segments: FlexStripFit<K>["segments"]): number }
): RichCommit<K> {
  const fit = FlexStrip.fit(entries, { ...options, ...validity.options })
  return { ...placement, fit, validUntil: validity.deadline(fit.segments) }
}
```

Read styled segments and half-open cell intervals from `fit.lines`. Each `StripPart<K>` is a body, a join naming its left and right owners (either can be null), or space. Use the same separator geometry for splitting paint and assigning physical footprints. Preserve zero-span keys in `fit.spansByKey`. An absent key means removal. Use the host’s action anchors within the body.

| Owner | Commitment |
| --- | --- |
| Application | Reading, semantic action and identity of that binding. An activation reads current state. Two equal kicks are two occurrences, even inside one reactive transaction. |
| Layout adapter | Submit a coherent revision with selection, stable placement keys, ordered spans, advances, styled graphemes, clip, action regions and earliest validity including hidden holds. Measure unanimated layout. RichJS supplies final anchors. React supplies committed nodes and measured content. Limit the first DOM adapter to controls whose text and geometry it can reproduce. Keep the original drawing available when it cannot. |
| World | One history per independently fitted layout. A placement is addressed by key within that world. A body can span disjoint runs. A join is one measured footprint split into complementary areas for adjacent owners. It grants no extra action. Track each material piece in local coordinates through movement, splitting and pickup. |
| Presenter | Draw the accepted sample and commit its camera, depth, coverage, readable regions and action bindings together. Map hits back through those transforms. Keep host keyboard order. Use the original DOM control as the accessible target. Suppress its duplicate paint and stale pointer box only while the replacement is active. |

Inserting or reordering moves targets. Resizing updates fitted coverage and targets, with a mapping for surviving local anchors. Preserve momentum when redistributing mass. An optical zoom changes the camera alone. A clipped member keeps its history without exposed contact or hits. Removal cancels captures, bindings and target forces. On rapid reinsertion the host can reclaim a still-attached body by key with a fresh input lifetime. Retired fragments remain separate. Once retired, a new admission gets a new body.

**Input.** Enable an incoming region after seating, legibility and accepted presentation. `"stable"` promises one action for a node's whole binding. When its meaning can change, provide a generation reading instead. RichJS supplies a generation with each action. Increment on every semantic change, even twice in one MobX transaction. Reject regressions. Pressing Send, switching to Inspect and switching back cancels the press. A label change alone preserves it. Validate against the current binding, generation and presented hit on release.

**Lifetime.** The caller creates one `three()` device and disposes it after its worlds. Refuse early device disposal. Each world consumes one layout and owns its observers, subscriptions, captures and drawing resources. A second camera can sample that world. Two independent fits have independent grips and histories. Removal callbacks and disposal are idempotent in either order. Reject new work after disposal. A lost context or failed submission withdraws input and reports `stale` with the cause. Restore or retry with a fresh frame even at rest. Unsupported DOM content leaves the original control visible and reports `failed` with the cause. Never accept a superseded submission.

## Independent lifetimes

```ts
type PanelKey = "context" | "badge" | "hook"
type Panel = {
  strip: HTMLElement; fits: Reading<RichCommit<PanelKey>>
  panel: HTMLElement; commits: Reading<Stamp>
}

function monitor(hosts: Panel, device: Device, fill: Reading<number>) {
  const bumps = events<Vec>(), linked = signal(true), light = signal(16)
  function equip(layout: Layout<PanelKey>) {
    const w = motion(layout, device, switches)
    w.use(follow("context"), grab("context"), vessel("context", { fill }),
      solid("badge", { density: 755 }), grab("badge"),
      hold("hook"), lamp("hook", light), kick("context", bumps))
    w.select(linked, on => on ? [cord("hook", "badge")] : [])
    return w
  }
  const html = elements<PanelKey>(hosts.panel, hosts.commits)
  const a = equip(rich(hosts.strip, hosts.fits)), b = equip(html)
  const ref = (key: PanelKey) => (node: HTMLElement | null) => {
    if (node) return html.bind(key, node, "stable")
  }
  return {
    meterRef: ref("context"), hookRef: ref("hook"), badgeRef: ref("badge"),
    release: () => linked.set(false), light,
    doubleTap() { bumps.emit([0.06, 0]); bumps.emit([0.06, 0]) },
    close() { a.dispose(); b.dispose() }
  }
}

function dashboard(hosts: Panel, device: Device, store: { used: number; capacity: number }) {
  return monitor(hosts, device, observe(() => {
    if (!(store.capacity > 0)) throw Error("The gauge needs a positive capacity")
    return store.used / store.capacity
  }))
}
```

`use` installs rules and returns their shared removal function. Keys refer to this layout's current bindings. Installing before refs attach is valid. Rules await all their placements, suspend on removal and resolve fresh bindings on return. Reject duplicate live bindings and conflicting owners. A cleanup can release only its own binding. Air and populations must be installed in that world before use. Remove their dependents first.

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
    backlogWake() {
      const picture = w.presentation.get()
      if (picture.state !== "current") return picture
      return { state: "current" as const, velocity: picture.frame.velocity(flow, [0.3, 0.1]) }
    }
  }
}
```

## Contributing a physical relationship

Start with the simplest model containing the mechanisms the result needs. Compose and tune that one implementation. Reuse a solver when it already provides the relationship. Composition and cost come first, then visual quality, then additional precision. Substituting a cheaper response before the full physical baseline exists, or recognizing a particular material pair to create a bespoke effect, requires Brandon's explicit approval.

**One worked extension.** Give an exposed patch its projected area, drag coefficient and point velocity including rotation. Sample gas density and velocity there. The drag law returns the force on that patch and the maximum velocity slope. For relative speed `s`, the magnitude is `ρ C A s² / 2` and the slope is `ρ C A s`. Use the same law on the gate and on each member of a batch. Swap mass and area between two populations while keeping their ink. The response follows the material. A new source of warm air changes the sampled gas without knowing about either population.

```ts
// [LAW:one-source-of-truth] Submit one force on the face. The exchange
// owner applies the reaction to the sampled cells and measures the work.
const drag: Exchange<Patch, Gas, Load> = {
  response(area, gas) {
    const [u, v] = gas.velocity, [x, y] = area.velocityAtPoint
    // SI units. The steepest velocity derivative bounds explicit coupling.
    const gain = gas.density * area.projected * area.drag * Math.hypot(u-x, v-y)
    return { at: area.point, force: [gain * (u-x) / 2, gain * (v-y) / 2], slope: gain }
  }
}
```

The exposure computes the world point from the local offset, and its velocity from centre velocity plus angular velocity crossed with that arm. Project area along the relative flow using the rotated unit normal (zero force at rest). Keep the gas cell indices and interpolation weights with the sample so the reaction uses exactly the same stencil. Weights must reproduce the point as well as sum to one. A boundary takes the missing reaction if the stencil crosses it. The law needs no grid access.

A thermal relationship instead returns heat flow in watts for two sampled temperatures. A transfer carries mass, momentum, energy and displaced volume together. Each exchange owner defines the admissible inputs, result and paired commit for its quantity. A load cannot stand in for a heat flow.

| Stage in one physical interval | Contributor obligation |
| --- | --- |
| Admit | Validate dependencies in this world. Declare owned state, required physical inputs and units, outputs, exclusive claims and lifetime. Use metres, kilograms, seconds, radians and kelvin. Declare local or world coordinates. Resolve screen scale at the adapter. Reject invalid settings and nonfinite updates at the input boundary. Ordinary motion, including inversion, must leave a defined state. |
| Sample | Advance elapsed time under previous inputs. Apply ordered commands at their dated boundary. A batch shares one instant. A value can coalesce. Every event goes to its then-active listeners exactly once. Start from a specified support pose before a local release, independent of whether the surrounding air sleeps. |
| Exchange | Read one frozen state. Sample moving points, overlap and field cells in a common frame. Give each contribution a destination. Bound the **assembled** explicit rates using both endpoints, effective mass, lever arms, slope and transport limits. Divide the interval together and reassess after contact. Use the rigid solver's own implicit constraint when it supplies the same law. |
| Commit | Reduce simultaneous loads in stable source and material order. Apply one impulse at the patch and the opposite impulse through the sampling weights in the gas. Include torque about each centre. Account for work at actual velocities. Only the receiving system writes its state. Resolve contact, material transfer and reaction on the same physical interval. Publish solved impulses and actual contact times for subsequent responses. |
| Present | Publish a consistent completed sample. Keep large arrays with their owner. Lend spans only within a step or draw. A frame references the last accepted sample until superseded or disposed. Copy small readings for retention. Reject expired frames, unregistered media and points outside the sample. Observing cannot advance time. |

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
- [Crosswind 0.7.0 at 973863977](https://github.com/promptctl/cc-candybar/tree/9738639776d82f68a712614c7ec78ed38382ca5f/examples/crosswind) used its own measured React spans. It did not prove binding an existing React button. [The carriage comparison](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/design-docs/motion/architecture.md#f09--what-recomposition-changed) found that even a changed button label moved a pin. Its wake changed tracer flight by less than a pixel. The [sealed tank](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/src/motion/liquid.ts) proved feedback, leaving immersion and open water to prove separately.
- [Two Three views](https://github.com/promptctl/cc-candybar/blob/9738639776d82f68a712614c7ec78ed38382ca5f/examples/crosswind/README.md#check-behavior-and-cost-offscreen) with the moving lamp, both dampers and 72 launches each took 4.7 ms p95 for JS including submission in a local Chrome run. The resting views scheduled no frames. Compare at the same workload. A callback measurement cannot establish GPU completion or a portable frame budget.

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
import { FlexStrip, type FlexStripFit, type StyledRenderable, type RenderOptions } from "@promptctl/rich-js"

type Vec = readonly [number, number]
type Stop = () => void
interface Reading<T> { get(): T; subscribe(refresh: () => void): Stop }
interface Stream<T> { listen(receive: (event: T) => void): Stop }
declare function signal<T>(initial: T): Reading<T> & { set(value: T): void }
declare function observe<T>(mobxSelector: () => T): Reading<T>
declare function events<T>(): Stream<T> & { emit(event: T): void }

type Stamp = { revision: number; selection: string | null }
type Action = { generation: number; activate(): void }
type RichCommit<K> = Stamp & {
  fit: FlexStripFit<K>; cellPx: Vec; originPx: Vec
  actions: ReadonlyMap<K, Action>; validUntil: number
}
type Layout<K> = { kind: "rich"; root: HTMLElement; commits: Reading<RichCommit<K>> } | Elements<K>
type Elements<K> = {
  kind: "elements"
  root: HTMLElement; commits?: Reading<Stamp>
  bind(key: K, node: HTMLElement, action: "stable" | Reading<number>): Stop
}
declare function elements<K extends string>(root: HTMLElement, commits?: Reading<Stamp>): Elements<K>
declare function rich<K extends string>(root: HTMLElement, commits: Reading<RichCommit<K>>): Layout<K>

type Breakup = { kind: "shatter"; front: "left-to-right" | "right-to-left"; speed: number }
type Ink = { kind: "scramble" }
type Arrival = { kind: "assemble"; supply: "new" | "recover"; ink?: Ink }
type Trigger = "firstOpening" | "lastBreak" | "cold"
type Chain = { exit: Breakup; at: Trigger; enter: Arrival }
type Changes = { exit?: Breakup; enter?: Arrival; replace?: Chain }
declare function shatter(options: Omit<Breakup, "kind">): Breakup
declare function assemble(options: Omit<Arrival, "kind">): Arrival
declare function scramble(): Ink
declare function chain(exit: Breakup, at: Trigger, enter: Arrival): Chain

interface Device { dispose(): void }
declare function three(): Device
interface Frame {
  readonly revision: number
  velocity(medium: Air, at: Vec): Vec
}
type Presentation =
  | { state: "pending" | "disposed" }
  | { state: "current"; frame: Frame; activity: "running" | "idle" }
  | { state: "stale" | "failed"; previous?: Frame; cause: unknown }
interface World<K> {
  use(...rules: Rule<K>[]): Stop
  select<T>(input: Reading<T>, choose: (value: T) => Rule<K>[]): Stop
  batch(commands: () => void): void
  readonly presentation: Reading<Presentation>
  dispose(): void
}
declare function motion<K extends string>(layout: Layout<K>, device: Device, changes?: Changes): World<K>

// Rules carry the placement keys they require. The world resolves them locally.
declare const definition: unique symbol
type Rule<K> = { readonly [definition]: true; readonly keys: readonly K[] }
declare function follow<K>(key: K): Rule<K>
declare function grab<K>(key: K): Rule<K>
declare function solid<K>(key: K, material: { density: number }): Rule<K>
declare function hold<K>(key: K): Rule<K>
declare function lamp<K>(key: K, intensity: Reading<number>): Rule<K>
declare function cord<K>(a: K, b: K): Rule<K>
declare function kick<K>(key: K, impulses: Stream<Vec>): Rule<K>
declare function vessel<K>(key: K, settings: { fill: Reading<number> }): Rule<K>

type Face = { area: number; drag: number; offset: Vec; normal: Vec }
type Air = Rule<never> & { kind: "air"; density: number }
type Population = Rule<never> & { kind: "population"; mass: number; face: Face }
type Launch = { count: number; velocity: Vec }
declare function air(settings: { density: number }): Air
declare function population(material: { mass: number; face: Face }): Population
declare function emit<K>(nozzle: K, into: Population, from: Stream<Launch>): Rule<K>
type Patch = { point: Vec; velocityAtPoint: Vec; projected: number; drag: number }
type Gas = { velocity: Vec; density: number }
type Load = { at: Vec; force: Vec; slope: number }
interface Exchange<A, B, Result> { response(a: A, b: B): Result }
declare function expose<K = never>(subject: { key: K; face: Face } | Population, medium: Air,
  law: Exchange<Patch, Gas, Load>): Rule<K>

function checkBoundaries(world: World<PanelKey>, first: Breakup, next: Arrival, flow: Air) {
  // @ts-expect-error Missing placement in this host
  world.use(grab("meter"))
  // @ts-expect-error A reading cannot deliver repeated equal impulses
  world.use(kick("context", signal<Vec>([1, 0])))
  // @ts-expect-error A different run cannot be used as a trigger
  chain(first, chain(first, "cold", next), next)
  // @ts-expect-error Exposing a surface requires geometry
  expose({ key: "badge" }, flow, drag)
  // @ts-expect-error A force must have a point of application
  const load: Load = { force: [1, 0], slope: 1 }
}
```

</details>
