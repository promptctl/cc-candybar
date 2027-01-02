import { loadRapier } from "@promptctl/candymotion/rapier";
import type { XY } from "./geometry.js";
import { comparison } from "./comparison.js";
import { surfaces } from "./finish.js";
import { landscape } from "./landscape.js";
import { camera, paint, pick, onWorld, type Ink } from "./paint.js";
import {
  duration,
  grainAngle,
  samples,
  type Sample,
  mountedSample,
  specimen,
  strike,
} from "./sheet.js";
import type { PieceMark } from "./study.js";

const element = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const canvas = element<HTMLCanvasElement>("scene");
const settings = element<HTMLFieldSetElement>("settings");
const tools = element<HTMLFieldSetElement>("tools");
const energy = element<HTMLInputElement>("energy");
const play = element("play"),
  slow = element("slow"),
  repeat = element("repeat"),
  tip = element("tip");
const surface = surfaces(landscape());
const toolNames = ["strike", "pin", "join", "spray", "wind"] as const;
type Tool = (typeof toolNames)[number];
type Gesture = { id: number; from: XY; to: XY; piece?: PieceMark };
const distance = (a: XY, b: XY) => Math.hypot(a.x - b.x, a.y - b.y);
const origin = { x: 0, y: 0 };

async function start() {
  const fork = await loadRapier();
  const mesh = specimen();
  let view = camera(canvas);
  let material: Sample = "glass";
  let lab = mountedSample(fork, mesh, material, view.portrait);
  let scene = lab.snapshot();
  let tool: Tool = "strike";
  let paused = false,
    speed = 1;
  let hit: Ink["hit"],
    fan: Ink["fan"],
    source: XY | undefined,
    gesture: Gesture | undefined;
  let held: [] | [PieceMark] | [PieceMark, PieceMark] = [];
  let cursor: XY | undefined,
    previous = performance.now();
  let dirty = true;
  function show() {
    scene = lab.snapshot();
    dirty = true;
  }
  function reset() {
    lab.dispose();
    view = camera(canvas);
    lab = mountedSample(fork, mesh, material, view.portrait);
    cursor = undefined;
    hit = undefined;
    fan = undefined;
    source = undefined;
    held = [];
    gesture = undefined;
    repeat.hidden = true;
    show();
    select("strike");
    pause(false);
  }
  function hint() {
    if (!grid.hidden) {
      tip.textContent = "Tap to hit all six. Select a name to play.";
      return;
    }
    const broken = scene.bodies.length > 1;
    const text = {
      strike: broken
        ? "Flick a piece, or pin it in place."
        : hit
          ? hit.cut.cracks.length
            ? hit.cut.yielding.length
              ? "Torn, but still connected. Try a harder hit."
              : "The crack stopped. Try a harder hit."
            : hit.cut.yielding.length
              ? "The sheet yielded. Turn up the impact to tear it."
              : "The sheet held. Turn up the impact."
          : "Tap the sheet to strike. Pull back for a harder hit.",
      pin: scene.catch
        ? "Tap the pin to release it or catch another piece."
        : "Tap a piece to pin it at that point.",
      join:
        held.length === 1
          ? "Pick another piece to hinge them together."
          : held.length === 2
            ? "Tap a piece to release the hinge."
            : broken
              ? "Tap two pieces to hinge them together."
              : "Strike the sheet first to free some pieces.",
      spray: source
        ? "Tap to move the spark stream. Tap its base to stop."
        : "Tap anywhere to start a stream of sparks.",
      wind: fan
        ? "Drag to redirect the wind. Tap the fan to stop."
        : "Drag to blow the sparks in any direction.",
    };
    tip.textContent = text[tool];
  }
  function select(next: Tool) {
    if (next === "join" && scene.catch && held.length === 1) {
      lab.release();
      show();
    }
    tool = next;
    gesture = undefined;
    if (!scene.catch) held = [];
    for (const b of Array.from(tools.querySelectorAll("button")))
      b.setAttribute("aria-pressed", String(b.dataset.tool === tool));
    canvas.style.cursor =
      next === "strike" && scene.bodies.length > 1 ? "grab" : "crosshair";
    hint();
    dirty = true;
  }
  function pause(value: boolean) {
    paused = value;
    previous = performance.now();
    play.classList.toggle("paused", value);
    play.setAttribute("aria-label", (play.title = value ? "Play" : "Pause"));
    dirty = true;
  }
  function replaceSample() {
    // Replay resets the specimen, preserving the visitor's wind and nozzle.
    const nozzle = source,
      air = fan;
    reset();
    if (air) aimFan(air);
    if (nozzle) stream(nozzle);
    show();
  }
  function strikeAt(at: XY, work: number) {
    if (hit) replaceSample();
    else {
      if (scene.catch) {
        lab.release();
        held = [];
        show();
      }
      cursor = undefined;
      pause(false);
    }
    const cut = strike(mesh, at, work, material, preparation());
    const target = onWorld(scene.bodies[0]!, at);
    hit = { cut, seconds: 0, at: target, mark: at };
    repeat.hidden = false;
    previous = performance.now();
    tip.textContent = "";
    dirty = true;
  }
  function launch() {
    if (!hit) return;
    const split = hit.cut.separation;
    if (split) {
      if (scene.catch) {
        lab.release();
        held = [];
      }
      lab.detach(split);
      show();
    }
    select(tool);
  }
  function stream(at: XY | undefined) {
    source = at;
    lab.source(at ?? origin, at ? 46 : 0, {
      aim: "world",
      speed: { unit: "m/s", value: 4.1 },
      directions: [
        [0, 1],
        [0.12, 1],
        [-0.18, 1],
        [0.25, 1],
        [-0.09, 1],
        [0.18, 1],
        [-0.28, 1],
      ],
    });
  }
  function wind(from: XY, to: XY) {
    const stop =
      fan &&
      distance(fan.at, from) * view.scale < 22 &&
      distance(from, to) * view.scale < 7;
    const end =
      distance(from, to) * view.scale < 7
        ? { x: from.x + 0.85, y: from.y + 0.3 }
        : to;
    aimFan(stop ? undefined : { at: from, to: end });
    if (fan && !source)
      stream({
        x: from.x + 0.1 * (end.x - from.x),
        y: from.y + 0.1 * (end.y - from.y),
      });
  }
  function aimFan(next: Ink["fan"]) {
    fan = next;
    const s = scene.settings;
    const [previousFan, other] = s.fans;
    const airflow = fan
      ? {
          at: fan.at,
          direction: [fan.to.x - fan.at.x, fan.to.y - fan.at.y] as const,
          enabled: true,
        }
      : { ...previousFan, enabled: false };
    lab.configure({ ...s, fans: [airflow, other] });
  }
  function use({ from, to, piece }: Gesture) {
    if (tool === "spray") {
      stream(
        source && distance(from, source) * view.scale < 20 ? undefined : from,
      );
    } else if (tool === "wind") {
      wind(from, to);
    } else if (!piece) {
      tip.textContent = "Aim at the sheet.";
      return;
    } else if (tool === "strike") {
      const distancePulled = distance(from, to);
      if (scene.bodies.length === 1) {
        if (distancePulled * view.scale > 8) {
          energy.value = String(energy.valueAsNumber + distancePulled * 5);
          power();
        }
        strikeAt(piece.at, energy.valueAsNumber);
        return;
      }
      const body = scene.bodies.find((p) => p.id === piece.id)!;
      const mass = body.pose.mass!.mass;
      const factor = mass * Math.min(2, 1 / Math.max(0.1, distancePulled));
      lab.push(
        piece,
        distancePulled * view.scale > 6
          ? { x: (to.x - from.x) * factor, y: (to.y - from.y) * factor }
          : { x: mass * 0.45, y: mass * 0.65 },
      );
    } else if (tool === "pin") {
      if (
        held.length === 1 &&
        scene.catch &&
        held[0]!.id === piece.id &&
        distance(held[0]!.at, piece.at) * view.scale < 24
      ) {
        lab.release();
        held = [];
      } else {
        lab.catchPiece(piece.id, piece.at, "pin");
        held = [piece];
      }
    } else if (scene.bodies.length > 1) {
      if (scene.catch) {
        lab.release();
        held = [];
      } else if (held.length === 1 && held[0]!.id !== piece.id) {
        lab.joinPieces(held[0]!, piece, "pin");
        held = [held[0]!, piece];
      } else held = [piece];
    }
    show();
    hint();
  }
  function power() {
    const n = energy.valueAsNumber;
    element("power").textContent = n + " J";
    const min = Number(energy.min),
      span = Number(energy.max) - min;
    energy.style.setProperty("--level", ((n - min) / span) * 100 + "%");
  }
  function recover(error: unknown) {
    console.error(error);
    grid.hidden = true;
    updateControls();
    reset();
    tip.textContent = "That hit couldn’t finish. Try a new point.";
  }
  function run(action: () => void) {
    try {
      action();
    } catch (error) {
      recover(error);
    }
  }
  function begin(id: number, from: XY) {
    gesture = {
      id,
      from,
      to: from,
      piece:
        tool === "wind" || tool === "spray" ? undefined : pick(scene, from),
    };
    cursor = undefined;
    dirty = true;
  }
  function finish(id: number, to: XY) {
    if (!gesture || id !== gesture.id) return;
    const pull = { ...gesture, to };
    gesture = undefined;
    run(() => use(pull));
    dirty = true;
  }
  canvas.onpointerdown = (e) => {
    if (gesture || e.button !== 0 || (!e.isPrimary && e.isTrusted)) return;
    if (e.isTrusted) canvas.setPointerCapture(e.pointerId);
    begin(e.pointerId, view.client(e));
  };
  canvas.onpointermove = (e) => {
    const point = view.client(e);
    if (gesture?.id === e.pointerId) gesture.to = point;
    else if (e.pointerType !== "touch") cursor = point;
    dirty = true;
  };
  canvas.onpointerleave = () => {
    cursor = undefined;
    dirty = true;
  };
  canvas.onpointerup = (e) => finish(e.pointerId, view.client(e));
  canvas.onlostpointercapture = canvas.onpointercancel = (e) => {
    if (gesture?.id === e.pointerId) gesture = undefined;
    dirty = true;
  };
  canvas.onkeydown = (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const at = cursor ?? origin;
    const step = e.shiftKey ? 0.03 : 0.13;
    const direction: Record<string, XY> = {
      ArrowRight: { x: step, y: 0 },
      ArrowLeft: { x: -step, y: 0 },
      ArrowDown: { x: 0, y: -step },
      ArrowUp: { x: 0, y: step },
    };
    const move = direction[e.key];
    if (move) {
      const clamp = (v: number, b: number) => Math.min(b, Math.max(-b, v));
      cursor = {
        x: clamp(at.x + move.x, view.size.x),
        y: clamp(at.y + move.y, view.size.y),
      };
      if (gesture?.id === -1) gesture.to = cursor;
    } else if (e.key === " " || e.key === "Enter") {
      if (!e.repeat && !gesture) begin(-1, at);
      cursor = at;
    } else if (e.key === "Escape") {
      gesture = undefined;
      held = [];
      lab.release();
      show();
      hint();
    } else return;
    e.preventDefault();
    dirty = true;
  };
  canvas.onkeyup = (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) {
      if (gesture?.id === -1) gesture = undefined;
      return;
    }
    if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      finish(-1, cursor ?? origin);
    }
  };
  canvas.onblur = () => {
    if (gesture?.id === -1) gesture = undefined;
    cursor = undefined;
    dirty = true;
  };
  for (const b of Array.from(tools.querySelectorAll("button"))) {
    const next = toolNames.find((n) => n === b.dataset.tool)!;
    b.onclick = () => select(next);
  }
  const grid = element("grid");
  const compare = element("compare");
  const dropdown = element<HTMLSelectElement>("sample");
  const angle = element<HTMLSelectElement>("angle");
  const art = element("art");
  const choices = element("materials");
  let printed = true;
  const scale = element<HTMLSelectElement>("spacing");
  const preparation = () => ({
    grain: (Number(angle.value) * Math.PI) / 180,
    scale: Number(scale.value),
  });
  const finishFor = (sample: Sample) =>
    surface(
      sample,
      printed,
      grainAngle(samples[sample].pattern, preparation().grain),
    );
  const gallery = comparison(
    grid,
    fork,
    mesh,
    finishFor,
    (at) => run(() => compareAt(at)),
    (sample) => run(() => choose(sample)),
  );
  function compareAt(at: XY | undefined) {
    gallery.start(at, energy.valueAsNumber, preparation());
    repeat.hidden = !at;
    pause(false);
    hint();
  }
  function updateControls() {
    const single = grid.hidden;
    element("stage").hidden = tools.hidden = !single;
    element("direction").hidden =
      single && samples[material].pattern.kind !== "fibers";
    document.body.classList.toggle("comparing", !single);
    compare.setAttribute("aria-pressed", String(!single));
    compare.querySelector("span")!.textContent = single
      ? "Compare all"
      : "Single sheet";
    art.setAttribute("aria-pressed", String(printed));
    for (const item of Array.from(choices.querySelectorAll("button")))
      item.setAttribute(
        "aria-pressed",
        String(item.dataset.material === material),
      );
    dropdown.value = material;
    dirty = true;
  }
  function replay() {
    if (!grid.hidden) compareAt(gallery.mark);
    else if (hit) strikeAt(hit.mark, energy.valueAsNumber);
  }
  function choose(sample: Sample) {
    const at = grid.hidden ? hit?.mark : gallery.mark;
    grid.hidden = true;
    material = sample;
    updateControls();
    replaceSample();
    if (at) strikeAt(at, energy.valueAsNumber);
  }
  for (const next of Object.keys(samples) as Sample[]) {
    const b = document.createElement("button");
    b.dataset.material = next;
    b.append(document.createElement("i"), samples[next].title);
    choices.append(b);
    dropdown.add(new Option(samples[next].title, next));
    b.onclick = () => run(() => choose(next));
  }
  dropdown.onchange = () => run(() => choose(dropdown.value as Sample));
  compare.onclick = () =>
    run(() => {
      if (!grid.hidden) choose(material);
      else {
        grid.hidden = false;
        printed = false;
        gesture = undefined;
        updateControls();
        compareAt(hit?.mark ?? { x: 2, y: 1 });
      }
    });
  scale.onchange = angle.onchange = () =>
    run(() => {
      dirty = true;
      replay();
    });
  art.onclick = () => {
    printed = !printed;
    updateControls();
  };
  element("reset").onclick = () =>
    run(() => (grid.hidden ? reset() : compareAt(undefined)));
  energy.onchange = () => {
    if (!grid.hidden) run(replay);
  };
  updateControls();
  repeat.onclick = () => run(replay);
  play.onclick = () => pause(!paused);
  slow.onclick = () => {
    speed = speed === 1 ? 0.25 : 1;
    slow.setAttribute("aria-pressed", String(speed !== 1));
  };
  energy.oninput = power;
  const resize = new ResizeObserver(() => {
    if (!grid.hidden) {
      dirty = true;
      return;
    }
    const next = camera(canvas);
    if (
      !hit &&
      !source &&
      !fan &&
      !scene.catch &&
      view.portrait !== next.portrait
    )
      reset();
    else view = camera(canvas, view.portrait);
    dirty = true;
  });
  resize.observe(canvas);
  resize.observe(grid);
  settings.disabled = tools.disabled = false;
  select(tool);
  power();
  function frame(now: number) {
    const elapsed = Math.min(45, Math.max(0, now - previous)) * speed;
    previous = now;
    // Stretch the 160 ms crack front to make it visible at normal speed.
    const crackTime = paused ? 0 : elapsed / 4000;
    if (!grid.hidden) {
      const redraw = dirty;
      dirty = false;
      run(() => gallery.tick(crackTime, redraw));
      requestAnimationFrame(frame);
      return;
    }
    if (!paused && !gesture && elapsed > 0)
      run(() => {
        if (hit && hit.seconds < duration) {
          hit = { ...hit, seconds: hit.seconds + crackTime };
          if (hit.seconds >= duration) launch();
          dirty = true;
        } else if (scene.bodies.length > 1 || scene.grains.length || source) {
          const report = lab.elapse(elapsed);
          if (!report.accepted) throw report;
          if (report.completed) show();
        }
      });
    if (dirty) {
      const drag =
        gesture && distance(gesture.from, gesture.to) * view.scale > 5
          ? gesture
          : undefined;
      paint(canvas, view, finishFor(material), scene, {
        hit,
        held,
        source,
        fan,
        drag,
        reticle: drag ? undefined : (gesture?.from ?? cursor),
      });
      dirty = false;
    }
    requestAnimationFrame(frame);
  }
  frame(performance.now());
}
start().catch((error) => {
  console.error(error);
  tip.textContent = "The simulation couldn’t load. Reload to try again.";
});
