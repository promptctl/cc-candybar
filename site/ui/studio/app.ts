import { $, btn, el, icon, input, paint, stage, tell } from "./ui";
import { controls, initial, mapped, player, recordPoint, snap, withRamp, type Take } from "./settings";
import type { Instrument, Phase } from "./instrument";
import { seedIndex } from "../../../src/utils/seed";
import { inspector, rollGroup } from "./controls";
import { browserFor } from "./source";
import { libraryFor } from "./presets";
import { meters, timeline } from "./transport";
import { consumeCurve, destination } from "./links";
import { motionShelf, startingPoints } from "./shelf";
import { toolbox } from "./toolbox";
import { curveName } from "./curve-library";

export async function mount(scene: Instrument, all: Instrument[]) {
  document.documentElement.style.setProperty("--accent", scene.accent);
  document.title = scene.title + " · CandyMotion";
  for (const demo of [{ ...destination("shatter"), accent: "#ff985f" }, ...all]) {
    const a = el("a", "", demo.title);
    a.style.setProperty("--color", demo.accent);
    a.href = demo.file;
    if (scene === demo) a.ariaCurrent = "page";
    $("nav").append(a);
  }
  for (const [id, label] of [
    ["toolshelf", "Controls"],
    ["relay", "Compare"],
  ] as const) {
    const a = el("a", "jump", label);
    a.href = "#" + id;
    $("nav").append(a);
  }
  for (const b of document.querySelectorAll<HTMLElement>("[data-icon]"))
    b.prepend(icon(b.dataset.icon!));
  for (const close of document.querySelectorAll<HTMLButtonElement>(".close"))
    close.onclick = () => close.closest("dialog")!.close();
  $("#category").textContent = scene.category;
  $("h1").append(scene.title, el("span", "", "."));
  $("#intro").textContent = scene.intro;
  $("#tip").textContent = scene.tip;
  $("#go span").append(icon("play"), scene.action);
  btn("back").onclick = () => window.scrollTo(0, 0);
  await document.fonts.load('700 32px "Space Grotesk"');
  $("main").hidden = false;
  $("#loading").hidden = true;
  const canvas = $<HTMLCanvasElement>("#scene");
  canvas.setAttribute("aria-label", scene.title + ". " + scene.tip);
  const ctx = stage(canvas);
  const live = scene.create(),
    items = controls(scene),
    seed = input("seed");
  let take = initial(scene);
  const read = () => take;
  const store = { read, commit };
  const indicator = meters(scene);
  const inspect = inspector(scene, store);
  const openCode = browserFor(scene, read);
  btn("code").disabled = false;
  const presets = libraryFor(scene, read, load);
  let sample = player(scene, take);
  const clock = timeline(scene, store, (t) => {
    const frame = sample(t);
    indicator(paint(ctx, live, frame));
    inspect.tick(frame);
    tools.tick(frame);
    relay.tick(frame.time / frame.duration);
  });
  // [LAW:one-source-of-truth] A history entry is a complete edit, including the actions on the timeline.
  const undo: Take[] = [],
    redo: Take[] = [];
  let gesture: string | undefined;
  function stopGesture() {
    gesture = undefined;
  }
  document.addEventListener("pointerup", stopGesture);
  document.addEventListener("pointercancel", stopGesture);
  document.addEventListener("keyup", stopGesture);
  function commit(next: Take, group?: string) {
    if (next === take) return;
    if (!group || group !== gesture) undo.push(take);
    if (undo.length > 80) undo.shift();
    gesture = group;
    redo.length = 0;
    replace(next);
  }
  function replace(next: Take, remember = true) {
    take = next;
    sample = player(scene, take);
    if (remember) presets.remember(take);
    seed.value = String(take.seed);
    btn("undo").disabled = !undo.length;
    btn("redo").disabled = !redo.length;
    inspect.sync();
    clock.mark();
    markRecipe(take);
    tools.sync();
    clock.draw();
  }
  function walk(history: Take[], opposite: Take[]) {
    const next = history.pop();
    if (next) {
      stopGesture();
      opposite.push(take);
      replace(next);
    }
  }
  btn("undo").onclick = () => walk(undo, redo);
  btn("redo").onclick = () => walk(redo, undo);
  function load(t: Take, focus = Object.keys(t.ramps)[0]) {
    commit(t);
    if (focus) inspect.focus(focus);
    clock.seek(0);
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) clock.restart();
  }
  const markRecipe = startingPoints(scene, load);
  const relay = motionShelf(all, scene, (curve) => load(mapped(scene, curve, take), scene.motion.key), clock);
  const showMotion = relay.select;
  const tools = toolbox(scene, store, openCode, clock, showMotion);
  btn("roll").onclick = () => rollGroup(store, items);
  btn("reset").onclick = () => {
    load(initial(scene));
    tell("Back to the original settings");
  };
  btn("shuffle").onclick = () =>
    commit({ ...take, seed: seedIndex(take.seed + 1, 10000), roll: 0 });
  seed.onkeydown = (e) => {
    if (e.key === "Enter") seed.blur();
  };
  seed.onchange = () => {
    if (seed.validity.valid) commit({ ...take, seed: seed.valueAsNumber, roll: 0 });
    else {
      seed.value = String(take.seed);
      tell("Use a whole seed from 0 to 4294967295.");
    }
  };

  let pointer: number | undefined,
    firstPoint = true;
  function point(e: PointerEvent, phase: Phase) {
    const r = canvas.getBoundingClientRect(),
      x = ((e.clientX - r.left) * 1000) / r.width,
      y = ((e.clientY - r.top) * 640) / r.height;
    const edit = live.pointer?.(phase, x, y, sample(clock.time));
    if (!edit) return;
    let next = take;
    for (const [k, n] of Object.entries(edit)) {
      const c = items.find((c) => c.key === k)!;
      const v = snap(c, n);
      if (c.kind === "range" && c.recordDrag && clock.playing)
        next = recordPoint(next, k, clock.time, v, firstPoint);
      else if (next.values[k] !== v || next.ramps[k]) next = withRamp(next, k, v);
    }
    firstPoint = false;
    commit(next, "drag");
  }
  canvas.onpointerdown = (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    if (!live.pointer) {
      clock.fire();
      return;
    }
    canvas.setPointerCapture(e.pointerId);
    pointer = e.pointerId;
    firstPoint = true;
    point(e, "down");
  };
  canvas.onpointermove = (e) => {
    if (e.pointerId === pointer) point(e, "move");
  };
  canvas.onpointerup = (e) => {
    if (e.pointerId === pointer) {
      point(e, "up");
      pointer = undefined;
    }
  };
  canvas.onlostpointercapture = (e) => {
    if (e.pointerId === pointer) {
      point(e, "cancel");
      pointer = undefined;
      stopGesture();
    }
  };
  let first = presets.draft ?? take;
  try {
    const curve = consumeCurve();
    if (curve) {
      undo.push(first);
      first = mapped(scene, curve, first);
      showMotion(curve);
      inspect.focus(scene.motion.key);
      tell(curveName(curve) + " applied · Undo to restore your last edit");
    }
  } catch {
    tell("Could not read that curve. Loaded your latest settings.");
  }
  replace(first, undo.length > 0);
  clock.start();
  if (location.hash === "#toolshelf" || location.hash === "#relay")
    $(location.hash).scrollIntoView();
}
