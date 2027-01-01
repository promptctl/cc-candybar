import { scene } from "./scene";
import { presets } from "./presets";
import { grid, surface } from "./art";
import { budget, count } from "./fit";
import { normalGravity } from "./matter";
import { arrived, defaultScramble, referenceSeed } from "./sequence";
import { easingControls } from "./controls";
import { endpointError, pieceCount, quantity } from "./ranges";
import { resetButton } from "../studio/reset";
import { rampAt } from "../studio/easing";
import { fill } from "../studio/slider";
import { consumeCurve, shatterTrack } from "../studio/links";
import { forwardRate, type Quantity } from "./ramps";
import { playback, status } from "./playback";
import { frames, type Frame } from "./frame";
import { orders, parseOrder } from "./order";
import { activeEffects, entryChoices, exitChoices, parseEntryChoice, parseShatterEffect } from "./effects";
import { entryControl, exitControl } from "./effect-control";
import { parameters } from "./parameters";
import { seedIndex } from "../../../src/utils/seed";
import { frameGraph } from "../../../packages/motion/example/frame-graph";

const button = (name: string) => document.querySelector<HTMLButtonElement>("#" + name)!;
const field = (name: string) => document.querySelector<HTMLInputElement>("#" + name)!;
const message = (name: string, value: string) => {
  const target = document.getElementById(name)!;
  if (target.textContent !== value) target.textContent = value;
};

function slider(input: HTMLInputElement, value: number) {
  input.valueAsNumber = value;
  fill(input);
}

// [LAW:locality-or-seam] The tabs only change visibility. Hidden settings
// still participate in playback, saving and resetting the whole preset.
function tabs() {
  const buttons = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const randomize = button("randomizePanel");
  function select(active: HTMLButtonElement) {
    randomize.setAttribute("aria-controls", active.getAttribute("aria-controls")!);
    message("randomizeLabel", "Randomize " + active.textContent);
    for (const tab of buttons) {
      const selected = tab === active;
      tab.ariaSelected = String(selected);
      tab.tabIndex = selected ? 0 : -1;
      document.getElementById(tab.getAttribute("aria-controls")!)!.hidden = !selected;
    }
    active.focus();
  }
  for (const link of document.querySelectorAll<HTMLButtonElement>("button[data-tab]"))
    link.onclick = () => select(button(link.dataset.tab!));
  for (const [i, tab] of buttons.entries()) {
    tab.onclick = () => select(tab);
    tab.onkeydown = (event) => {
      const n = buttons.length;
      const next = new Map([["ArrowLeft", (i + n - 1) % n], ["ArrowRight", (i + 1) % n], ["Home", 0], ["End", n - 1]]);
      const index = next.get(event.key);
      if (index === undefined) return;
      event.preventDefault();
      select(buttons[index]!);
    };
  }
}

