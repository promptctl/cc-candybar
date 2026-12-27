import { display } from "../../../../packages/motion/src/display";
import {
  PhysicalTime,
  unitsPerSecond,
  unitsPerMs,
} from "../../../../packages/motion/src/time";
import type { Grip } from "../../../../packages/motion/src/grip";
import { frameGraph } from "../../../../packages/motion/example/frame-graph";
import { initial, ready, tank, type Setup } from "./tank";
import { view } from "./view";

const byId = (id: string) => document.getElementById(id)!;
const state = byId("state");
async function start() {
  await ready();
  const canvas = document.querySelector("canvas")!;
  const painter = view(canvas),
    graph = frameGraph(byId("graph"));
  let setup = initial,
    t = tank(setup);
  let held: { pointer: number; grip: Grip } | undefined;
  let clock = new PhysicalTime(performance.now()),
    last = 0,
    paused = false;
  const animation = display(window, frame);
  const cut = document.querySelector<HTMLButtonElement>("#cut")!;
  const pause = byId("pause");
  const period = unitsPerSecond / 120;
  function frame() {
    const now = performance.now();
    if (!paused && !t.idle) {
      const current = clock.at(now);
      // Discard time outside the active display interval on a suspended tab.
      last = Math.max(last, current - 8 * period);
      while (current - last >= period && !t.idle) {
        t.step();
        last += period;
      }
    }
    const xy = t.positions();
    painter.draw(t, xy, setup.density < 1000);
    const label = paused ? "Paused" : t.idle ? "Resting" : "Running";
    if (state.textContent !== label) state.textContent = label;
    graph.frame(t.tick);
    if (!paused && !t.idle) animation.schedule();
    else graph.pause();
  }
  function wake() {
    last = 0;
    clock = new PhysicalTime(performance.now());
    paused = false;
    pause.textContent = "Pause";
    cut.disabled = !t.joint;
    animation.schedule();
  }
  function release() {
    if (!held) return;
    const { grip, pointer } = held;
    held = undefined;
    grip.release(performance.now());
    if (canvas.hasPointerCapture(pointer))
      canvas.releasePointerCapture(pointer);
  }
  function reset(next: Setup) {
    const fresh = tank(next);
    release();
    t.dispose();
    t = fresh;
    setup = next;
    graph.pause();
    byId("count").textContent = t.liquid
      ? (t.positions()!.length / 2).toLocaleString("en-US") + " particles"
      : "Rigid ballast";
    wake();
  }
  const events = new AbortController();
  const options = { signal: events.signal };
  const on = (id: string, run: () => void) =>
    byId(id).addEventListener("click", run, options);
  for (const id of ["shake", "turn"] as const)
    on(id, () => {
      release();
      t.driveVessel(id);
      wake();
    });
  on("cut", () => {
    t.cut();
    wake();
  });
  for (const payload of ["drop", "miss"] as const)
    on(payload, () => reset({ ...setup, payload }));
  on("reset", () => reset({ ...setup, payload: "tag" }));
  on("pause", () => {
    if (paused) {
      wake();
      return;
    }
    release();
    paused = true;
    pause.textContent = "Resume";
    animation.schedule();
  });
  const selector = (name: string) =>
    document.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`)!
      .value;
  document.querySelector("form")!.addEventListener(
    "change",
    () => {
      const load = selector("load");
      reset({
        load: load === "dense" || load === "ballast" ? load : "water",
        payload: "tag",
        density: Number(selector("density")),
      });
    },
    options,
  );
  canvas.addEventListener(
    "pointerdown",
    (e) => {
      if (held || e.button !== 0) return;
      const { x, y } = painter.locate(e);
      const grip = t.grab(x, y);
      if (!grip) return;
      held = { pointer: e.pointerId, grip };
      canvas.setPointerCapture(e.pointerId);
      wake();
    },
    options,
  );
  canvas.addEventListener(
    "pointermove",
    (e) => {
      if (e.pointerId !== held?.pointer) return;
      const { x, y } = painter.locate(e);
      held.grip.move(performance.now(), [x, y]);
    },
    options,
  );
  for (const name of [
    "lostpointercapture",
    "pointercancel",
    "pointerup",
  ] as const)
    canvas.addEventListener(
      name,
      (e) => {
        if (e.pointerId === held?.pointer) release();
      },
      options,
    );
  const resize = new ResizeObserver(() => animation.schedule());
  resize.observe(canvas);
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.hidden) {
        animation.cancel();
        release();
      } else {
        clock = new PhysicalTime(performance.now(), last / unitsPerMs);
        animation.schedule();
      }
    },
    options,
  );
  window.addEventListener(
    "pagehide",
    (e) => {
      if (e.persisted) return;
      events.abort();
      resize.disconnect();
      animation.cancel();
      release();
      t.dispose();
      painter.dispose();
      graph.dispose();
    },
    options,
  );
  document.querySelector("fieldset")!.disabled = false;
  wake();
}
start().catch((error) => {
  state.textContent = "Unavailable";
  byId("help").textContent = String(error);
  console.error(error);
});
