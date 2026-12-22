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

Read or subscribe to `view.status`, `view.frame` and each attachment's `state`. An attachment waits for its participants' first visible slots. Events only reach active listeners. Each `emit` returns the number of recipients. A pose has one `presence` value, either `visible`, `hidden` or `exiting`. When a view is stale, fix the reported cause and supply a corrected input. The last accepted frame stays readable while the world follows committed layout changes. A failed world releases its resources and reports the cause. Dispose the view when its owner closes. Each view has its own clock, body state and input lifetime. Use `view.batch(() => { … })` to give a synchronous group of commands the same simulation time in one view. For example, start a fan and release a burst together. Occurrences keep their order.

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

To resist separation and approach between two moving points, attach an axial damper. Each anchor is measured from its control’s centre in local metres. Either defaults to the centre. The resistance is a positive coefficient in N·s/m.

```ts
const brake = view.attach(damper(drive, vane, {
  anchorB: { x: 0.064, y: 0.014 },
  resistance: 0.24
}))
// Release this relationship while the tow and pivot keep working.
brake.detach()
```

The damper opposes the relative speed along the line through the anchors. It has no preferred length. A moving mount can still put energy into the system.

Read `view.frame.get().pose(sample)` for the accumulated vector `normalImpulse`, total magnitude `normalTotal` in N·s, and `lastContact` in view seconds. These measure solved normal impulses over the body's lifetime, including sustained pressure. Compare `lastContact` with `tow.requestedAt` to detect a hit after attaching the tow. Each attachment records the simulation time of its request, which can be ahead of the last paint. An untouched body has no contact time.

## Carry liquid on a moving control

```ts
import { liquid, value } from "@promptctl/motion"

const fill = value(0.42)
const vessel = view.attach(liquid(sample, { fill }))
fill.set(0.67)
const read = () => view.frame.get().pose(sample)?.liquid
```

One placement in one view has one fill owner. A second attachment throws `AttachmentConflict` even before the first fit. A clipped vessel keeps moving. A quick return during exit resumes the tank and reads the current amount. `vessel.detach()` drains the remaining liquid through the port and removes the chamber. A bad reactive value fails the view and leaves its last accepted sample available.

Use a fraction from 0 to 1. A sealed tank is 300 mm long and 50 mm high. Its default 4 mm breadth holds 60 g of water. Set `breadth` in metres for a lighter load. The full water mass must be at most 56.25% of the dry mass for the supported contact response. For wave timing use horizontal travel, mild tilt (up to ±0.16 rad) and enough room for the surface to move clear of the floor and lid. The tank models one shallow surface. On steeper turns the same columns continue moving along the tank. `floor` identifies the lower wall that depths measure from. The model omits tumbling across the chamber. Empty and full tanks have no relative flow. The central port transfers water at the shell's velocity. Read the immutable `depths` in metres and `velocities` at their faces in m/s from the accepted pose. Each host fits the same gauge to its own label. The plain DOM output uses `--motion-liquid` for the fill.

## Light the same controls

Give either layout a Three.js device. Sharing it across layouts shares one WebGL2 context. Each view owns its own scene, input and clock. Here a cool lamp travels with a carrier. A change to the observable offset or intensity redraws a resting scene.

```ts
import { flexSlots, light, mount, surface, value, type Control, type Lamp } from "@promptctl/motion"
import { threeDevice } from "@promptctl/motion/three"
import { richStrip } from "@promptctl/motion/rich"

function inspect(strip: HTMLElement, panel: HTMLElement, carrier: Control, tank: Control) {
  const display = threeDevice()
  const beam = value<Lamp>({
    offset: { x: 0.14, y: -0.24 }, depth: 0.12,
    aim: { x: 0, y: 0.24 }, color: 0xc4ebff, candela: 2
  })
  const views = [richStrip(strip, display), flexSlots(panel, display)].map(host => {
    const view = mount(host, [carrier, tank])
    view.attach(surface(tank, { albedo: 0xffbb50, roughness: 0.4 }))
    view.attach(surface(carrier, { depth: 0.06 }))
    view.attach(light(carrier, beam))
    return view
  })
  return { beam, views, dispose: () => views.forEach(view => view.dispose()) }
}
```