async function start() {
  tabs();
  const canvas = document.querySelector<HTMLCanvasElement>("#stage canvas")!;
  const tokens = field("tokens"), gravity = field("gravity"), speed = field("speed");
  const speeds = [...document.querySelectorAll<HTMLButtonElement>("[data-speed]")];
  const segments = [...document.querySelectorAll<HTMLInputElement>('input[name="segmentCount"]')];
  const time = field("time"), scramble = field("scramble"), exitScramble = field("exitScramble");
  const play = button("play"), meter = button("meter");
  const params = new URLSearchParams(location.search);
  const layout = params.get("segments");
  if (layout !== null) {
    const choice = segments.find((option) => option.value === layout);
    if (!choice) throw Error("Choose a segment count from " + segments.map((option) => option.value).join(", ") + ".");
    choice.checked = true;
  }
  const seedText = params.get("seed") ?? String(referenceSeed);
  const atText = params.get("at");
  if (!/^\d+$/.test(seedText) || Number(seedText) > 0xffff_ffff)
    throw Error("Seed must be an unsigned 32-bit integer.");
  if (atText !== null && (!atText.trim() || !(Number(atText) >= 0 && Number(atText) <= 12)))
    throw Error("Choose a time from 0 to 12 seconds.");
  const seedInput = field("seed");
  let seed = Number(seedText), drawSeed = seed;
  seedInput.valueAsNumber = seed;
  tokens.max = String(budget);
  tokens.value = tokens.defaultValue;
  const cell = await grid();
  const compact = canvas.clientWidth < 650;
  function fit() {
    const total = Number(segments.find((option) => option.checked)!.value);
    const webkit = surface(false, compact, cell, tokens.valueAsNumber, seed, total);
    const juiced = surface(true, compact, cell, tokens.valueAsNumber, seed, total);
    return { webkit, juiced, extent: Math.max(webkit.extent, juiced.extent) };
  }
  let art = fit(), toJuiced = true, autoPass = 0;
  const display = scene(canvas);
  const graph = frameGraph(document.querySelector<HTMLElement>(".frame-graph")!);
  const after = field("assembleAfter"), delay = field("assembleDelay");
  function choice<T extends string>(id: string, options: Record<T, { label: string }>,
    parse: (value: unknown) => T, initial: T) {
    const select = document.querySelector<HTMLSelectElement>("#" + id)!;
    for (const value of Object.keys(options) as T[]) select.add(new Option(options[value].label, value));
    select.value = parse(params.get(id) ?? initial);
    return { select, initial, parse, get value() { return parse(select.value); } };
  }
  const shatterEffect = choice("shatterEffect", exitChoices, parseShatterEffect, "shatter");
  const assembleEffect = choice("assembleEffect", entryChoices, parseEntryChoice, "assemble");
  function reroll() {
    edited();
    rebuild();
  }
  const exitControlPanel = exitControl(shatterEffect, params, () => seed, reroll);
  const entryControlPanel = entryControl(assembleEffect, params, () => seed, reroll);
  const shatterOrder = choice("shatterOrder", orders, parseOrder, "auto");
  const assembleOrder = choice("assembleOrder", orders, parseOrder, "auto");
  const choices = [shatterEffect, assembleEffect, shatterOrder, assembleOrder];
  const oneAtATime = field("oneAtATime"), exitOneAtATime = field("exitOneAtATime");
  const toggles = [oneAtATime, exitOneAtATime, scramble, exitScramble];
  for (const input of toggles) {
    const flag = params.get(input.id);
    if (flag === null) continue;
    if (flag !== "0" && flag !== "1") throw Error("Choose 0 or 1 for " + input.id + ".");
    input.checked = flag === "1";
  }
  function showOrder(select: HTMLSelectElement, order: Exclude<keyof typeof orders, "auto">) {
    const { label, hint } = orders[order];
    message(select.id + "Hint", select.value === "auto" ? `Auto picked ${label} for this pass.` : hint);
  }
  const inkDefaults = { scrambleSpeed: defaultScramble.rate, duration: defaultScramble.seconds, hold: defaultScramble.hold };
  for (const [name, value] of Object.entries(inkDefaults)) {
    field(name).defaultValue = String(value);
    field("exit" + name[0]!.toUpperCase() + name.slice(1)).defaultValue = String(value);
  }
  const ranges = [...document.querySelectorAll<HTMLInputElement>(".settings input[type=range]")];
  const effectInputs = ranges.filter((input) => !input.closest("#scenePanel"));
  function settings() {
    const values = Object.fromEntries(ranges.map((input) => [input.id, input.valueAsNumber])) as
      Record<Quantity | "assembleAfter" | "assembleDelay", number>;
    return parameters({
      ...values, oneAtATime: oneAtATime.checked, exitOneAtATime: exitOneAtATime.checked,
      scramble: scramble.checked, exitScramble: exitScramble.checked,
      shatterEffect: shatterEffect.value, assembleEffect: assembleEffect.value,
      shatterOrder: shatterOrder.value, assembleOrder: assembleOrder.value,
    }, { ...exitControlPanel.settings, ...entryControlPanel.settings });
  }
  function effectText(input: HTMLInputElement, value: number) {
    return pieceCount(input.id) && !value ? "Auto" :
      value.toFixed(Number(input.step) >= 1 ? 0 : 2) + (input.dataset.unit ?? "×");
  }
  function showEffect(input: HTMLInputElement) {
    slider(input, input.valueAsNumber);
    const text = effectText(input, input.valueAsNumber);
    input.ariaValueText = text;
    message(input.id + "Value", text);
  }
  const easing = easingControls((id) => {
    edited();
    if (id === "gravity") pull();
    else if (id === "speed") rate();
    else if (id === "tokens") reading();
    else showEffect(field(id));
    if (id === "speed" || id === "tokens") {
      message("code", player.code());
      render();
    } else rebuild();
  });
  for (const input of [...effectInputs, speed]) {
    const value = params.get(input.id);
    if (value !== null) {
      const n = value.trim() ? Number(value) : NaN;
      if (quantity(input.id)) {
        const error = endpointError(input.id, n);
        if (error) throw Error(input.id + " — " + error);
        easing.setStart(input.id, n);
      } else {
        if (!(n >= Number(input.min) && n <= Number(input.max)))
          throw Error("Choose a " + input.id + " value from " + input.min + " to " + input.max + ".");
        input.value = value;
      }
    }
    if (input !== speed) showEffect(input);
  }
  function create() {
    const source = toJuiced ? art.webkit : art.juiced;
    const { exit, entry, effects, scene } = settings();
    const next = toJuiced ? art.juiced : art.webkit;
    const active = activeEffects(effects);
    function showFragments(id: string, enabled: boolean, art: typeof source, hint: string) {
      document.getElementById(id)!.hidden = !enabled;
      if (!enabled) return;
      const counts = art.sites.map((site) => site.pieces.length);
      message(hint, `Auto uses ${Math.min(...counts)}–${Math.max(...counts)} pieces per segment on this bar.`);
    }
    showFragments("fragmentSettings", active.shatter, source, "autoPieces");
    showFragments("gatherSettings", active.gather, next, "autoGatherPieces");
    document.getElementById("exitOverlaySetting")!.hidden = !active.leaving.canOverlay;
    document.getElementById("exitLetterSettings")!.hidden = !active.exitScramble;
    document.getElementById("exitHoldSetting")!.hidden = !active.leaving.standalone;
    message("exitScrambleHint", active.leaving.standalone
      ? "Letters speed up until fully scrambled, then hold as the segment dissolves."
      : "Letters start changing when each exit begins. The exit keeps its own timing.");
    document.getElementById("overlaySetting")!.hidden = !active.arriving.canOverlay;
    document.getElementById("letterSettings")!.hidden = !active.scramble;
    message("scrambleHint", active.arriving.overlay
      ? "Letters change throughout each entrance. The hold starts when the segment lands, then letters resolve."
      : "Each segment starts at full speed, holds, then resolves. Segment speed scales the whole entrance.");
    const result = playback({
      source, next, seed, pass: autoPass,
      exit, entry, effects, ramps: easing.ramps, gravity: scene.gravityG * normalGravity,
    });
    message("code", result.code());
    exitControlPanel.show(result.exits);
    entryControlPanel.show(result.entries);
    const { count, first, wait } = result.assembly;
    const fragments = result.exits.every((effect) => effect === "shatter");
    const cue = `${count} of ${source.sites.length} ${fragments ? "shattered" : "exited"}`;
    const clearance = wait ? ` · ${wait.toFixed(2)} s waiting for space` : "";
    message("assemblyTiming", `${cue} · Starts at ${first.toFixed(2)} s${clearance}`);
    showOrder(shatterOrder.select, result.shatterOrder);
    showOrder(assembleOrder.select, result.assembleOrder);
    return Object.assign(result, { frame: frames(result.seek), fragments,
      gathered: result.entries.every((effect) => effect === "assemble") });
  }
  let player = create();
  let finished = false;
  let at = 0, last = 0, request = 0, playing = false, lost = false, held = 0;
  let pinned: number | undefined;
  function addReset(input: HTMLInputElement | HTMLSelectElement, restore: () => void) {
    const label = input.labels![0]!;
    label.after(resetButton(input.id, label.firstChild!.textContent!.trim(), restore));
  }
  for (const input of [after, delay]) {
    addReset(input, () => {
      input.value = input.defaultValue;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  for (const { select, initial } of choices) {
    select.onchange = rebuild;
    addReset(select, () => {
      if (select === shatterEffect.select) exitControlPanel.restore();
      else if (select === assembleEffect.select) entryControlPanel.restore();
      else if (select.value === initial) return;
      select.value = initial;
      edited();
      rebuild();
    });
  }
  for (const input of toggles) {
    input.onchange = rebuild;
    addReset(input, () => {
      if (input.checked === input.defaultChecked) return;
      input.checked = input.defaultChecked;
      edited();
      rebuild();
    });
  }
  addReset(seedInput, () => {
    if (seed === referenceSeed) return;
    edited();
    applySeed(referenceSeed);
  });
  function setAvailable(enabled: boolean) {
    for (const control of document.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement>(
      "button:not(#meter), input, select")) control.disabled = !enabled;
    if (!enabled) meter.disabled = true;
  }
  // Update the output alone. The slider, keyboard controls and saved
  // configuration all continue to use the editable start of the curve.
  function showRamps(view: Frame<typeof art.webkit>) {
    const ramps = easing.ramps;
    let values: Partial<Record<Quantity, number | undefined>> | undefined;
    for (const input of effectInputs) {
      const key = input.id;
      if (!quantity(key) || !ramps[key]) continue;
      values ??= player.readouts(view);
      message(key + "Value", effectText(input, values[key] ?? input.valueAsNumber));
    }
    if (ramps.speed) showRate();
    if (ramps.gravity) showGravity();
    if (ramps.tokens) reading();
  }
  function render() {
    if (lost) return;
    const world = player.frame(at);
    at = world.time;
    finished = world.idle;
    const view = display.paint(world, tokenValue());
    showRamps(world);
    if (view.button) {
      for (const [name, px] of Object.entries(view.button)) meter.style.setProperty(name, px + "px");
    }
    meter.disabled = !view.button;
    meter.hidden = !view.button;
    message("state", status(world));
    const incoming = world.current!.supports;
    if (player.fragments && player.gathered) {
      message("population", count(view.count) + " pieces");
    } else {
      const total = incoming.filter((s) => arrived(world.current!, s, world.time)).length;
      message("population", `${total} / ${incoming.length} arrived`);
    }
    if (finished) {
      time.max = String(at);
    } else {
      held = 0;
      if (at >= Number(time.max)) time.max = String(at + .5);
    }
    slider(time, at);
    message("elapsed", at.toFixed(2) + " s");
  }

  function transport(running: boolean) {
    playing = running;
    held = 0;
    const label = playing ? "Pause" : "Play";
    play.title = label;
    play.setAttribute("aria-label", label);
    document.getElementById("symbol")!.setAttribute("d", playing ? "M4 3h4v14H4ZM12 3h4v14h-4Z" : "M5 2L18 10 5 18Z");
    cancelAnimationFrame(request);
    graph.pause();
    if (playing && !lost && !document.hidden) {
      last = performance.now();
      request = requestAnimationFrame(frame);
    }
  }
  function frame(now: number) {
    const elapsed = Math.max(0, now - last);
    last = now;
    if (finished) {
      // Keep the finished reading clickable for the same wall time at every playback speed.
      held += elapsed;
      if (held >= 800) return nextPass();
    } else {
      // Keep speed changes smooth even when the browser delivers a long
      // frame. Past the first second the rate is constant.
      let seconds = elapsed / 1000;
      const ramp = easing.ramps.speed;
      while (ramp && at < 1 && seconds > 0) {
        const slice = Math.min(seconds, 1 / 120);
        at += slice * forwardRate(speed.valueAsNumber, ramp, at);
        seconds -= slice;
      }
      at += seconds * (ramp?.to ?? speed.valueAsNumber);
      render();
      graph.frame();
      if (finished) graph.pause();
    }
    request = requestAnimationFrame(frame);
  }
  function restart() {
    at = 0;
    render();
    transport(true);
  }
  function nextPass() {
    toJuiced = !toJuiced;
    autoPass++;
    at = 0;
    rebuild();
    transport(true);
  }
  function updateTimeline() {
    // The transport grows if a physical tail runs longer. Completion
    // still comes from the last live effect, never from this estimate.
    time.max = String(Math.max(3, player.estimatedExit, player.estimatedAssembly));
  }
  function rebuild() {
    player = create();
    updateTimeline();
    render();
  }
  for (const input of effectInputs) input.oninput = () => {
    showEffect(input);
    // [LAW:locality-or-seam] A text edit can affect later pickup times
    // only when the next segment has to wait for Scramble to finish.
    if (!Object.hasOwn(inkDefaults, input.id) || (oneAtATime.checked && player.entries.includes("scramble"))) {
      rebuild();
      return;
    }
    player.tuneInk(settings().effects.scramble);
    message("code", player.code());
    updateTimeline();
    render();
  };
  button("reset").onclick = () => {
    easing.restore();
    for (const input of [after, delay]) input.value = input.defaultValue;
    for (const input of effectInputs) showEffect(input);
    for (const { select, initial } of choices) select.value = initial;
    exitControlPanel.restore();
    entryControlPanel.restore();
    for (const input of toggles) input.checked = input.defaultChecked;
    segments.find((option) => option.defaultChecked)!.checked = true;
    rate();
    pull();
    reading();
    refit();
  };
  play.onclick = () => {
    if (!playing && finished) nextPass();
    else transport(!playing);
  };
  button("replay").onclick = restart;
  time.oninput = () => {
    transport(false);
    at = time.valueAsNumber;
    render();
  };
  function showGravity() {
    message("pull", rampAt(gravity.valueAsNumber, easing.ramps.gravity, at).toFixed(2) + " g");
  }
  function pull() {
    slider(gravity, gravity.valueAsNumber);
    showGravity();
  }
  gravity.oninput = () => {
    pull();
    player.world.gravity = gravity.valueAsNumber * normalGravity;
    message("code", player.code());
  };
  gravity.onchange = rebuild;
  function refit() {
    art = fit();
    display.resize(art.extent);
    rebuild();
  }
  for (const option of segments) option.onchange = refit;
  function applySeed(value: number, pass = 0, draw = value) {
    seed = value;
    autoPass = pass;
    drawSeed = draw;
    seedInput.valueAsNumber = seed;
    refit();
  }
  seedInput.onchange = () => {
    if (seedInput.validity.valid) applySeed(seedInput.valueAsNumber);
    else seedInput.valueAsNumber = seed;
  };
  seedInput.onkeydown = (event) => {
    if (event.key === "Enter") seedInput.blur();
  };
  button("shuffle").onclick = () => applySeed(seedIndex(seed + 1, 10000));
  function tokenValue() {
    // [LAW:one-source-of-truth] The return trip starts with the same
    // reading the outward trip just finished displaying.
    return Math.max(0, Math.round(rampAt(tokens.valueAsNumber, easing.ramps.tokens, toJuiced ? at : 1 - at)));
  }
  function reading() {
    const value = tokenValue();
    slider(tokens, tokens.valueAsNumber);
    message("reading", count(value));
    meter.setAttribute("aria-label", "Pin " + count(value) + " tokens");
    if (pinned !== undefined) {
      const diff = value - pinned;
      message("note", "Pinned " + count(pinned) + " tokens · " + (diff > 0 ? "+" : "") + count(diff) + " since");
    }
  }
  tokens.oninput = () => {
    reading();
    render();
  };
  meter.onclick = () => {
    pinned = tokenValue();
    reading();
  };
  function showRate() {
    message("rate", forwardRate(speed.valueAsNumber, easing.ramps.speed, at).toFixed(2) + "×");
  }
  function rate() {
    slider(speed, speed.valueAsNumber);
    showRate();
    const active = speeds.find((shortcut) => Number(shortcut.dataset.speed) === speed.valueAsNumber);
    for (const shortcut of speeds) shortcut.ariaPressed = String(shortcut === active);
    const label = easing.ramps.speed ? "Start speed" : "Speed";
    message("speedLabel", active ? label : label + " " + speed.value + "×");
  }
  speed.oninput = rate;
  for (const shortcut of speeds) shortcut.onclick = () => {
    if (shortcut.ariaPressed === "true") return;
    easing.setStart("speed", Number(shortcut.dataset.speed));
    speed.dispatchEvent(new Event("input", { bubbles: true }));
  };

  function resize() {
    if (lost) return;
    display.resize(art.extent);
    render();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  canvas.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    lost = true;
    transport(playing);
    setAvailable(false);
    message("state", "Graphics paused");
  });
  canvas.addEventListener("webglcontextrestored", () => {
    lost = false;
    setAvailable(true);
    resize();
    transport(playing);
  });
  document.addEventListener("visibilitychange", () => transport(playing));
  window.addEventListener("pagehide", (event) => {
    if (event.persisted) return;
    cancelAnimationFrame(request);
    observer.disconnect();
    graph.dispose();
    display.dispose();
  });
  at = Number(atText);
  const edited = presets(() => ({ seed, autoPass, drawSeed, ...settings() }), segments, ranges, choices, easing, (saved) => {
    for (const input of effectInputs) showEffect(input);
    rate();
    pull();
    reading();
    exitControlPanel.restore(saved);
    entryControlPanel.restore(saved);
    applySeed(saved.seed, saved.autoPass, saved.drawSeed);
  });
  // [LAW:no-ambient-temporal-coupling] A link edits the resumed draft.
  // A saved Burn or mixed exit must not leave Burst energy inactive.
  let curve;
  try {
    curve = consumeCurve();
  } catch {
    message("presetStatus", "Could not read the linked curve. Kept the current settings.");
  }
  if (curve) {
    shatterEffect.select.value = "shatter";
    easing.setRamp("energy", shatterTrack.from, { curve, to: shatterTrack.to });
  }
  setAvailable(true);
  rate();
  pull();
  reading();
  updateTimeline();
  resize();
  transport(atText === null && !matchMedia("(prefers-reduced-motion: reduce)").matches);
}

start().catch((error) => {
  message("state", "Unavailable");
  document.getElementById("error")!.hidden = false;
  console.error(error);
  message("error", "Could not start Shatter. " + error.message);
});
