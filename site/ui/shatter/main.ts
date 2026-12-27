import { scene } from "./scene";
import { presets } from "./presets";
import { grid, surface } from "./art";
import { budget, count } from "./fit";
import { normalGravity } from "./matter";
import { referenceSeed, scramble as scrambleEffect } from "./sequence";
import { playback, status, type Handoff } from "./playback";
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
  const min = Number(input.min);
  input.style.setProperty("--pct", (100 * (value - min) / (Number(input.max) - min)) + "%");
}

async function start() {
  const canvas = document.querySelector("canvas")!;
  const tokens = field("tokens"), gravity = field("gravity"), speed = field("speed");
  const time = field("time"), scramble = field("scramble");
  const play = button("play"), meter = button("meter");
  const params = new URLSearchParams(location.search);
  const seedText = params.get("seed") ?? String(referenceSeed);
  const atText = params.get("at");
  if (!/^\d+$/.test(seedText) || Number(seedText) > 0xffff_ffff)
    throw Error("Seed must be an unsigned 32-bit integer.");
  if (atText !== null && (!atText.trim() || !(Number(atText) >= 0 && Number(atText) <= 12)))
    throw Error("Choose a time from 0 to 12 seconds.");
  const seedInput = field("seed");
  let seed = Number(seedText);
  seedInput.valueAsNumber = seed;
  tokens.max = String(budget);
  tokens.value = tokens.defaultValue;
  const cell = await grid();
  const compact = canvas.clientWidth < 650;
  function fit() {
    const webkit = surface(false, compact, cell, tokens.valueAsNumber, seed);
    const juiced = surface(true, compact, cell, tokens.valueAsNumber, seed);
    return { webkit, juiced };
  }
  let art = fit(), toJuiced = true;
  const display = scene(canvas, Math.max(art.webkit.extent, art.juiced.extent));
  const graph = frameGraph(document.querySelector<HTMLElement>(".frame-graph")!);
  const chooser = document.querySelector<HTMLSelectElement>("#handoff")!;
  const defaultHandoff = chooser.value;
  const defaults = scrambleEffect();
  const inkDefaults = {
    scrambleSpeed: defaults.rate,
    speedEase: defaults.speedEase * 100,
    letterEase: defaults.letterEase * 100,
    duration: defaults.seconds,
  };
  const inkInputs = Object.entries(inkDefaults).map(([name, value]) => {
    const input = field(name);
    input.defaultValue = String(value);
    return input;
  });
  const physicsInputs = ["shatter", "shatterStagger", "assemble", "assembleStagger", "energy"].map(field);
  const effectInputs = [...physicsInputs, ...inkInputs];
  function showEffect(input: HTMLInputElement) {
    const value = input.valueAsNumber;
    slider(input, value);
    message(input.id + "Value", value.toFixed(input.step === "1" ? 0 : 2) + (input.dataset.unit ?? "×"));
  }
  for (const input of effectInputs) {
    const value = params.get(input.id);
    if (value !== null) {
      if (!value.trim() || !(Number(value) >= Number(input.min) && Number(value) <= Number(input.max)))
        throw Error("Choose a " + input.id + " value from " + input.min + " to " + input.max + ".");
      input.value = value;
    }
    showEffect(input);
  }
  const wait = params.get("wait") ?? "0";
  if (wait !== "0" && wait !== "1") throw Error("Choose 0 or 1 for wait.");
  chooser.value = params.get("handoff") ?? (wait === "1" ? "cold" : defaultHandoff);
  function handoff(): Handoff {
    const value = chooser.value;
    if (value === "first" || value === "last" || value === "cold") return value;
    throw Error("Choose first, last or cold for handoff.");
  }
  function ink() {
    if (!scramble.checked) return undefined;
    return scrambleEffect(field("duration").valueAsNumber, {
      rate: field("scrambleSpeed").valueAsNumber,
      speedEase: field("speedEase").valueAsNumber / 100,
      letterEase: field("letterEase").valueAsNumber / 100,
    });
  }
  function create() {
    return playback({
      source: toJuiced ? art.webkit : art.juiced,
      next: toJuiced ? art.juiced : art.webkit,
      seed, handoff: handoff(), ink: ink(),
      shatterSpeed: field("shatter").valueAsNumber,
      shatterStagger: field("shatterStagger").valueAsNumber,
      assembleSpeed: field("assemble").valueAsNumber,
      assembleStagger: field("assembleStagger").valueAsNumber,
      energy: field("energy").valueAsNumber,
      gravity: gravity.valueAsNumber * normalGravity,
    });
  }
  let player = create();
  let at = 0, last = 0, request = 0, playing = false, lost = false, held = 0;
  let pinned: number | undefined;
  const settings = document.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement>("button:not(#meter), input, select");

  function setAvailable(enabled: boolean) {
    for (const control of settings) control.disabled = !enabled;
    if (!enabled) meter.disabled = true;
  }
  function render() {
    if (lost) return;
    const world = player.seek(at);
    const view = display.paint(world, tokens.valueAsNumber);
    if (view.button) {
      for (const [name, px] of Object.entries(view.button)) meter.style.setProperty(name, px + "px");
    }
    meter.disabled = !view.button;
    meter.hidden = !view.button;
    message("state", status(world));
    message("population", count(view.count) + " pieces");
    message("code", player.code());
    if (player.idle) {
      at = world.time;
      time.max = String(at);
    } else {
      held = 0;
      if (at >= Number(time.max)) time.max = String(at + .5);
    }
    slider(time, at);
    message("elapsed", at.toFixed(2) + " s");
    for (const input of inkInputs) input.disabled = !scramble.checked;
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
    if (player.idle) {
      // Keep the finished reading clickable for the same wall time at every playback speed.
      held += elapsed;
      if (held >= 800) return nextPass();
    } else {
      at += elapsed / 1000 * speed.valueAsNumber;
      render();
      graph.frame();
      if (player.idle) graph.pause();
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
    at = 0;
    rebuild();
    transport(true);
  }
  function updateTimeline() {
    // The transport grows if a physical tail runs longer. Completion
    // still comes from the last live effect, never from this estimate.
    const sweep = .5 * field("shatterStagger").valueAsNumber + .5 / field("shatter").valueAsNumber;
    const gather = .6 * field("assembleStagger").valueAsNumber + 1.4 / field("assemble").valueAsNumber;
    const exit = Math.max(3, sweep + 2);
    const enter = Math.max(3, gather + field("duration").valueAsNumber);
    time.max = String((handoff() === "cold" ? exit : sweep) + enter);
  }
  function rebuild() {
    player = create();
    updateTimeline();
    render();
  }
  chooser.onchange = rebuild;
  function tuneInk() {
    player.tuneInk(ink());
    render();
  }
  scramble.onchange = tuneInk;
  for (const input of inkInputs) input.oninput = () => {
    showEffect(input);
    tuneInk();
  };
  for (const input of physicsInputs) {
    input.oninput = () => showEffect(input);
    input.onchange = rebuild;
  }
  button("reset").onclick = () => {
    for (const input of effectInputs) {
      input.value = input.defaultValue;
      showEffect(input);
    }
    chooser.value = defaultHandoff;
    scramble.checked = true;
    speed.value = speed.defaultValue;
    gravity.value = gravity.defaultValue;
    rate();
    pull();
    rebuild();
  };
  play.onclick = () => {
    if (!playing && player.idle) nextPass();
    else transport(!playing);
  };
  button("replay").onclick = restart;
  time.oninput = () => {
    transport(false);
    at = time.valueAsNumber;
    render();
  };
  function pull() {
    slider(gravity, gravity.valueAsNumber);
    message("pull", gravity.valueAsNumber.toFixed(2) + " g");
  }
  gravity.oninput = () => {
    pull();
    player.world.gravity = gravity.valueAsNumber * normalGravity;
    message("code", player.code());
  };
  gravity.onchange = rebuild;
  function applySeed(value: number) {
    seed = value;
    seedInput.valueAsNumber = seed;
    art = fit();
    rebuild();
  }
  seedInput.onchange = () => {
    if (seedInput.validity.valid) applySeed(seedInput.valueAsNumber);
    else seedInput.valueAsNumber = seed;
  };
  seedInput.onkeydown = (event) => {
    if (event.key === "Enter") seedInput.blur();
  };
  button("shuffle").onclick = () => applySeed(seedIndex(seed + 1, 10000));
  function reading() {
    const value = tokens.valueAsNumber;
    slider(tokens, value);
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
    pinned = tokens.valueAsNumber;
    reading();
  };
  function rate() {
    slider(speed, speed.valueAsNumber);
    message("rate", speed.valueAsNumber.toFixed(2) + "×");
  }
  speed.oninput = rate;

  function resize() {
    if (lost) return;
    display.resize();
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
  presets(() => seed, (savedSeed) => {
    for (const input of effectInputs) showEffect(input);
    rate();
    pull();
    reading();
    applySeed(savedSeed);
  });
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