`light` accepts a fixed point or a control. Offset and aim rotate with the carrier. The aim is a displacement from the lamp's projected position to a target on the layout plane. Depth measures metres in front of that plane. Set candela to zero or detach to switch a light off. Lamps add. A control has one surface owner per view. Use roughness from 0 to 1, sRGB colors as `0xRRGGBB` and `castsShadow: false` to withdraw the casting surface while retaining the control.

The GPU output draws the fitted faces, gauge and unlit ink. Give the stage its font and keep the native button spans transparent for focus and interaction. Pick order follows the visible depths. Tab order follows layout. A bad live light or surface edit appears in `view.status.get().rejected` on a current view. The last accepted value stays in effect until corrected. A new light with no valid value stays dark, and a control retains its existing finish. The operator can keep dragging. A failed draw or lost context makes the display stale and withdraws actions until recovery. Plain DOM output keeps CSS styling and the gauge. Choose the Three.js output for the lighting model. Disposal of the last connected view releases the renderer.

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

A medium identifies a field inside each view. Multiple sources can drive it. A field's `sourceWork` estimates their signed work in joules. `flow` takes either a control or a fixed point in metres. The offset turns with a control. Force is a world vector in newtons. The default supplies 0.06 N to the right. Change `thrust` to vary it during motion. `airDrag` samples the exposed edges of a control and applies the reaction to the air. It accepts a dimensionless `coefficient` (default 1.1). Read `pose(vane)?.airLoad` for mean force and torque over the latest full physics step. A body receiving no air load reports zero.

The completed field exposes density in kg/m³, velocity in m/s and a cell visitor for plotting. The grid covers the physical view rounded up to 4 cm cells. The bound is open. Only surface patches inside it interact with the gas. Probes outside return `undefined`. `outsideSources` counts powered sources that missed the domain on the last interval. While a field lives, `momentum + delivered + exported` equals the external impulse `input`, allowing numerical roundoff. Open boundaries and cropping count in `exported`. Fan removal leaves the air moving. The field retires once it settles and loses its last participant.

The DOM layouts plot vectors behind buttons and measure in local CSS pixels under positive axis-aligned display scaling. Each custom layout supplies a fitted `extent` with x and y lengths in metres. A real resize to zero crops the field. When the stage has no layout box, as with a collapsed parent, return `undefined` from `fit` and invalidate when measurement becomes possible again. The view reports `suspended`, releases gestures and preserves the simulation with no scheduled work until it can refit.

## Release a mixture

```ts
import { events, particles, type Launch } from "@promptctl/motion"

const bursts = events<readonly Launch[]>()
const inlet = view.attach(particles(drive, { air, bursts }))
const site = { offset: { x: 0.46, y: -0.1 }, velocity: { x: 1.2, y: -1.1 } }
const release = () => bursts.emit([
  { ...site, material: { mass: 5.7e-7, area: 1.23e-4, coefficient: 1.2 },
    ink: { hue: 182, length: 0.019, width: 0.0038 } },
  { ...site, material: { mass: 2.3e-5, area: 9e-6, coefficient: 0.85 },
    ink: { hue: 30, length: 0.010, width: 0.009 } },
])
const unplug = () => inlet.detach()
```

Every call to `release()` starts a pair in each listening view. Pass a fixed point in metres in place of `drive` for a stationary emitter. Offset and velocity are local to the nozzle. Each point inherits its launch site's motion, then responds to gravity (9.81 m/s² down) and the local current. `mass` is in kg, `area` is the projected area in m², and `coefficient` is dimensionless. Ink sets the OKLCH hue in degrees and mark dimensions in metres. Detaching stops later releases. The airborne population and wake live on in that view.

Read `view.frame.get().air(air)?.particles` for `count` and `visit((x, y, vx, vy, material, ink) => ...)`. The `lastOutside` count tells you how many points began outside that view on the latest release. Points leave at the exact view edge, on crop or through a visible `solid` that takes their inelastic impact. `departed` includes the collected fraction. Compare the mass, momentum and kinetic energy in `launched` and `departed` with active points. Add gravity and gas impulses, then subtract the impulse delivered to solids. The three signed `work` terms measure changes in particle kinetic energy. Totals live with the field.
