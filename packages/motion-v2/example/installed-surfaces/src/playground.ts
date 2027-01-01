import { pick } from "./block-face.js";
import { loadRapier } from "@promptctl/candymotion/rapier";
import { bindCanvasPointers } from "./canvas-input.js";
import {
  sandbox,
  scenes,
  width,
  type Scene,
  type Grip,
  type Point,
} from "./sandbox.js";
import { stage } from "./paint-blocks.js";

const loading = document.querySelector<HTMLElement>("#loading")!;
function error(cause: unknown) {
  console.error(cause);
  loading.hidden = false;
  loading.textContent = "Couldn’t run the simulation. Reload to retry.";
}
async function start() {
  const fork = await loadRapier();
  const canvas = document.querySelector("canvas")!;
  const view = stage(canvas);
  const scene = document.querySelector("select")!;
  const play = document.querySelector<HTMLButtonElement>("#play")!;
  const vectors = document.querySelector<HTMLInputElement>("#vectors")!;
  function slider(name: string, units: string) {
    const el = document.querySelector<HTMLInputElement>("#" + name)!;
    const label = document.querySelector<HTMLOutputElement>(
      'output[for="' + name + '"]',
    )!;
    function show() {
      label.value = el.value + units;
    }
    el.addEventListener("input", show);
    show();
    return {
      get value() {
        return el.valueAsNumber;
      },
      set value(n: number) {
        el.valueAsNumber = n;
        show();
      },
      onChange(apply: () => void) {
        el.onchange = apply;
      },
      onInput(apply: () => void) {
        el.oninput = apply;
      },
    };
  }
  const gravity = slider("gravity", " m/s²"),
    bounce = slider("bounce", ""),
    rate = slider("rate", "×");
  let paused = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let canvasLost = false;
  let aim: { pointer: number; grip: Grip; from: Point; to: Point } | undefined;
  let clock: number | undefined;
  let next: number | undefined;
  const selected = () => scene.value as Scene;
  function open() {
    const sim = sandbox(fork, selected(), gravity.value, bounce.value);
    sim.rate(rate.value);
    return sim;
  }
  let sim = open();
  let shown = sim.picture();
  function paint() {
    if (!canvasLost) view.draw(shown, vectors.checked, aim);
  }
  function stop() {
    if (next !== undefined) cancelAnimationFrame(next);
    next = undefined;
    clock = undefined;
  }
  function schedule() {
    if (canvasLost || paused || aim || document.hidden || !sim.awake) {
      stop();
      return;
    }
    if (next === undefined) {
      clock ??= performance.now();
      next = requestAnimationFrame(frame);
    }
  }
  // [LAW:no-ambient-temporal-coupling] A control may arrive between paints.
  // Finish the preceding span with its original inputs before changing them.
  function advanceTo(now = performance.now()) {
    if (clock === undefined || now <= clock) return false;
    const advanced = sim.elapse(now - clock);
    clock = now;
    return advanced;
  }
  function frame(now: number) {
    next = undefined;
    try {
      if (advanceTo(now)) {
        shown = sim.picture();
        paint();
      }
      schedule();
    } catch (e) {
      stop();
      error(e);
    }
  }
  function update() {
    play.querySelector("span")!.textContent = paused ? "Play" : "Pause";
    play
      .querySelector("path")!
      .setAttribute("d", paused ? "M6 4v16l13-8z" : "M7 5v14M17 5v14");
    shown = sim.picture();
    paint();
    schedule();
  }
  function restart() {
    stop();
    aim = undefined;
    sim.dispose();
    sim = open();
    view.clear();
    update();
  }
  function preset() {
    const options = scenes[selected()];
    gravity.value = options.gravity;
    bounce.value = options.bounce;
    restart();
  }
  scene.onchange = preset;
  gravity.onChange(restart);
  bounce.onChange(restart);
  rate.onInput(() => {
    const advanced = advanceTo();
    sim.rate(rate.value);
    if (advanced) update();
  });
  vectors.onchange = paint;
  function toggle() {
    advanceTo();
    paused = !paused;
    update();
  }
  function step() {
    advanceTo();
    aim = undefined;
    paused = true;
    sim.step();
    update();
  }
  function strike(grip: Grip, vector: Point) {
    const size = Math.hypot(vector.x, vector.y);
    const gain = Math.min(4, 13 / size);
    sim.strike(
      grip,
      size < 0.08 ? { x: 4, y: 5 } : { x: vector.x * gain, y: vector.y * gain },
    );
    if (paused) sim.step();
    update();
  }
  function kick() {
    advanceTo();
    aim = undefined;
    // Unlike pointer picking, an automatic kick aims from the current pose.
    const t = sim.picture()[0]!;
    strike(
      { id: t.id, offset: { x: 0, y: t.halfHeight * 0.75 } },
      { x: t.x < width / 2 ? 2 : -2, y: scene.value === "dominoes" ? 0 : 1 },
    );
  }
  play.onclick = toggle;
  document.querySelector<HTMLButtonElement>("#step")!.onclick = step;
  document.querySelector<HTMLButtonElement>("#reset")!.onclick = () => {
    rate.value = 1;
    vectors.checked = false;
    preset();
  };
  document.querySelector<HTMLButtonElement>("#kick")!.onclick = kick;
  canvas.onkeydown = (e) => {
    if (canvasLost) return;
    if (e.key === " ") toggle();
    else if (e.key === "ArrowRight") step();
    else if (e.key.toLowerCase() === "k") kick();
    else return;
    e.preventDefault();
  };
  // [LAW:no-ambient-temporal-coupling] Hold the visible instant while aiming.
  // Cancellation returns to play without charging time spent dragging.
  bindCanvasPointers(canvas, {
    down(event) {
      if (canvasLost || aim || event.button !== 0) return false;
      const from = view.point(event);
      const grip = pick(shown, from);
      if (!grip) return false;
      advanceTo();
      aim = { pointer: event.pointerId, grip, from, to: from };
      stop();
      paint();
      return true;
    },
    up(event) {
      if (aim?.pointer !== event.pointerId) return;
      const { grip, from } = aim;
      aim = undefined;
      const to = view.point(event);
      strike(grip, { x: to.x - from.x, y: to.y - from.y });
    },
    cancel(event) {
      if (aim?.pointer !== event.pointerId) return;
      aim = undefined;
      update();
    },
  });
  canvas.onpointermove = (event) => {
    if (aim?.pointer !== event.pointerId) return;
    aim.to = view.point(event);
    paint();
  };
  // [LAW:no-ambient-temporal-coupling] A lost canvas ends the held gesture
  // and the current clock span. Restoration repaints even when playback is paused.
  canvas.addEventListener("contextlost", () => {
    if (canvasLost) return;
    if (advanceTo()) shown = sim.picture();
    canvasLost = true;
    aim = undefined;
    stop();
  });
  canvas.addEventListener("contextrestored", () => {
    if (!canvasLost) return;
    canvasLost = false;
    view.clear();
    // A grip can hold a picture older than the latest simulation step.
    paint();
    schedule();
  });
  new ResizeObserver(() => {
    // Resizing moves the origin of a drag. A release in the new layout
    // cannot tell us how far the pointer moved in the old one.
    aim = undefined;
    paint();
    schedule();
  }).observe(canvas);
  document.addEventListener("visibilitychange", () => {
    if (canvasLost) return;
    advanceTo();
    aim = undefined;
    update();
  });
  update();
  loading.hidden = true;
  document.querySelector("fieldset")!.disabled = false;
}
start().catch(error);
