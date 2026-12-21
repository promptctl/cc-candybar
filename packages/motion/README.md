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

Give the root a usable width and height or minimum height. Style the visible spans with `[data-motion-run]` and the placement's optional `className`. The `richStrip(root)` adapter in `@promptctl/motion/rich` expects a monospace font. The flex adapter measures native slots. React 19 can own either root and return the cleanup from a stable callback ref.

Keep a control across layout changes. Use a new action binding when the operation or its subject changes. A press started under the old binding cannot run the new operation. Use `fromMobx(read)` from `@promptctl/motion/mobx` to feed current values. Use `events()` for individual occurrences such as pushes.

Read or subscribe to `view.status`, `view.frame` and each attachment's `state`. An attachment waits for its participants' first visible slots. Events only reach active listeners. Each `emit` returns the number of recipients. A pose has one `presence` value, either `visible`, `hidden` or `exiting`. When a view is stale, fix the reported cause and supply a corrected input. The last accepted frame stays readable while the world follows committed layout changes. A failed world releases its resources and reports the cause. Dispose the view when its owner closes. Each view has its own clock, body state and input lifetime.

Lengths in a sampled pose are metres, angles are radians, mass is in kg and time is in seconds. The display uses 480 CSS pixels per metre, with positive y down. A fitted control has mass 0.16 kg by default. Contact requires `solid` on both participants. Ordinary layout siblings can pass each other when their destinations swap.
