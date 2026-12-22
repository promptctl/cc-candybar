# Adding physical behavior to a live control

Historical Crosswind exercise. See the [production API design](production-api.md) for new work.

**F01 · Proposed TypeScript API.** A station operator can grab a moving sample, cut the tow and inspect a new reading before the sample settles. The application owns the reading and the action. The layout host supplies destinations. The motion library owns the physical response.

The examples form one TypeScript design exercise. [Check them together](#check-the-examples) against the proposed signatures below. See [adding a physical system](architecture.md) for the step order, data owners and a runnable exchange. The [running station](../../examples/crosswind/README.md) lists the capabilities available today. Its clean build checks [the button below](../../examples/crosswind/one-button.ts) and both hosts against the packed library.

Read [what we would change after building Crosswind](api-retrospective.md) for the design decisions that held up and the ones worth revisiting.

## Start with one button

```tsx
function showSample(bar: HTMLElement, send: Action, inspect: Action) {
  const reading = value({ label: "A17 · Send", action: send })
  const sample = control(reading)
  const view = mount(richStrip(bar), [sample])
  const spring = view.attach(follow(sample))

  return {
    ready: () => reading.set({ label: "A17 · Inspect", action: inspect }),
    release: () => spring.detach(),
    dispose: () => view.dispose()
  }
}
```

The operator still has a button after releasing the spring. Every relationship starts with `attach` and ends with its own `detach` or the view's `dispose`. Keep a handle only when you need to remove or inspect a relationship. Both cleanup operations are idempotent.

**Each attachment is independent.** Two springs exert two forces. The solver applies constraints together. A grip can pull against a spring. Detach the spring for free travel. Perform each setup once per intended relationship. For a physical property with a single value, change the input on its owner.

**One writer per property.** A behavior declares its claim on a placement. In these examples `liquid` owns the fill, `thermal` the initial thermal state, `brittle` the bond law and `surface` the roughness. All other declarations are contributions or requests for a capability. For example, two lights add radiance and two requests for dragging enable the same gesture until both detach.

Each physical property has one symbol, declared by the system that stores it. Every writer of that property uses the same symbol. The recipient is also the placement to reserve. The [shipped writer](../../src/motion/behavior.ts) identifies it with a one-element `controls` tuple. In the design sketches below this is the `control` field. `attach` checks that pair in this view at runtime, including while waiting for a slot. A duplicate is a setup error. It throws `AttachmentConflict` synchronously with the placement and property, before creating a handle or changing anything. The first owner remains in effect until it detaches or its view closes. Another view has its own claims. For instance, attaching `measuredFill(sample, read)` while `liquid(sample, { fill })` is attached conflicts even though the functions differ. A new key addresses separate state. Only the vessel can commit its fill. Setup errors go to the caller. Invalid reactive updates can arrive later, so those go to the view’s status.

A plain input stays constant. `value` adds a setter. `fromMobx` tracks a selector and provides the same read and subscription interface. An action is a binding to one operation on one subject. Create it with `action(run)` when binding that operation. Reuse it across percentage changes. A new operation gets a new binding.

## One station, two layouts

Create one station per application instance. Its declarations survive paints. The plain row and impulse source belong to that station. Both layouts can receive them.

```tsx
function station(store: Store) {
  const fill = fromMobx(() => store.fillFraction)
  const sample = control(fromMobx(() => ({
    label: `A17 · ${Math.round(fill.get() * 100)}% · ${store.operation.label}`,
    action: store.operation.action
  })))
  const drive = control(store.drive)
  const stop = control(store.stop)
  const test = control(store.test)
  const row = value([drive, sample, stop])
  const pushes = events<Impulse>()

  function crosswind(host: LayoutHost) {
    const view = mount(host, row)
    view.attach(follow(drive))
    view.attach(follow(test))
    view.attach(draggable(sample))
    view.attach(impulse(sample, pushes))
    const home = view.attach(follow(sample))
    const brake = view.attach(pin(stop))
    return { view, home, brake }
  }

  function doublePush() {
    const push = { x: 0.06, y: 0 } // N·s
    runInAction(() => {
      store.fillFraction = 0.62
      pushes.emit(push)
      pushes.emit(push)
    })
  }

  return { crosswind, doublePush, row, drive, sample, stop, test, fill }
}
```

`doublePush` delivers **two** impulses during a single MobX transaction. Each call to `emit` is a distinct occurrence, even with the same object. Each active attachment listening at emission receives it once, in order. Detaching after the second push leaves both impulses on the original body and stops subsequent ones. The value binding can coalesce the fill changes. A redraw or a late subscriber gets no past occurrences.

```tsx
function openStation(bar: HTMLElement, store: Store) {
  const app = station(store)
  const strip = app.crosswind(richStrip(bar))

  // React 19 owns the panel node. Give React a stable callback ref.
  function mountPanel(node: HTMLDivElement | null) {
    if (node === null) return
    const panel = app.crosswind(flexSlots(node))
    return () => panel.view.dispose()
  }
  return {
    app, strip, panel: <div className="station" ref={mountPanel} />,
    closeStrip: () => strip.view.dispose()
  }
}
```

The application renders `panel` in React and calls `closeStrip` when the strip closes. Each mount owns its own poses, captures, subscriptions and display clock. The flex adapter owns native controls inside the root and measures in-flow slots independently of transformed content. The RichJS adapter fits in cells. A wrap in the panel alone moves only that sample. An extra observer reading either view never advances time.

### Three identities

1. A call to `control` creates one placement. Create two for two copies of the same reading. A station reuses the same control when it reorders or returns. A duplicate in one row is an error. A Candybar adapter can intern controls by `placementKeyScope` from `src/config/placement-identity.ts`, which includes preset, ID and segment.
2. A mount indexes its physical history by placement. A resize can invalidate a drawing without discarding that history. A fresh mount starts its own history.
3. The host gives each fitted piece a unique key within its drawing. A piece can span several rows. The owner of each span is still the original placement. Fracture adds moving material pieces with identities local to that break. They do not become new UI controls.

The following adapter detail uses the **published RichJS 0.37** API. Here the position in the exact input array is the fit key. Even two pieces of one placement have distinct keys.

```ts
import { FlexStrip, Segment, type StyledRenderable } from "@promptctl/rich-js"

function fitPieces<P>(pieces: readonly { owner: P, content: StyledRenderable }[], maxWidth: number) {
  const entries = pieces.map(({ content }, key) => ({ key, content }))
  const fit = FlexStrip.fit(entries, { maxWidth })
  const lines = fit.lines.map(row => row.map(run => run.segment))
  return {
    lines, spans: fit.spansByKey,
    hit(x: number, y: number) {
      const part = fit.partAt(Segment.anchorAt(lines, x, y))
      if (part?.kind === "body") return { kind: part.kind, owner: pieces[part.key].owner }
      if (part?.kind === "join") return {
        kind: part.kind,
        left: part.left === null ? null : pieces[part.left].owner,
        right: part.right === null ? null : pieces[part.right].owner
      }
      return part
    }
  }
}
```

Keep this lookup with the accepted drawing. Use the final anchored lines if the host adds padding or crops. Map a pointer through the displayed transform first. A join has its own adjacent owners. A gap between two spans gives neither a body hit. The full adapter carries action ranges and takes the earliest of segment validity and reported holds, including hidden ones, from one draw.

## Change one thing in flight

```tsx
function editRow({ row, drive, test, sample, stop }: Station) {
  return {
    insert: () => row.set([drive, test, sample, stop]),
    reorder: () => row.set([test, drive, sample, stop]),
    remove: () => row.set([test, drive, stop]),
    restore: () => row.set([test, drive, sample, stop])
  }
}
```

| Change | What the operator gets |
| --- | --- |
| Insert, reorder or resize | Layout supplies new destinations. Existing controls retain their velocity and contents. |
| Clip | A hidden member cannot be pressed. Its body continues to move. Contact resumes when it has fitted spans again. Before the first real slot, an attachment waits and takes no impulses. |
| Remove | Revoke the action and grip immediately. The attachment waits for membership. An inert exit may keep physical history until it finishes. A redundant row update leaves that exit alone. |
| Return | Reuse retained motion with fresh content and a fresh input lifetime. After retirement, or with a new placement, start at the new slot. |
| Dispose | Release that mount's resources and scheduled work. The other mount continues. |

[Retirement](architecture.md#from-a-reading-to-a-press) bounds how long a return can reclaim motion. Repeating the same ordered placements cannot advance that deadline. A new reading or layout leaves membership intact. A reload that replaces the mount discards its history.

`spring.state` reports participation. `view.status` reports presentation. Both are subscribable. The view starts pending and becomes current after its first successful presentation. A rejected update, including a duplicate placement, reports a stale view with the cause. An unrecoverable initialization or solver error reports `failed` and releases the world. Disposal ends both subscriptions.

**Try an interrupted press.** Press Send, change the operation to Inspect during motion and let the strip fail to present the replacement. The host reports the fault, marks the old display stale, cancels the press and grip, and suspends new gestures until recovery. Application changes still arrive. Its last accepted geometry stays intact. The simulation keeps its state and advances on its own clock. The panel can still show Inspect. Release of the old press invokes neither action. A fresh activation on a view that has presented Inspect invokes it once. Recovery presents the latest state. Keyboard input uses the same binding.

## Tow, release and catch

```tsx
function loadRail(app: Station, strip: Rig) {
  const { sample, drive, stop, test, row, fill } = app
  const { view, home, brake } = strip
  view.attach(rail(sample, { axis: "x" }))
  view.attach(solid(stop))
  view.attach(solid(sample))
  view.attach(liquid(sample, { fill }))

  home.detach()
  const tow = view.attach(link(drive, sample))
  row.set([test, sample, drive, stop])

  return {
    cut: () => tow.detach(),
    returnHome: () => view.attach(follow(sample)),
    freeReceiver(watts: Source<number>) {
      brake.detach()
      view.attach(rail(stop, { axis: "x" }))
      view.attach(light(stop, { watts }))
    }
  }
}
```

Changing the shared row refits both layouts. Only the strip gets the tow. Cut it while the drive is moving. The rail and liquid remain. Grab the sample off center and resize. The grip constrains that local point on that view while layout updates the destination. Releasing that pointer ends only its own constraint. Call `returnHome()` to reconnect the spring. Neither action copies velocity or resets the water.

For the final variation, call `freeReceiver` before impact. The same stop can now recoil with its lamp. Compare with `strip.view.attach(pin(app.stop))` restored. The new impulse changes the slosh and the moving light reaches its neighbors without a collision callback knowing about either effect.

## Exercise the other materials

These sketches use the same attachment rules for the five creative studies. The inputs below come from the application. The controls are members of the view's layout.

```tsx
function tunnel(view: View, fan: Control, fin: Control, nozzle: Control,
                pair: readonly Launch[]) {
  const air = medium()
  const bursts = events<readonly Launch[]>()
  const source = view.attach(flow(air, fan))
  view.attach(airDrag(fin, air))
  view.attach(particles(nozzle, { air, bursts }))
  return { release: () => bursts.emit(pair), stopFan: () => source.detach() }
}
```

One occurrence carries [both materials and their initial conditions](../../examples/crosswind/tracers.ts). Each mount reads its moving nozzle once, so the pair leaves together even when the command crosses a frame boundary. The medium identifies the shared field within the view. Turning off a fan removes its input. The field can keep moving, the vane can keep turning and the material can keep drifting.

```tsx
function sign(host: LayoutHost, initial: ControlContent, target: Control,
              steel: Material, initialKelvin: number) {
  const text = value(initial)
  const label = control(text)
  const view = mount(host, [label, target])
  const pull = view.attach(attract(label, target))
  const rebuilds = events<void>()
  view.attach(solid(label))
  view.attach(solid(target))
  view.attach(pin(target))
  view.attach(brittle(label, { material: steel }))
  view.attach(thermal(label, { initialKelvin }))
  view.attach(incandescence(label))
  view.attach(surface(target, { roughness: 0.4 }))
  view.attach(assemble(label, rebuilds))
  return {
    change: (next: ControlContent) => text.set(next),
    rebuild: () => rebuilds.emit(),
    release: () => pull.detach(),
    dispose: () => view.dispose()
  }
}

function inspectVessel(view: View, sample: Control, lamp: Control, watts: Source<number>) {
  view.attach(glass(sample))
  return view.attach(light(lamp, { watts }))
}
```

Call `change(next)` while attraction is active. For this welding trial the workpiece is already hot when mounted. Compare 1,200 K and 300 K under the same attraction with a break threshold below the impact energy. If the label breaks, each fragment carries a clipped impression of the outgoing artwork and inherits the material, temperature and emission behavior. The initial heat came from outside the scene. Splitting the plate distributes that energy across the fragments. A hot fragment lights nearby surfaces through the shared light field. A cool one contributes less. Changing the target's finish changes the reflection.

Fragments can collide and return. They have no UI action. Keep one current, accessible reading on the live layer. An update during the break changes that reading immediately. Reassembly retires the returning artwork and reveals the current text. For the moving vessel, set the fill, interrupt the tow and move the lamp independently.

The ordinary button needs one binding and one relationship. The station adds shared inputs and removable relationships. Neither caller schedules frames, manages a simulation step or handles solver objects.

## Check the examples

<details>
<summary>Proposed public vocabulary and application inputs for this exercise</summary>

These signatures describe the call sites. They have no runtime implementation. The application supplies `Store`, with bound operations created once per action and subject. An `Impulse` here is linear momentum in N·s. `Input` parameters accept constants or live sources. Initial conditions such as temperature and choices of axis apply at attachment.

```tsx
import { runInAction } from "mobx"

interface Source<T> {
  get(): T
  subscribe(changed: () => void): () => void
}
type Input<T> = T | Source<T>
declare function value<T>(initial: T): Source<T> & { set(next: T): void }
declare function fromMobx<T>(read: () => T): Source<T>
interface Events<T> { emit(event: T): void }
declare function events<T>(): Events<T>

type Action = { readonly operation: unique symbol }
declare function action(run: () => void): Action
type ControlContent = { label: string, action: Action }
type Control = { readonly placement: unique symbol }
declare function control(input: Input<ControlContent>): Control
type LayoutHost = { readonly layout: unique symbol }
declare function richStrip(root: HTMLElement): LayoutHost
declare function flexSlots(root: HTMLElement): LayoutHost
type Contribution = { readonly kind: "contribution", readonly behavior: unique symbol }
type Owner<C extends Control, P extends symbol> = {
  readonly kind: "owner"
  readonly control: C
  readonly property: P
  readonly behavior: unique symbol
}
type Behavior = Contribution | Owner<Control, symbol>
declare class AttachmentConflict extends Error {
  readonly claim: Pick<Owner<Control, symbol>, "control" | "property">
}
interface Attachment {
  readonly state: Source<"waiting" | "active" | "detached">
  detach(): void
}
interface View {
  /** @throws AttachmentConflict if the view already holds this claim. */
  attach(behavior: Behavior): Attachment
  readonly status: Source<{ state: "current" | "pending" | "suspended" | "disposed" } |
                          { state: "stale", cause: unknown, retry: boolean } |
                          { state: "failed", cause: unknown }>
  dispose(): void
}
declare function mount(host: LayoutHost, order: Input<readonly Control[]>): View

type Impulse = { x: number, y: number }
type Medium = { readonly medium: unique symbol }
type Material = { readonly material: unique symbol }
type Launch = { readonly launch: unique symbol }
declare function medium(): Medium
type OnControl = (part: Control) => Contribution
declare const follow: OnControl, draggable: OnControl, pin: OnControl, solid: OnControl
declare const glass: OnControl, incandescence: OnControl
declare const initialKelvin: unique symbol
declare function thermal<C extends Control>(part: C, settings: { initialKelvin: number }): Owner<C, typeof initialKelvin>
declare function impulse(part: Control, pushes: Events<Impulse>): Contribution
declare function link(a: Control, b: Control): Contribution
declare function attract(part: Control, target: Control): Contribution
declare function rail(part: Control, guide: { axis: "x" | "y" }): Contribution
// [LAW:single-enforcer] The vessel owns this key. Both writers address the same slot.
declare const fillLevel: unique symbol
declare function liquid<C extends Control>(part: C, liquid: { fill: Input<number> }): Owner<C, typeof fillLevel>
function measuredFill<C extends Control>(part: C, read: () => number): Owner<C, typeof fillLevel> {
  return liquid(part, { fill: fromMobx(read) })
}
declare function light(part: Control, lamp: { watts: Input<number> }): Contribution
declare function flow(air: Medium, source: Control): Contribution
declare function airDrag(part: Control, air: Medium): Contribution
declare function particles(part: Control, settings: {
  air: Medium, bursts: Events<readonly Launch[]>
}): Contribution
declare const bondLaw: unique symbol
declare function brittle<C extends Control>(part: C, settings: { material: Material }): Owner<C, typeof bondLaw>
declare const roughness: unique symbol
declare function surface<C extends Control>(part: C, settings: { roughness: Input<number> }): Owner<C, typeof roughness>
declare function assemble(part: Control, requests: Events<void>): Contribution

interface Store {
  fillFraction: number
  operation: ControlContent
  drive: ControlContent
  stop: ControlContent
  test: ControlContent
}
type Station = ReturnType<typeof station>
type Rig = ReturnType<Station["crosswind"]>
```

</details>

From the repository root, run the [damper example](architecture.md#try-a-new-relationship) and type-check both documents as one exercise.

```sh
(
  set -eu
  scratch=$(mktemp -d)
  trap 'rm -f "$scratch/example.tsx" "$scratch/step.ts" "$scratch/node_modules" && rmdir "$scratch"' EXIT
  ln -s "$PWD/node_modules" "$scratch/node_modules"
  awk '/^```ts$/ {copy=1; next} /^```$/ {copy=0} copy' \
    design-docs/motion/architecture.md > "$scratch/step.ts"
  test -s "$scratch/step.ts"
  cp "$scratch/step.ts" "$scratch/example.tsx"
  awk '
    /^```tsx$/ {found[FILENAME]++; show=1; next}
    FILENAME ~ /authoring.md$/ && /^```ts$/ {adapter=1; show=1; next}
    /^```$/ {show=0}
    show
    END { if (!found[ARGV[1]] || !found[ARGV[2]] || !adapter) exit 1 }' design-docs/motion/authoring.md design-docs/motion/architecture.md >> "$scratch/example.tsx"
  pnpm exec tsc --strict --noEmit --skipLibCheck --jsx react-jsx --module esnext \
    --target es2022 --moduleResolution bundler "$scratch/example.tsx"
  pnpm exec tsx "$scratch/step.ts"
)
```
