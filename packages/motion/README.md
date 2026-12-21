# @promptctl/motion

Add physical behavior to live buttons. An application provides current content, a layout supplies destinations and each mount owns its motion. The package ships ES modules and TypeScript declarations. The core uses Rapier 2D with embedded WASM. Install RichJS 0.37 for the cell layout or MobX 7 for observable selectors.

```ts
import { action, control, draggable, flexSlots, follow, mount, value } from "@promptctl/motion"

function sample(root: HTMLElement, send: () => void) {
  const operation = action(send)
  const reading = value({ label: "A17 · Send", action: operation })
  const button = control(reading)
  const view = mount(flexSlots(root), [button])
  view.attach(draggable(button))
  const drive = view.attach(follow(button))
  return {
    update: (percent: number) =>
      reading.set({ label: "A17 · " + percent + "% · Send", action: operation }),
    release: () => drive.detach(),
    close: () => view.dispose()
  }
}
```

Give the root a usable width and height or minimum height. Style the visible spans with `[data-motion-run]` and the placement's optional `className`. The `richStrip(root)` adapter in `@promptctl/motion/rich` expects a monospace font. The flex adapter measures native slots. Set `--motion-gap` to space them and `--motion-clearance` to leave room above and below the row for travel. React 19 can own either root and return the cleanup from a stable callback ref.

Keep a control across layout changes. Use a new action binding when the operation or its subject changes. A press started under the old binding cannot run the new operation. Use `fromMobx(read)` from `@promptctl/motion/mobx` to feed current values. Use `events()` for individual occurrences such as pushes.

Read or subscribe to `view.status`, `view.frame` and each attachment's `state`. An attachment waits for its participants' first visible slots. Events only reach active listeners. Each `emit` returns the number of recipients. A pose has one `presence` value, either `visible`, `hidden` or `exiting`. When a view is stale, fix the reported cause and supply a corrected input. The last accepted frame stays readable while the world follows committed layout changes. A failed world releases its resources and reports the cause. Dispose the view when its owner closes. Each view has its own clock, body state and input lifetime.

Lengths in a sampled pose are metres, angles are radians, mass is in kg and time is in seconds. The display uses 480 CSS pixels per metre, with positive y down. A fitted control has mass 0.16 kg by default. Contact requires `solid` on both participants. Ordinary layout siblings can pass each other when their destinations swap.

## Release one relationship

Use a spring to pull one control toward its current layout target. A rigid link captures two controls' relative position and angle at activation. Cutting it leaves each control in its current motion.

```ts
view.attach(follow(drive, { frequency: 0.8 }))
view.attach(rail(sample, { axis: "x", resistance: 0.24 }))
view.attach(solid(sample))
view.attach(solid(stop))
const offset = value({ x: -0.038, y: 0 })
const support = view.attach(pin(stop, { offset }))
const tow = view.attach(link(drive, sample))
// Change the drive's destination through layout, then call one of these during travel.
const cut = () => tow.detach()
const lift = () => offset.set({ x: -0.038, y: -0.15 })
const releaseStop = () => support.detach()
```

A pin follows the slot plus an offset in metres. A rail follows layout across its axis and leaves travel along it free. A pivot lets the part rotate about a local anchor. Its target is the slot centre plus that anchor and any offset. A pin or rail keeps the part's angle at attachment. Rail directions stay in world coordinates. The supports travel at up to 1.25 m/s. The optional resistance opposes sliding or turning. A prescribed support can supply or absorb momentum. Drag, link and support have separate lifetimes.

Read `view.frame.get().pose(sample)` for the accumulated vector `normalImpulse`, total magnitude `normalTotal` in N·s, and `lastContact` in view seconds. These measure solved normal impulses over the body's lifetime, including sustained pressure. Compare `lastContact` with `tow.requestedAt` to detect a hit after attaching the tow. Each attachment records the simulation time of its request, which can be ahead of the last paint. An untouched body has no contact time.

## Move air between controls

```ts
import { airDrag, flow, medium, value } from "@promptctl/motion"

const air = medium()
const thrust = value({ x: 0.06, y: -0.075 })
const fan = view.attach(flow(air, drive, { force: thrust, offset: { x: 0.47, y: -0.073 } }))
view.attach(airDrag(vane, air))
view.attach(airDrag(sample, air))
const windAt = (x: number, y: number) => view.frame.get().air(air)?.at({ x, y })
const turnOff = () => fan.detach()
```

A medium identifies a field inside each view. Multiple sources can drive it. `flow` takes either a control or a fixed point in metres. The offset turns with a control. Force is a world vector in newtons. The default supplies 0.06 N to the right. Change `thrust` to vary it during motion. `airDrag` samples the exposed edges of a control and applies the reaction to the air. It accepts a dimensionless `coefficient` (default 1.1). Read `pose(vane)?.airLoad` for mean force and torque over the latest full physics step. A body receiving no air load reports zero.

The completed field exposes density in kg/m³, velocity in m/s and a cell visitor for plotting. The grid covers the physical view rounded up to 4 cm cells. The bound is open. Only surface patches inside it interact with the gas. Probes outside return `undefined`. `outsideSources` counts powered sources that missed the domain on the last interval. While a field lives, `momentum + delivered + exported` equals the external impulse `input`, allowing numerical roundoff. Open boundaries and cropping count in `exported`. Fan removal leaves the air moving. The field retires once it settles and loses its last participant.

The DOM layouts plot vectors behind buttons and measure in local CSS pixels under positive axis-aligned display scaling. Each custom layout supplies a fitted `extent` with x and y lengths in metres. A real resize to zero crops the field. When the stage has no layout box, as with a collapsed parent, return `undefined` from `fit` and invalidate when measurement becomes possible again. The view reports `suspended`, releases gestures and preserves the simulation with no scheduled work until it can refit.
