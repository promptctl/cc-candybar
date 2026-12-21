# Adding physical behavior to a live control

**F01 · Proposed TypeScript API.** The motion calls below are design sketches. The application supplies the DOM roots, actions and readings. The motion package supplies bindings, interaction and animation.

## Start with one button

An operator sends a sample down a rail. The button can move while the operator reads it. The application already has a `send` action.

```ts
const reading = value({ label: "A17 · Send", activate: send })
const sample = control("sample", reading)
const view = mount(richStrip(bar), [sample], follow(sample))

reading.set({ label: "A17 · Inspect", activate: inspect })
view.dispose()
```

`control` identifies one placement. Two buttons showing the same reading get different keys. Use the application's scoped keys when it has them. Candybar already has `placementKeyScope` in `src/config/placement-identity.ts`. The host lays out controls in the supplied order. `follow` attaches a spring and damper to the placement's slot. Remove it and the application still has a working button.

## Use the same station in two layouts

Here is the larger version, starting over with an existing MobX store. Keep these declarations for the lifetime of the station. A recipe describes relationships. Each mount owns the actual moving parts.

```ts
const fill = fromMobx(() => station.fillFraction)
const sample = control("sample", fromMobx(() => ({
  label: `A17 · ${Math.round(fill.get() * 100)}% · ${station.action.label}`,
  activate: station.action.run
})))
const drive = control("drive", { label: "Drive", activate: startDrive })
const stop = control("stop", { label: "Stop", activate: repositionStop })
const row = value([drive, sample, stop])
const kicks = events<Impulse>()

function crosswind(host: LayoutHost) {
  const view = mount(host, row, follow(drive), follow(stop),
    follow(test), draggable(sample), impulse(sample, kicks))
  const home = view.attach(follow(sample))
  return { view, home }
}

const test = control("test", { label: "Test", activate: runTest })
const strip = crosswind(richStrip(bar))
```

`value` supplies a writable plain input. `fromMobx` supplies the same read interface backed by a selector. Both expose `get()` and subscribe while mounted. Use a stable action for one operation, such as a bound store method. Replace it when the operation or its subject changes. An updated percentage alone leaves the operation intact.

```tsx
function OperatorPanel() {
  const root = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const panel = crosswind(flexSlots(root.current!))
    return () => panel.view.dispose()
  }, [])
  return <div className="station" ref={root} />
}
```

React owns the lifetime of an otherwise empty root. The adapter lays out native controls in wrapping CSS flex slots inside it. Measure the in-flow slots before applying motion to their contents. The strip has its own cell layout. A wrap in the panel alone should move only the panel's sample. A second observer of either view can read its presented state without advancing time.

**Host detail.** The strip adapter targets the published RichJS 0.37 keyed fit. Candybar's 0.36 dependency at the start of this design predates it. Here is a cell lookup for a frame with one entry per control, using the actual 0.37 API.

```ts
const fit = FlexStrip.fit(entries, options)
const spans = fit.spansByKey.get(sample.key)
const finalLines = Segment.splitLines(fit.segments)
const part = fit.partAt(Segment.anchorAt(finalLines, x, y))
```

Fit once and keep that fit with the final anchored lines after any padding or cropping. One entry may have disjoint spans. When a placement supplies several entries, give each piece a unique fit key and retain its owning placement. Preserve joins and action ranges. A gap between spans belongs to neither span. Convert a pointer on a moving piece back to its source cells. Combine segment validity with `onValidity` reports, including hidden holds.

## Change one thing in flight

```ts
row.set([drive, test, sample, stop])   // insert
row.set([drive, stop, sample, test])   // reorder
row.set([drive, stop, test])           // remove
row.set([drive, stop, sample, test])   // return before the exit ends
```

| Change | What the operator gets |
| --- | --- |
| Insert, reorder or resize | The host supplies new destinations. The mount keeps physical history, including velocity and liquid, even when a width change invalidates a drawing. |
| Clip all spans | The placement stays a member. Hidden pixels cannot be pressed. A first placement without geometry waits for a real slot. Reveal shows the latest reading. |
| Remove | Revoke input and release any grip immediately. An inert image may finish leaving. Repeating the same list does not restart or erase it. |
| Return during exit | The same key resumes retained motion with fresh content and a new input lifetime. A new key starts a different placement. After retirement no history remains. |
| Dispose | That mount releases its subscriptions, captures, simulation and scheduled work. The other mount continues. |

