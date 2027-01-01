import { pick } from "./block-face.js";
import { loadRapier } from "@promptctl/candymotion/rapier";
import { bindCanvasPointers } from "./canvas-input.js";
import {
  sandbox,
  scenes,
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
    el.oninput = show;
    show();
    return el;
  }
  const gravity = slider("gravity", " m/s²"),
    bounce = slider("bounce", ""),
    rate = slider("rate", "×");
  let paused = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let aim: { pointer: number; grip: Grip; from: Point; to: Point } | undefined;
  let clock: number | undefined;
  let next: number | undefined;
  function open() {
    const sim = sandbox(
      fork,
      scene.value as Scene,
      gravity.valueAsNumber,
      bounce.valueAsNumber,
    );
    sim.rate(rate.valueAsNumber);
    return sim;
  }
  let sim = open();
  let shown = sim.picture();
  function paint() {
    view.draw(shown, vectors.checked, aim);
  }
  function stop() {
    if (next !== undefined) cancelAnimationFrame(next);
    next = undefined;
    clock = undefined;
  }
  function schedule() {
    if (paused || aim || document.hidden || !sim.awake) {
      stop();
      return;
    }
    if (next === undefined) {
      clock ??= performance.now();
      next = requestAnimationFrame(frame);
    }
  }
  function frame(now: number) {
    next = undefined;
    try {
      if (now > clock!) {
        sim.elapse(now - clock!);
        clock = now;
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
    const options = scenes[scene.value as Scene];
    gravity.valueAsNumber = options.gravity;
    bounce.valueAsNumber = options.bounce;
    for (const el of [gravity, bounce]) el.dispatchEvent(new Event("input"));
    restart();
  }
  scene.onchange = preset;
  gravity.onchange = bounce.onchange = restart;
  rate.oninput = () => {
    document.querySelector<HTMLOutputElement>('output[for="rate"]')!.value =
      rate.value + "×";
    sim.rate(rate.valueAsNumber);
  };
  vectors.onchange = paint;
  function toggle() {
    paused = !paused;
    update();
  }
  function step() {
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
    const t = shown[0]!;
    strike(
      { id: t.id, offset: { x: 0, y: t.halfHeight * 0.75 } },
      { x: t.x < 7 ? 2 : -2, y: scene.value === "dominoes" ? 0 : 1 },
    );
  }
  play.onclick = toggle;
  document.querySelector<HTMLButtonElement>("#step")!.onclick = step;
  document.querySelector<HTMLButtonElement>("#reset")!.onclick = () => {
    rate.value = "1";
    rate.dispatchEvent(new Event("input"));
    vectors.checked = false;
    preset();
  };
  document.querySelector<HTMLButtonElement>("#kick")!.onclick = kick;
  canvas.onkeydown = (e) => {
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
      if (aim || event.button !== 0) return false;
      const from = view.point(event);
      const grip = pick(shown, from);
      if (!grip) return false;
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
  new ResizeObserver(paint).observe(canvas);
  document.addEventListener("visibilitychange", schedule);
  update();
  loading.hidden = true;
  document.querySelector("fieldset")!.disabled = false;
}
start().catch(error);
