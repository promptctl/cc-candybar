# @promptctl/motion

This guide covers the existing package. [CandyMotion v2](../../design-docs/motion-v2/README.md) is the approved direction for new development in a separate namespace. Neither package imports the other. The installation steps and examples below use `@promptctl/motion`.

Give a fitted RichJS control a physical response to a changing target. The application still owns its label, action, focus and layout. A device can serve several mounts. Each mount sleeps between changes and advances on its host clock.

From the Candybar checkout, run `pnpm --dir packages/motion pack --pack-destination /tmp`. In a separate browser project, install that archive and a version of `@promptctl/rich-js` in the range listed under [Motion’s peer dependencies](package.json). Bundle as browser ESM. Device creation needs WebGL 2 and WebAssembly.

## Rehearse a release

[Open the live example](https://promptctl.github.io/cc-candybar/main/release.html). Press **Launch**, pulse or drag **Checks**, then press **Undo** to rewind the whole simulation to launch. **Redo** restores the state you left. Return Gate, speed and layout to their saved values before rewinding. The RichJS strip and React panel share the gate speed through MobX. Each keeps its own layout, inputs and history.

**Compare now** forks the same checkpoint twice, launches in one copy and waits in the other. Each line shows the horizontal distance of Checks from its starting position over 250 ms. The numbers are the peaks. The copies are discarded before you interact again. Launch takes a fresh forecast just before impact. Later inputs can change the outcome.

Each layout remembers one launch. **New run** releases that history for one layout. Changing **Record for Undo** restarts both.

The installed archive includes the source. In a browser project with the archive and RichJS installed, run the following and open `/release.html` on the local server.

```sh
pnpm add react@19 react-dom@19 mobx@^7.0.3
pnpm add -D esbuild
cp -R node_modules/@promptctl/motion/example ./rehearsal
pnpm exec esbuild rehearsal/release.ts --bundle --jsx=automatic --format=esm \
  --outfile=rehearsal/release.js --servedir=rehearsal
```

Start with [rehearsal.ts](example/rehearsal.ts) for the physical setup and forecasts, [hosts.tsx](example/hosts.tsx) for the two layouts and [release.ts](example/release.ts) for the live controls and Undo.

## Move an existing job button

Give the button a positioned parent that leaves room for travel. Keep the original focus ring on the parent. The canvas covers it only while a drawing is available.

```html
<div id="job"><button type="button">Build</button></div>
<style>
  #job { position: relative; width: 320px; height: 96px; touch-action: none }
  #job:focus-within { outline: 2px solid royalblue }
  #job[data-motion-presented] > button { opacity: 0; pointer-events: none }
</style>
```

```ts
import { ColorDepth, FlexStrip, RichText } from "@promptctl/rich-js";
import { follow, grab, motion, rich, signal, three, type Device, type RichCommit } from "@promptctl/motion";

export function graphics() {
  return three(event => {
    if (event.kind === "fault") console.error(event.root, event.error);
    else console.info(event.root, event.reason);
  });
}

export function mount(root: HTMLElement, button: HTMLButtonElement, device: Device) {
  const commits = signal<RichCommit<"job">>({ state: "pending" });
  const world = motion(rich(root, commits), device, w => w.use(follow("job"), grab("job")));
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

For two independently moving halves, import `material` and use `w.use(follow("job"), material("job", { density: 1, cuts: [0.5] }))`. Each cut is a fraction across the entire fitted inscription. Rules can target keys that appear in a later fit. Material admitted without a drive starts fixed at its fitted location. The default sheet is uncut with density 1 kg/m².

If you previously passed two arrays to `world.impulse`, import `point` and `impulse` from `@promptctl/motion`. Use `world.impulse("job", point(0.75, 0.25), impulse(0.001, -0.001))` to strike the upper half of the right piece. The `ControlPoint` is relative to the uncut control, from zero inclusive to one exclusive. The `Impulse` is in N·s and 1,000 CSS pixels represent a metre. Positive Y points down. Angles increase clockwise.

The RichJS adapter accepts multiple keyed controls and rows, with opaque monospace text, colour, bold, italic and reverse video. It divides Powerline arrows and plain separators between their owners without adding an action. Use explicit foreground and background colours or pass the host’s `terminal` colours in the commit. An unsupported style or separator produces a failed presentation and reveals the original controls. Correct it with a newer revision. Check `world.presentation.get()` or subscribe to changes. A stale presentation restores the original button for pointer and keyboard input. Its `previous` field keeps the last committed observation. Context restoration redraws automatically. Use `world.retry()` after resolving a drawing fault, including a container that temporarily had no area. Both adapters use `displayClock(window)` by default. It follows visibility changes and uses a timer when a hidden document owns a visible panel. Pass a custom frame clock as the third argument to `rich` or second to `elements`. Frame timings measure CPU work for simulation since the previous sample, WebGL submission and canvas copy. They do not measure elapsed GPU work or display latency.

## Resolve live lettering

In the release rehearsal, press **Scramble Checks**, then **Launch**. The letters resolve on the moving control. The same effect works on a cut through a wide glyph.

Create a run once per change. Pass it with the fitted reading. Keep that value as new readings arrive or the layout wraps. A fresh run starts at the next accepted fit. Omit the entry to show the fitted text immediately.

```ts
import { scramble, type RichCommit } from "@promptctl/motion";

export function resolveJob() {
  const ink = new Map([["job" as const, scramble({ seconds: 0.8, speed: 2, seed: 7 })]]);
  return (fit: Extract<RichCommit<"job">, { state: "ready" }>) => ({ ...fit, ink });
}
```

Use the same map as the second argument to `layout.commit("jobs", ink)` for DOM buttons. Each key and world has its own start time. The defaults are one second, speed 1 and seed 0. Speed 2 plays 0.8 seconds of ink in 0.4 seconds of accepted world time. Suspension pauses the effect. Physical speed, contact timing and heat are independent of lettering.

`scrambleOut` takes the same options and ends with blank lettering. Both effects keep the background and joins. A retiring control or detached fragment keeps its impression at release. Only a resolved, presented control accepts a new pointer action. Keyboard access stays with the native control.

## Catch a moving button

Drag **Build** by one end while calling `update("Build 42", 96, 1)`. The end follows your pointer while the layout spring pulls the button toward its new position. Release it in motion, then catch it on the way back. Try the same pull through the centre to see how the point of contact changes the spin.

`grab("job")` works with both `rich` and `elements`. The pointer takes hold after 3 CSS pixels of travel. A drag never activates the button, even if you return to the starting cell. A click still uses the current action. The original button keeps keyboard focus and activation. For touch, set `touch-action: none` on the drag area as in the example.

To allow dragging only while editing, install `follow("job")` once and add `world.select(editing, on => on ? [grab("job")] : [])`. Switching editing off releases the grip and keeps the current motion. A fixed control stays fixed.

## Push through a row of jobs

Use `solid` on each control that should take part in collisions. Add this to the setup for a fitted row with three keys. Each job keeps its own layout target and action.

```ts
import { follow, grab, signal, solid, type Setup } from "@promptctl/motion";

function equipRow(w: Setup<"build" | "tests" | "deploy">) {
  const surface = { friction: signal(0.3), restitution: signal(0.1) };
  for (const key of ["build", "tests", "deploy"] as const)
    w.use(follow(key), solid(key, surface));
  w.use(grab("build"));
  return surface;
}
```

Pull Build straight into Tests and watch Deploy move too. Call `surface.restitution.set(0)` on the returned surface and repeat the push to compare the rebound. Adjust sliding resistance independently with `surface.friction.set(0.6)`. Each property accepts a number or a `Reading<number>`. All three jobs share the same two readings.

To move Build to the end, give the parent enough height to drag it below both neighbors. Change the host order while holding it there, move across, then release over the opening. Keep the same keys and selection throughout. Clipping or removing a control withdraws its contact surface.

For a falling load and a moving stop, use `free("load")` and `hold("stop", { speed: 0.4 })` in place of the layout springs. Give both a solid surface. Free motion includes gravity at 9.81 m/s². A pin holds the current pose and travels with subsequent layout changes at the specified speed in metres per second, defaulting to 1. Removing a moving pin leaves its velocity on the released control. Install the stop's `solid` rule separately to switch off contact alone.

Friction is nonnegative. Restitution is Rapier's coefficient from 0 to 1. Start near zero for controls. Rapier 0.21 applies restitution sequentially at contact points. A high setting on a flat face can create spin and even add energy. In a head-on test of two identical 48 × 18 px controls at 1 m/s and restitution 1, the receiver reached 1.062 m/s.

Read `frame.contacts` once per simulation sample, even with multiple cameras. It lists solved impulses since the preceding sample in time order. Each record identifies the two keys and cut intervals, the point in metres, the time and duration in seconds, and the normal from A to B. `time` dates the start of the solve. `separation` is the signed gap between the witnesses in metres at that instant. A positive gap identifies an impulse applied in anticipation of contact. The impulses act on B along that normal and its tangent `[-ny, nx]`. Slip includes rotation. Each endpoint's signed work is in joules. Sum both values to distinguish a loss from a transfer by a moving stop. The solver has already applied the response. A sleeping pair emits no further impulses.

Rapier handles collision detection and resolves contact and joint loads together once per simulation interval. A tick can still split at an input change or when a moving pin arrives. The normal predictive range here is 1.6 mm. A fast body can reach a surface before Rapier reports an impulse in a later solve. Use the solved impulse and its interval for effects that react to contact. The exact instant of impact can fall between solves.

## Change the load on a moving control

An 80 × 20 px rectangle at 1 kg/m² starts with 1.6 g of material. Shorten the label to 40 px and it still weighs 1.6 g. The free control keeps its centre and velocity at that instant. Its spin changes to conserve angular momentum. Camera zoom changes only the image.

```ts
import { transfer, type World } from "@promptctl/motion";

export function loadJob(world: Pick<World<"job">, "commit">) {
  return world.commit(transfer("job", {
    add: { from: "hopper", mass: 0.0016, velocity: [0, 0] },
  }));
}
```

Adding that much stationary material halves the free rectangle's speed. A transfer uses kilograms, world velocity in m/s and spin in rad/s. Omitted velocity and spin start at zero. The source and destination name external reservoirs. Each portion takes its share by current mass. Incoming material sticks uniformly. Outgoing material carries its share of the old motion.

Use `{ remove: { to: "tray", mass: 0.0004 } }` to unload part of the sheet. To replace it in the same shape, combine `remove: { to: "tray", mass: "all" }` with `add`. This ends the old grips and gives the new material a distinct lifetime. Numeric removal must leave some of the original sheet. Removal happens first.

Read `frame.exchanges` once per sample. Each reshape or transfer reports the portion, time in simulation seconds, incoming and outgoing mass, momentum, angular momentum about the portion centre and kinetic energy. `impulse`, `angularImpulse` and `work` come from the layout or support. The change in kinetic energy equals incoming energy minus outgoing energy plus work minus dissipated `heat`, in joules.

## Undo a collision

Give Build the key `job` and its neighbor the key `tests`. Start with Tests on a layout spring. Call `controls` once when the layout is ready.

```ts
import { free, grab, hold, impulse, point, replace, solid, strike, type World } from "@promptctl/motion";

export function pinJob(world: World<string>) {
  const surface = { friction: 0, restitution: 0.3 };
  world.use(solid("job", surface), solid("tests", surface));
  const drive = world.use(hold("job"));
  return [
    replace(drive, free("job")),
    strike("job", point(0.5, 0.5), impulse(0.001, 0)),
  ] as const;
}

export function controls(world: World<string>) {
  const release = pinJob(world);
  world.use(grab("tests"));
  const history = world.record({ limit: 8 });
  world.commit(...release);
  return history;
}

export function compare(world: World<string>) {
  const before = world.checkpoint();
  const coast = before.fork();
  const nudged = before.fork();
  try {
    nudged.commit(strike("tests", point(0.5, 0.5), impulse(0.001, 0)));
    return [coast.advance(0.25), nudged.advance(0.25)];
  } finally {
    coast.dispose();
    nudged.dispose();
    before.dispose();
  }
}
```

After the impact, call `history.undo()`. Build returns to its pin and Tests loses the transferred momentum. `history.redo()` returns both bodies to the instant you pressed Undo. The next successful commit discards the redo branch. Direct inputs, drags and animation steps produce no history entries. Rewinding drops their effects since the saved boundary. Keep application state in sync after a successful return.

`commit` resolves the final rules, then applies strikes and transfers in order. A refused operation leaves the world and history intact. `batch` only gives commands a common time. Live readings and streams are connected atomically. A changed reading must match its saved value before reconnection.

Recording is optional. One recording per world keeps at most `limit` states across both directions, discarding the oldest past states first, then the most distant future states if needed. `maxBytes` limits serialized Rapier state to 8 MiB by default. Saved layouts and rules also occupy memory. If the new snapshot cannot fit, Motion throws `MotionError`. `canUndo` and `canRedo` indicate available entries. The same checks as checkpoint restore still apply. A successful explicit restore, new selection or layout retirement clears the stacks. Call `history.dispose()` to stop recording.

Call `compare(world)` mid-flight to see where Tests would land with and without a push. Each fork owns a solver and uses the layout, readings and grab targets saved at that instant. It has no subscriptions, camera or animation loop. Use the original installation handles with `replace`. For new settings, supply numbers or readings saved in the checkpoint. An unknown reading or a failed operation leaves the fork unchanged.

`advance(seconds)` runs the full requested interval in physical ticks. `advance(0)` samples the current instant. Each result includes pieces, elapsed simulation time, and the contacts and exchanges since the last sample. You can keep the results after disposal. Closing a fork, the checkpoint or the live world leaves other open forks alone.

You can use `const saved = world.checkpoint()` with recording off. Restore it more than once with `world.restore(saved)`, then call `saved.dispose()` to release it. Motion maps clock readings to the nearest third of a microsecond. Each 120 Hz tick spans exactly 25,000 of those units. A checkpoint keeps the time since the last physical update. Saving between two frames leaves the same 100 ms catch-up limit on that interval. Time spent in storage contributes nothing.

Restore the application's matching geometry and live values first. Keep the original installation handles. A new owner using the same rule is a different installation. Motion restores the physical state while using the host's current ink, order and actions. A mismatch or a checkpoint from another world throws `MotionError` and leaves the live session usable. You can restore a pull while the same pointer still holds its spring. A later press at the same spot is a different grip.

## Connect live inputs

Each job completion can nudge a button, even if several jobs finish in a single update. Use `events` for occurrences and `signal` for a current value. A MobX 7 application can supply the same reading using `observe` from `@promptctl/motion/mobx`. Here the job button already follows its layout. Share one feed across any number of fits.

Each stream keeps one route per world. An emission uses the targets in that route at the start of delivery, including repeated kicks. Change the route while delivering and the next emission uses the new targets, even if it happens inside the first delivery. Listeners receive notifications in emission order.

```ts
import { events, impulse, kick, type Impulse, type World } from "@promptctl/motion";
import { observe } from "@promptctl/motion/mobx";

export function jobFeed(settings: { notify: boolean }) {
  const finished = events<Impulse>();
  const notify = observe(() => settings.notify);
  return {
    connect(world: World<"job">) {
      return world.select(notify, on => on ? [kick("job", finished)] : []);
    },
    complete() { finished.emit(impulse(0.001, 0)); },
  };
}
```

Pass an observable settings object. Keep the stop returned by `feed.connect(world)` to disconnect early. With plain inputs, replace the selector with `signal(true)` and call `notify.set(false)` to stop future nudges. The same effect is available without a switch through `world.use(kick("job", finished))`. Every `use` and `select` owns just its group. Stops are idempotent. Disposing the world releases them all. A failed replacement reports the source through the device and keeps the previous group.

Use `observe(() => store.generation)` with `elements.bind` when a button changes meaning. Increment that counter on every semantic change. Switching Send to Inspect and back in one MobX action cancels a held press even if the user only sees Send. For RichJS, capture that counter alongside the label when building the commit. Read live state on activation.

Each kick supplies one total impulse, shared among the moving pieces by mass. The stream delivers to current fits before notifying public listeners. A rigid control starts fixed unless it has a drive. Removing `follow` releases the moving material under gravity. Reinstall it to return toward the latest layout target. Initial density and cuts are set at admission. Each piece keeps its mass through resize. One material and one drive can claim a key, even before fitting. Several kicks can contribute.

Use `world.beforeFrame(() => world.commit(hit))` when the display should show the instant of impact. Motion advances the previous state to the next sample, applies the edit there and paints the break. The debris travels on the following tick. Schedule input on a live layout and call the returned function to cancel. A refit preserves the queue and suspension holds it until resume. Rejection, replacement, retirement or disposal cancels it. Callbacks added during input run on a later frame. A plain `world.commit(hit)` still takes effect immediately.

`world.batch(() => { feed.complete(); feed.complete(); })` dates both events at one instant in that world. Another world uses its own clock. The solver admits up to 100 ms after a stall. Call `const resume = world.suspend()` to pause explicitly, then `resume()` when the view returns. The last resume releases the pause. Kicks during a pause or without an available moving target are reported as skipped. They never replay. A frame reports cumulative `simulatedSeconds` and `omittedSeconds` for motion. Sleeping creates no simulation debt.

## Change a moving stop’s speed

Pass a reading directly to the setting you want to change. Here a stop moves at a configurable speed while a job receives nudges from two event streams. A lock can hold the job in place mid-flight.

```ts
import { events, follow, hold, kick, signal, type Impulse, type Setup } from "@promptctl/motion";

export function movingStop(w: Setup<"job" | "stop">) {
  const speed = signal(0.2);
  const started = events<Impulse>(), finished = events<Impulse>();
  w.use(hold("stop", { speed }), kick("job", started), kick("job", finished));

  const locked = signal(false);
  w.select(locked, on => on ? [hold("job")] : []);
  w.select(locked, on => on ? [] : [follow("job")]);
  return { speed, started, finished, locked };
}
```

Call `const { speed, started, finished, locked } = movingStop(world)` once. Move the stop in the layout, then call `speed.set(0.4)` during the trip to double its speed without changing the destination. To use MobX, pass `observe(() => settings.speed)` as the speed instead. To fix the speed, pass a number.

Import `impulse` and try `started.emit(impulse(0, 0.0002))`. While the job moves, call `locked.set(true)`. The pin takes over from the layout spring at the job’s current pose. Subsequent refits still carry the pin. Call `locked.set(false)` to let the spring bring the job back to its latest target.

The two selectors illustrate a handoff between independently installed groups. When one component owns both modes, use a single `w.select(locked, on => [on ? hold("job") : follow("job")])`. Both `use` and `select` accept the same `Rule<K>` definitions.

Each world samples a shared reading once per notification. Every affected setting and selector in that world changes together. If any value or ownership claim fails, the world keeps its previous settings and rules, reports the source and error through the device, and listens for the next change. Separate readings and separate worlds update independently. A rejected kick drops only that occurrence.

**Migrating early callers.** Replace the `bindInputs` speed connection with `hold("stop", { speed })` and each kick connection with `kick("job", source)`. Change `events<Vec>()` to `events<Impulse>()` and `source.emit([x, y])` to `source.emit(impulse(x, y))`. This keeps local points and impulses distinct even when both contain two numbers.

## Hang one control from another

A spring joins two points of material. Each end names a control and a `point(u, v)` on it. Stiffness is in N/m, damping in N s/m and the rest length in metres.

```ts
import { free, hold, point, spring, type Setup } from "@promptctl/motion";

export function hangTag(w: Setup<"hook" | "tag">) {
  w.use(hold("hook"), free("tag"));
  return w.use(spring({ key: "hook", at: point(0.5, 0.5) }, { key: "tag", at: point(0.5, 0.1) },
    { stiffness: 2, damping: 0.05, length: 0.03 }));
}
```

Each `use` or `select` owns the springs it chooses, so each can be added and removed independently. Within one owner a spring's two points identify it, in either order. Choosing an equal spring again changes nothing, and one group cannot put two springs on the same points. Different kinds of joint can share a pair. Separate owners may join the same two points, and each of their springs acts. A change to a spring's stiffness, damping or length changes only that owner's spring, from that instant. Stiffness and damping accept live readings like other settings. A moving pin carries its end. A moving anchor, impulse or change in load wakes the affected endpoints so the host schedules a step. The whole connected chain participates in that first solve, including the last link of a long chain. Fixed and pinned supports isolate separate branches.

While either control awaits its first fit or coasts after removal, the connection is suspended. A refit that leaves no material under an installed point suspends that connection alone. It acts again once both points are back on material. A new spring whose point misses measured material refuses the change, and the world keeps its previous rules and grips. A full material replacement keeps the connection on the new material.

When a support breaks, a spring or grip on surviving material keeps its joint and the impulse accumulated by the solver. A point on material that breaks away loses its connection.

A checkpoint captures installed connections and their current loads. Undo and Redo restore the complete world, including the spring settings and the material beneath both endpoints. A live setting must match the saved reading before restore.

## Fire a letterpress punch

Fit three buttons side by side with keys `bed`, `letter` and `block`. Label them **Press**, `[ A ]` and `[   ]`. The letter is the moving punch. Its drive gives it a running start on a horizontal rail. The printing block starts 75 mm beyond the letter’s face, latched to the bed.

```ts
import {
  drive, follow, free, grab, initial, observeTouches, point, rail, replace, solid, weld,
  type Observation, type Setup,
} from "@promptctl/motion";

export function typePress(w: Setup<string>) {
  const end = (key: string) => ({ key, at: point(0.5, 0.5) });
  const slide = (key: string) => rail(end("bed"), end(key), { axis: "x" });
  const face = { friction: 0, restitution: 0 };
  w.use(observeTouches(), slide("letter"), grab("letter"), solid("letter", face),
    free("block"), initial("block", { offset: [0.075, 0] }), solid("block", face));
  const punch = w.use(drive("letter", { x: 0.001, y: 0 }));
  const latch = w.use(weld(end("bed"), end("block")));
  return {
    coast: replace(punch, free("letter")),
    retract: replace(punch, follow("letter")),
    unlatch: replace(latch, slide("block")),
  };
}

export function stamped(frame: Observation<string>) {
  return frame.touches?.some(({ a, b }) =>
    (a.key === "letter" && b.key === "block") ||
    (b.key === "letter" && a.key === "block")) === true;
}
```

Call `const { coast, retract, unlatch } = typePress(world)` before the first fit. After 0.2 seconds of motion, save a checkpoint. Let the drive keep pressing until `stamped(frame)` first returns true. Change the block’s label to `[ A ]` and call `world.commit(retract)` to bring the punch home on its layout spring.

Try three forks of that checkpoint. Call `branch.commit(retract)` to reverse the punch before impact. The block stays blank. Try `branch.commit(unlatch)` to exchange the weld for a rail. Now the block slides away when the letter hits it. The `initial` offset applies only at admission, so changing the label or opening the latch keeps the current position.

Finally, try `branch.commit(coast)` to switch off the drive. The punch keeps its momentum, but the solver can slow it across a tiny gap. Using `observeTouches()` lets the press wait for the two faces to touch before printing. A predictive impulse alone leaves the paper blank.

- `rail(guide, carriage, { axis: "x" })` aligns the pieces and permits sliding along the guide’s local x axis. Use `"y"` for the other axis. The order matters.
- `weld(a, b)` uses the points to select pieces and captures their relative pose when they attach. If either point loses its material, the weld releases. It takes the new pose when both points return. `pivot(a, b)` brings the two material points together and allows rotation. `cord(a, b, { length: 0.08 })` pulls only at the 80 mm limit.
- `damper(a, b, { damping: 0.36 })` opposes relative motion along the line between the points. Rapier solves it as a spring with zero stiffness. A damper and spring can share both endpoints within one installation. Use positive damping in N·s/m and remove the rule to cut it.
- `drive` applies a world-space force in newtons, shared by mass across a control’s pieces. Both components accept readings. `driveWork` sums signed force times displacement for these drives. `dampingLoss` estimates the energy dissipated by dampers and damped springs from relative speed at both ends of each solve interval. Both report joules since the previous sample. They exclude contact, layout and pin work.

## Bend a loaded strip

Lay out four buttons in a row. Use `bracket`, `gate`, `weight` and `reset` as their keys, with labels **Pin**, **Release gate**, **Run** and **Reset**. Allow room below the row. Call `suspendLoad(world)` before fitting it.

```ts
import { drive, grab, hold, material, point, signal, solid, weld, type Setup } from "@promptctl/motion";

export function suspendLoad(w: Setup<string>) {
  const modulus = signal(105000);
  const load = signal(0.05);
  const end = (key: string, u = 0.5) => ({ key, at: point(u, 0.5) });
  w.use(
    hold("bracket", { speed: 0.25 }),
    material("gate", {
      density: 1, cuts: [],
      elastic: { depth: 0.005, modulus, drag: 18, maxStrain: 0.15 },
    }),
    grab("gate"), solid("gate", { friction: 0.3, restitution: 0 }),
    weld(end("bracket"), end("gate", 0)),
    weld(end("gate", 0.98), end("weight")),
    material("weight", { density: 0.5, cuts: [] }),
    drive("weight", { x: 0, y: load }),
  );
  return { load, modulus };
}
```

Try `load.set(0)` while the gate is bent. The weight springs up and settles under gravity. Drag the gate or click its label in motion. Restore the load, then try `modulus.set(210000)` to stiffen the support. Connect either setting to a live reading.

For a RichJS row, choose distinct backgrounds for the gate and its weight to separate the labels as they turn together.

The first rectangular fit sets the unstressed shape and mass. A refit maps the current ink onto that material. The bracket follows layout and pulls the strip with it. The strip itself moves freely unless driven or attached. Use `drive` for an applied force, and put `hold` or `follow` on a rigid support. A weld clamps the nearest of nine cross sections to a rigid body at the current pose. Each section takes one clamp. Cutting a sheet into separate pieces and transferring mass require rigid material.

Rapier solves a 2D grid of 32 triangular elements with corotational linear elasticity and zero Poisson ratio. Depth in metres converts Young’s modulus in pascals into in-plane stiffness. Drag is a particle damping rate in inverse seconds. `frame.deformations` reports peak absolute principal strain, elastic energy and total particle kinetic energy for each strip. This kinetic energy already includes translation and rotation. Past `maxStrain`, `withinLimit` becomes false. The material remains visible and moves, but the linear law is outside its stated range. Choose a stiffer material or reduce the load.

`elasticWork` is the signed change in stored energy from changing the modulus. `dampingLoss` includes the estimated energy lost to particle drag. Both cover the interval since the last sample. Solver losses and work from a moving support are separate from these quantities.

A `drive` supplies a total force in newtons across all particles. A whole-strip kick changes their common velocity by the requested impulse divided by total mass. An impulse at `point(u, v)` acts on the containing triangle, preserving both the impulse and its moment. Three.js picks the visible surface, including buttons with collision disabled. Rapier handles physical contact on the deforming boundary.

For a physical contact patch, pass its witnesses from one solve to `contactStress(points, area)` with the loaded area in square metres. The result gives mean pressure and signed shear in pascals. The function excludes predictive impulses across a gap and returns `undefined` if none bear on the patch. A point alone gives no area. Pressure and shear use each witness’s local normal and tangent and the recorded solve duration.

For two deformable meshes, the [Rapier fork](https://github.com/brandon-fryslie/rapier) exposes normal and friction impulses without their contact positions. Such pairs have no witnesses in `frame.contacts`. An empty list gives no pressure measurement for the pair.

Use `const stop = world.use(observeTouches())` to query which solids touch at each sample. Import `observeTouches` from `@promptctl/motion`. The resulting `frame.touches` array includes resting, pinned, sleeping, and deformable-to-deformable pairs, even when no impulse was emitted. It excludes predictions across a gap. An empty array means no solids touch. Call `stop()` when finished. With no observers installed, Motion skips the extra query and `frame.touches` is `undefined`. Solving collisions and reporting impulses in `frame.contacts` work either way.

## Cool a heated control

Show a heater cooling after a pulse. A nearby plate gives you an ambient reference. Each control and spark cools independently through convection and thermal radiation, even when their shapes touch.

```ts
import {
  deposit, environment, heat, population, signal, thermal, type Population, type Setup, type World,
} from "@promptctl/motion";

export function heatRow(w: Setup<"heater" | "plate">) {
  const ambient = signal(300);
  const sparks = population({ mass: 1.5e-6, area: 1.2e-4 });
  const metal = { specificHeat: 140, convection: 160, emissivity: 0.75 };
  w.use(
    environment({ kelvin: ambient }),
    sparks,
    thermal(sparks, { specificHeat: 140, kelvin: 900, convection: 150, emissivity: 0.8 }),
    thermal("heater", { ...metal, kelvin: 620 }),
    thermal("plate", { ...metal, kelvin: 300 }),
  );
  return { ambient, sparks };
}

export function pulse(world: World<"heater" | "plate">, sparks: Population) {
  world.commit(
    heat("heater", { kelvin: 680 }),
    deposit(sparks, [{ at: [0.04, 0.01], kelvin: 950 }]),
  );
}
```

`specificHeat` is in J/(kg·K), temperatures are in kelvin (`> 0`), `convection` is in W/(m²·K), and `emissivity` is in `[0, 1]`. Each portion’s heat capacity is `mass * specificHeat`, and its exposed area follows its physical material footprint. Use `heat("heater", { joules: 0.4 })` to add energy instead of setting a temperature.

Read `frame.thermal.bodies` and `samples(frame, sparks)` on completed observations. Impacts, elastic particle drag, damped joints and `transfer` mixing can still heat the affected material through mechanical energy loss. Cooling continues after rigid bodies sleep and stops scheduling frames at equilibrium. `frame.thermal.transfers` records discrete energy changes by target and source. For net energy added since the last frame, sum those signed joules and add `environmentJoules - emittedJoules`.

## Light neighboring controls

Mount a lamp on a moving control. A vane 60 mm above the other controls casts a shadow across them. With the lamp 120 mm above the receivers, sliding the vane 10 mm moves its shadow 20 mm. Set `vaneHeight.set(0)` to lower it out of the beam, or change `power` to dim the lamp.

```ts
import { Oklch } from "@promptctl/rich-js";
import { elevation, hold, lamp, point, signal, thermal, type Setup } from "@promptctl/motion";

export function lightRow(w: Setup<"carrier" | "vane" | "plate" | "chip">) {
  const power = signal(0.24);
  const vaneHeight = signal(0.06);
  w.use(
    hold("carrier"), hold("vane"), elevation("vane", vaneHeight),
    lamp({ key: "carrier", at: point(0.5, 0.5) }, {
      height: 0.12, candela: power, color: new Oklch(0.94, 0.04, 85),
    }),
    thermal("chip", { specificHeat: 220, emissivity: 0.8, kelvin: 2700 }),
  );
  return { power, vaneHeight };
}
```

The white default spotlight points straight down. Its height is measured in metres above the anchor's sheet. Height and intensity accept numbers or live readings. Each lamp follows its material point through motion and bending. It shines while the point belongs to fitted material. Multiple lamps can share a support. `elevation` raises a keyed layer toward the camera for lighting, overlap and picking. It leaves planar contacts unchanged.

All opaque sheets receive light. The original sRGB ink supplies the ambient appearance and the diffuse reflectance. Direct light adds in linear RGB. Black ink absorbs it. Each raised face can interrupt the light from one source while another still reaches the same point.

Heat from a pulse, contact or fracture lights nearby material as well as the hot piece itself. Visible emission rises from deep red above 700 K through amber to white near 2,700 K. Intensity follows emissivity and the fourth power of temperature. Each portion casts light from its centre with power proportional to area. The point sits one equivalent disk radius above the sheet and fades out at ten radii. This display uses the existing thermal state without changing energy or motion.

In the Motion playground, choose **Progressive Fracture**, **White-hot strike**, then **Shatter row**. Raise the floor while the chips fall, or adjust **Anvil lamp** to compare the light carried by the floor.

## Launch particles in a current

A signal supplies fan thrust in newtons. Each nozzle call adds a batch at the current world time. Stop calling it to close the nozzle. The existing grains keep flying. Remove the fan and the field carries the remaining wake.

```ts
import { air, fan, population, signal, thermal, type World } from "@promptctl/motion";

export function nozzle(world: World<string>) {
  const thrust = signal(0.004);
  const grains = population({
    mass: 1e-6, area: 0.0001,
    flight: { radius: 0.002, color: 0xff9060, extent: [0.48, 0.24] },
  });
  const remove = world.use(
    air({ columns: 24, rows: 12, spacing: 0.02 }),
    grains, thermal(grains, { specificHeat: 400, convection: 12 }),
  );
  const stopFan = world.use(fan({ at: [0.11, 0.09], x: thrust, y: 0 }));
  return {
    thrust, stopFan,
    launch(x: number) {
      world.emit(grains, Array.from({ length: 36 }, (_, i) => ({
        at: [x, 0.06 + i * 0.002] as const,
        velocity: [0.2, 0] as const, angle: 0, spin: 3, kelvin: 400,
      })));
    },
    dispose() { stopFan(); remove(); },
  };
}
```

World coordinates are metres right and down from the fit origin. One metre spans 1,000 CSS pixels at unit zoom. Velocity is in m/s, angle in radians and spin in rad/s. The disk radius controls ink and Rapier contact. Mass in kg, area in m² and the dimensionless drag coefficient determine the response to relative flow. Flight defaults to scene contacts. Set `contacts: "all"` for mutual collisions. A centre leaving the box from `origin` (default zero) to `origin + extent` exports its material. Camera crops leave its trajectory intact. Omit `flight` for stationary thermal samples. Use `world.commit(deposit(...))` for a reversible launch.

Use `wind({ x, y })` to prescribe velocity instead of installing the field and fans. Outside a field this velocity also supplies the ambient gas, which defaults to still air. Removing the field and its fans isolates populations aerodynamically while preserving their gravity and contacts.

The open field covers columns × rows from the world origin. Choose spacing small enough to resolve the obstacles and passages. A rigid `solid` intercepts links between cell centres. A feature missing every link has no resolved surface. Depth defaults to 0.16 m, density to 1.2 kg/m³ and isothermal pressure wave speed to 2.5 m/s. Each camera reads the same completed field through `frame.air?.at([x, y])`.

`frame.particles` holds surviving batches in installation order with packed position and velocity pairs. Each thermal batch shares its particle batch ID. `frame.gas` reports prescribed reactions, drag dissipation and particle exports. `frame.air` reports current gas mass, momentum and moment about the origin. Since the previous sample, fan and support impulses enter the gas, particle and mobile solid impulses leave it, and exports cross open edges. Work is in joules. Sampling drains these interval totals once for all cameras.

## Break an overloaded support

Add `fracture: { strength, toughness }` alongside `elastic` on `material` so local stress and available internal work decide whether a loaded support flexes intact or ruptures outward from an impact into irregular hot fragments.

By default, fragments collide with each other and can pile up. For a dense spray, use `solid("span", { friction: 0.38, restitution: 0.12, fragmentContacts: "scene" })`. Detached pieces with this setting pass through one another while still hitting intact material and pieces using the default `"all"`. Each fragment keeps the setting it had when it became visible. Rapier handles filtering and continuous detection. An explicit `observeTouches()` still reports geometric touch independently of collision response.

```ts
import {
  environment, free, hold, material, point, signal, solid, thermal, weld, type Setup,
} from "@promptctl/motion";

export function ruptureSupport(w: Setup<"wall" | "beam" | "floor">) {
  const strength = signal(32000);
  const toughness = signal(0.45);
  const surface = { friction: 0.35, restitution: 0.1 };
  const end = (key: "wall" | "beam", u = 0.5) => ({ key, at: point(u, 0.5) });
  w.use(
    environment({ kelvin: 300 }),
    hold("wall"),
    free("beam"),
    solid("beam", surface),
    material("beam", {
      density: 2,
      cuts: [],
      elastic: { depth: 0.008, modulus: 45000, drag: 4, maxStrain: 0.16 },
      fracture: { strength, toughness },
    }),
    thermal("beam", { specificHeat: 220, kelvin: 540, convection: 120, emissivity: 0.75 }),
    weld(end("wall"), end("beam", 0)),
    hold("floor", { speed: 2.5 }),
    solid("floor", surface),
    material("floor", { density: 4, cuts: [] }),
    thermal("floor", { specificHeat: 220, kelvin: 300, convection: 120, emissivity: 0.7 }),
  );
  return { strength, toughness };
}
```

`strength` is failure stress in pascals (`N/m²`) and `toughness` is Griffith fracture surface energy in `J/m²`. Both accept numbers or live `Reading<number>` inputs. Below either threshold, the support flexes elastically without losing mass—including non-rectangular connected footprints with RichJS Powerline arrows and notches. When local strain, strike shock, or contact patch stress and available internal work exceed the thresholds, the support parts progressively outward from the impact into dozens to hundreds of irregular polygonal pieces combining heavy chunks with small chips over its actual fitted area.

Severed pieces appear in `frame.pieces` and `frame.thermal.bodies` with `status: "detached"`. They keep the retiring ink of the region they came from across subsequent label updates or layout removals, depth-occlude controls behind them without activating actions or grips, retain their thermal energy plus fracture dissipation heat, and collide genuinely with live moving surfaces. Surviving outer remnants bearing a joint stay `fitted` until the cohesive front reaches their anchor or the joint is removed. Read `frame.fractures` once per sample for each progressive split’s `origin`, `crackLength`, `detachedCount`, `remnantCount`, conserved `before` and `after` states, claimed `contactWork`, `damageEnergy`, `heat`, and `separationEnergy`.

For a predictable strike location, a [checkpoint fork](../../site/ui/motion-scenes.ts) can exercise the impact while the scene loads. Each intact sheet retains the last two cut patterns used at exact material coordinates. A later strike checks current stress and available work before using the geometry. The fork owns its poses, velocities and heat. Dispose the fork and checkpoint when preparation finishes. This trades setup time for lower first-input latency.

## Set the lower edge of the world for debris

Loose material falls under gravity, collides with the scene and can come to rest. By default it leaves once the whole piece is below Y = 2 m (2,000 logical pixels). Positive Y points down. For a deeper scene, import `debris` from `@promptctl/motion` and install `world.use(debris({ bottom: 5 }))`. A world has one outlet. Its height accepts a number in metres or a live `Reading<number>`. Panning, zooming or adding another view leaves it in place.

This applies to broken chips, withdrawn deliveries and unrestrained outgoing supports, even if a strike failed. A fitted control or a piece still being drawn to its seat stays under its own rules. Each crossing records a single outgoing transfer to `"spent"` in `frame.exchanges`. Look in `frame.thermal.transfers` for the heat carried out.

A chip on a floor above the outlet can sleep there, still available for contact or recovery. Removing the floor can wake it. Switching drawings or reaching a fracture milestone leaves existing loose pieces on their trajectories.

## Gather material on a live control

Install this on a new key before its first fit. External supply creates rigid material and owns its initial offset and drive. Its two pieces start 56 mm below the reading. Move the control during flight or put a solid across one end. Unobstructed pieces can seat independently. Remove the obstruction to let the others finish.

```ts
import { gather, material, solid, type Setup } from "@promptctl/motion";

export function badge(world: Setup<string>, key: string) {
  world.use(
    material(key, { density: 2, cuts: [0.5] }),
    solid(key, { friction: 0.25, restitution: 0.1, fragmentContacts: "scene" }),
  );
  return world.use(gather(key, { supply: { from: "stock", offset: [0, 0.056] } }));
}
```

To recover hot chips after a break, keep the fitted key and its solid surface and install `world.use(gather("beam", { supply: "recover" }))`. Each piece returns to its own cut on that admission. It keeps its velocity, spin and heat. An empty admission, missing material or incompatible heat capacity leaves a gap. Choose `fragmentContacts: "scene"` for dense fragments that need to pass each other. With full contact chips can jam on the way back.

The fitted drawing acts as a planar adhesive backing. Two damped springs align each cut. A fixed joint engages when the piece touches the backing, aligns and slows on a clear footprint. Incoming ink follows the live drawing, but only seated coverage answers a click. Moving the fit releases the old seats and draws the pieces to their new positions. Calling the returned disposer or removing the key releases the material under gravity. A later admission has its own supply.

Read `frame.exchanges` for the mass delivered from the named source once at admission. `frame.captureWork` reports net work in joules during approach, including damping and the support carrying the weight. It measures the change in kinetic and gravitational potential energy less work done by solid contacts. It can be negative when the drive brakes fast debris.

## Switch drawings at a fracture milestone

Install one transition on the world. Publish a different selection when the host commits the new drawing. Its first ready fit appears immediately. Starting with a null selection instead lets the first drawing assemble.

```ts
import { afterAssembly, assemble, chain, shatter, type World } from "@promptctl/motion";

export function switchDrawings(world: World<string>) {
  const exit = shatter({ front: "left-to-right", speed: 0.18 });
  const enter = assemble({ supply: "new", offset: [-0.025, 0.055] });
  const transition = world.use(chain(exit, "lastBreak", enter));
  return {
    retireWhenSeated() { world.commit(afterAssembly(exit)); },
    dispose: transition,
  };
}
```

Each row starts at the left. When the right tip comes free, even inside a larger fragment, the press moves to the next support. Speed scales crack propagation alone. Gravity, collisions and cooling keep their own pace, so changing speed can change the outcome. A press on rigid stock applies opposing pressure (8,000 Pa by default). An elastic strip takes a local impulse through its material impedance. Insufficient pressure or fracture work can stop a row. Use `world.use(shatter())` alone for an exit with instant replacement as space clears, or `world.use(assemble())` for an entrance alone. A null destination runs just the exit.

For a drawing with many small controls, `shatter({ grainSize: 0.016 })` gives compressed rigid stock a nominal grain width of 16 mm. Each cut gets up to one fracture site per square grain of material, rounded up, with at least two sites and at most the usual detail. The actual fragments follow the cut geometry and available fracture work. To size a grain from your layout, divide a length in CSS pixels by `pixelsPerMetre`.

Choose `"firstOpening"` to supply the first clear cut, `"lastBreak"` for the final support starting to break, or `"cold"` once all supports have broken away and their hot material has cooled or left the world. A failed strike that falls away intact never counts as a break. Every cut still needs space at supply and at seating. Stock offsets are in metres. Use `material` to divide an incoming control into multiple cuts. The default press uses cooling stock and scene-only fragment contact. With explicit `thermal` and `solid` rules, an insulated hot chip on a floor can keep a cold gate closed.

The world can sleep with a gate closed or a seat obstructed. A refit that opens space can restart delivery. Conversely, the last label can finish seating while debris continues to fall.

Layout delivery owns a receiving key’s stock and offset. Remove keyed `gather` and `initial` rules before admitting that key through a transition. As with other stock, arriving cuts are rigid. A later press uses the configured thickness, modulus and fracture law when present.

For a badge sequence, start from null, commit the badge and call `retireWhenSeated()`. Keep publishing live readings under its selection. The exit takes its imprint when seating finishes. Subscribe with `world.milestones.listen(event => …)` to observe `"retirement"`, openings, breaks and cooling once per world. Match `event.departure` from retirement to its `"cold"` occurrence before publishing the next pair of badges. The returned function ends the subscription. Each event carries `time` in physical seconds and also appears in the frame’s `milestones`. Changing selection supersedes pending delivery and queued exits. A seated portion can break again and withdrawn material keeps its motion. The newly assembled label answers its current action once all its cuts seat.

## Refit a strip and inspect it at a second scale

Use `FlexStrip.fit` to wrap at a width or `FlexStrip.fitRows` to choose the rows. In `fitRows`, an empty row leaves vertical space. An entry with `spaceBefore: 3` opens a three-cell gap between the exposed caps, as in the [launch example](example/hosts.tsx). These gaps have no material or actions, so fragments remain visible as they pass through.

Send the next fit in one revision. Use each key once per fit. During a reorder or wrap the keys keep their material. `frame.members` records layout order, including keys admitted as `clipped` before they have any visible area. `frame.members[i].fractured` reports a break in the current admission even if older debris shares its key. `frame.pieces` lists actual material. A visible separator can give an empty label material. A fully clipped first admission creates none. Removal cancels input immediately. The last control in the fit paints above its neighbors. Only the foremost material can receive a press, including when it covers an active control with a separator. Removing a visible control with a drive releases it, exactly as ending the drive first would. Pinned material keeps the velocity of its trip, and all of it coasts under gravity as `retiring` for 180 ms. The coasting material passes behind the current controls. A later admission starts at the new target. Without a transition, a new selection replaces the controls immediately and loose debris keeps moving. An unsupported proposal withdraws the image and input, preserving the last accepted selection’s motion and action generations until a valid commit.

For a magnified view call `const detail = world.view(otherRoot, 1.5)`. Each camera sees the same completed sample with independent pixels and input. The camera looks from the top left. Use `detail.zoom(2)` to change scale, `detail.retry()` to redraw after changing the output size and `detail.dispose()` to release just that view. Use independent worlds when the layout itself changes.

## Keep React buttons live

Use React 19 callback refs on the real buttons. Keep the canvas in a positioned parent and mount React into a child of that parent. The component below publishes the layout after refs are attached, even when a reorder leaves every size unchanged.

```tsx
import { useCallback, useLayoutEffect } from "react";
import { elements, follow, motion, type Clock, type Device, type Elements } from "@promptctl/motion";

export type Job = { id: string; label: string; run(): void };

export function equip(root: HTMLElement, device: Device, clock?: Clock) {
  const layout = elements<string>(root, clock);
  const world = motion(layout, device, w => {
    w.use(follow("build"), follow("tests"), follow("deploy"));
  });
  return { layout, world };
}

function Button({ job, layout }: { job: Job; layout: Elements<string> }) {
  const bind = useCallback((node: HTMLButtonElement | null) =>
    node ? layout.bind(job.id, node) : undefined, [layout, job.id]);
  return <button ref={bind} type="button" onClick={job.run}>{job.label}</button>;
}

export function Jobs({ jobs, layout }: { jobs: Job[]; layout: Elements<string> }) {
  useLayoutEffect(() => { layout.commit("release"); });
  return <>{jobs.map(job => <Button key={job.id} layout={layout} job={job} />)}</>;
}
```

Give the parent the class `release` and use this CSS. During motion the original nodes retain focus and keyboard order. The canvas carries the focus ring. Use a dedicated container for the participating buttons.

```css
.release { position: relative; width: 600px; height: 168px }
.release > div { display: flex; flex-wrap: wrap; align-items: flex-start }
.release button {
  appearance: none; border: 0; border-radius: 0; padding: 8px 16px;
  font: 16px/24px monospace; color: white; background: #46367c; white-space: pre;
}
.release[data-motion-presented] > div { opacity: 0; pointer-events: none }
```

Call `equip` once per panel. Pass its layout to `Jobs`, update the jobs in React as usual, and dispose the world on unmount. Use a stable key for one action. If the same node can change meaning, pass a generation reading as the third argument to `bind`. Plain text can include line breaks. Use solid, opaque rectangular controls with normal spacing and plain text. Decorations, transforms, gradients, borders and shadows need native paint. Call `layout.commit` after imperative label, style or disabled changes too. The parent can use positive axis-aligned scaling. Unsupported drawings fall back to the original control.