**Try an interrupted press.** Press Send, then change the action to Inspect before release. Let the strip fail to present that update. Its last accepted geometry stays on screen. The replacement geometry cannot take input there, and the retired Send action is already unavailable. Releasing the old press invokes neither operation on either view. On a view that has presented Inspect, a fresh activation invokes it once, even during motion. Keyboard activation follows the same current ownership. Recovery presents the latest reading.

## Separate a kick from a reading

```ts
const kick = { x: 0.06, y: 0 } // N·s
runInAction(() => {
  station.fillFraction = 0.62
  kicks.emit(kick)
  kicks.emit(kick)
})
```

The reading can settle to its latest value in one MobX transaction. Each emission independently reaches each currently participating placement once, in order. A later mount receives the current reading and no old kicks. Repainting, reading twice or adding an observer supplies zero impulse. A local drag affects just the surface under the pointer.

## Put the sample on the rail

Extend the mounted strip with a vessel and a tow link. Changing the shared row below refits **both** layouts. Only the strip gets the tow. The panel's sample keeps following its own slot. For a local nudge instead of the shared reorder, attach `impulse(drive, nudges)` to the strip with a separate `events<Impulse>()` source and emit there.

```ts
const { view, home } = strip
view.attach(rail(sample, { axis: "x" }))
view.attach(solid(stop))
view.attach(solid(sample))
view.attach(liquid(sample, { fill }))

home.detach()
const tow = view.attach(link(drive, sample))
row.set([test, sample, drive, stop])

function releaseTow() {
  tow.detach()
}
```

Call `releaseTow` from a separate input while the drive is moving. The rail and liquid remain. A grab adds a local constraint at the point touched on the displayed sample. A resize can move the home slot during the grab. Releasing that pointer drops only its own constraint, even if a new grip has started. Attach `follow(sample)` again to return home. Neither operation copies momentum or resets the water.

## Use the same vocabulary for the five studies

These are proposed compositions. Each example assumes its named controls are in that view's layout. Inputs such as `watts` are readings. Bursts and rebuilds are occurrences. Attachments targeting absent controls wait for membership. They receive no past events on return.

```ts
// Machinery and Liquid Glass extend the same station.
view.attach(glass(sample))
view.attach(light(lamp, { watts }))
const air = view.attach(current({ sources: [fan, vent] }))
view.attach(vane(fin, air))

// Dandelion. Both populations sample the same changing air.
view.attach(particles(nozzle, { air, material: fiber, bursts }))
view.attach(particles(nozzle, { air, material: grit, bursts }))

// Welding. Impact can heat a chip and the chip can light the receiver.
view.attach(brittle(plate, { material: steel }))
view.attach(thermal(plate, { ambient }))
view.attach(assemble(plate, rebuilds))

// Magnetic Type. Attraction and the current reading have separate lifetimes.
const pull = view.attach(attract(lettering, target))
pull.detach()
```

When a label splits, take an impression of its outgoing artwork. Give each fragment its own identity within that break and a clipped portion of the impression. A piece can hit a surface or return to the plate. It has no UI action. Keep one current, readable and accessible control on the live layer. A new reading replaces that control's content while the old pieces move. At reassembly retire the returning artwork and show the current text. A second fracture takes a fresh impression.

For the final Crosswind variation, replace the fixed stop and its `follow` relationship with a free receiver. Attach `solid(receiver)`, `rail(receiver, { axis: "x" })` and `light(receiver, { watts })`. Pin it with `view.attach(pin(receiver))`, then detach the pin. The changing impulse should affect the liquid and the moving light should affect neighboring surfaces. The collision needs no callback that knows what a lamp or a liquid is.

The ordinary button costs one binding and a relationship. The station adds participant descriptions, shared inputs and handles for relationships the operator can remove. Both use the same mount lifetime. Neither caller runs a frame loop or reaches into a solver. On exit call `strip.view.dispose()`. React cleans up its own mount.
