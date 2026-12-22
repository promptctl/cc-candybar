# @promptctl/motion

Give a fitted RichJS control a physical response to a changing target. The application still owns its label, action, focus and layout. A device can serve several mounts. Each mount sleeps between changes and advances on its host clock.

From the Candybar checkout, run `pnpm --dir packages/motion pack --pack-destination /tmp`. In a separate browser project install that archive and `@promptctl/rich-js@^0.37.0`. Bundle as browser ESM. Device creation needs WebGL 2 and WebAssembly.

## Move an existing job button

Give the button a positioned parent that leaves room for travel. Keep the original focus ring on the parent. The canvas covers it only while a drawing is available.

```html
<div id="job"><button type="button">Build</button></div>
<style>
  #job { position: relative; width: 320px; height: 96px }
  #job:focus-within { outline: 2px solid royalblue }
  #job[data-motion-presented] > button { opacity: 0; pointer-events: none }
</style>
```

```ts
import { ColorDepth, FlexStrip, RichText } from "@promptctl/rich-js";
import { follow, motion, rich, signal, three, type Device, type RichCommit } from "@promptctl/motion";

export function graphics() {
  return three(event => {
    if (event.kind === "fault") console.error(event.root, event.error);
    else console.info(event.root, event.reason);
  });
}

export function mount(root: HTMLElement, button: HTMLButtonElement, device: Device) {
  const commits = signal<RichCommit<"job">>({ state: "pending" });
  const world = motion(rich(root, commits), device, w => w.use(follow("job")));
  let revision = 0;
  function update(label: string, x: number, generation: number) {
    button.textContent = label;
    const content = new RichText(label, { style: "bold #fff1b8 on #46367c", end: "" });
    const fit = FlexStrip.fit([{ key: "job" as const, content }], {
      maxWidth: 24, colorSystem: ColorDepth.TRUECOLOR,
    });
    commits.set({
      state: "ready", revision: ++revision, selection: "jobs", fit,
      geometry: { cellPx: [12, 24], originPx: [x, 36] },
      action: () => ({ generation, activate: () => button.click() }),
    });
  }
  update("Build", 24, 1);
  return {
    update,
    world,
    dispose() { world.dispose(); },
  };
}
```

Create one device with `const device = await graphics()`. Call `mount(root, button, device)` for each parent and button. Call `update("Build 42", 96, 1)` when a layout moves the control. The new reading appears on the moving material. The action resolver receives zero-based row and column coordinates in the fitted strip. Advance the generation whenever the action changes meaning. A press must end on the same piece and fitted cell with the same action generation. A generation cannot go backwards within a binding, even after a failed fit. Pass a null action for a display-only cell. Keep the same selection to retain motion on a refit. Change it to start a fresh drawing, or publish a null selection to retire the control. Each commit is an immutable value with a strictly increasing revision, including failures. A pending host commit keeps the last accepted fit live. Once a new fit is accepted, its presentation is pending and exposes the previous frame until the new drawing and its hit regions are ready together. Call the returned `dispose()` on unmount. Close the shared device with `device.dispose()` when finished.

For two independently moving halves, import `material` and use `w.use(follow("job"), material("job", { density: 1, cuts: [0.5] }))`. Each cut is a fraction across the entire fitted inscription. `world.impulse("job", [0.75, 0.25], [0.001, -0.001])` strikes the upper half of the right piece. The point is relative to the uncut control, from zero inclusive to one exclusive. Rules can target keys that appear in a later fit. Material without `follow` stays fixed at its fitted location. The default sheet is uncut with density 1 kg/m². Impulse is in N·s and 1,000 CSS pixels represent a metre. Positive Y points down. Angles increase clockwise.

The current adapter draws one opaque rectangular body on one row in monospace with colour, bold, italic and reverse video. Use explicit foreground and background colours or pass the host’s `terminal` colours in the commit. A selected drawing without a visible body or with unsupported content such as separators produces a failed presentation and reveals the host control. Correct it with a newer revision. Check `world.presentation.get()` or subscribe to changes. A stale presentation restores the original button for pointer and keyboard input. Its `previous` field keeps the last committed observation. Context restoration redraws automatically. Use `world.retry()` after resolving a drawing fault, including a container that temporarily had no area. The default clock uses the browser’s animation frames. Hosts that animate in a hidden document can pass their display scheduler as the third argument to `rich`. Frame timings measure CPU work for simulation since the previous commit, WebGL submission and canvas copy. They do not measure elapsed GPU work or display latency.
