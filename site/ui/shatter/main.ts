import { scene } from "./scene";
import { grid, surface } from "./art";
import { budget, count } from "./fit";
import { normalGravity } from "./matter";
import { referenceSeed } from "./sequence";
import { playback, status, type Example, type Handoff } from "./playback";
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
  let seed = Number(seedText);
  tokens.max = String(budget);
  tokens.value = tokens.defaultValue;
  const cell = await grid();
  const compact = canvas.clientWidth < 650;
  function fit() {
    const source = surface(false, compact, cell, tokens.valueAsNumber, seed);
    const next = surface(true, compact, cell, tokens.valueAsNumber, seed);
    return { source, next };
  }
  let art = fit();
  const display = scene(canvas, Math.max(art.source.extent, art.next.extent));
  const graph = frameGraph(document.querySelector<HTMLElement>(".frame-graph")!);
  const chooser = document.querySelector<HTMLSelectElement>("#handoff")!;
  const effectInputs = ["shatter", "energy", "assemble", "duration"].map(field);
  function showEffect(input: HTMLInputElement) {
    const value = input.valueAsNumber;
    slider(input, value);
    message(input.id + "Value", value.toFixed(2) + (input.id === "duration" ? " s" : "×"));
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
  const modes = document.querySelectorAll<HTMLButtonElement>("[data-example]");
  const selected = params.get("mode") ?? "shatter";
  if (selected !== "chain" && selected !== "assemble" && selected !== "shatter")
    throw Error("Choose shatter, assemble or chain.");
  let example: Example = selected;
  const wait = params.get("wait") ?? "0";
  if (wait !== "0" && wait !== "1") throw Error("Choose 0 or 1 for wait.");
  chooser.value = params.get("handoff") ?? (wait === "1" ? "cold" : "last");
  function handoff(): Handoff {
    const value = chooser.value;
    if (value === "first" || value === "last" || value === "cold") return value;
    throw Error("Choose first, last or cold for handoff.");
  }
  function create() {
    return playback({
      example, next: art.next, source: { ...art.source, reading: tokens.valueAsNumber }, seed, handoff: handoff(),
      shatterSpeed: field("shatter").valueAsNumber, energy: field("energy").valueAsNumber,
      assembleSpeed: field("assemble").valueAsNumber, scrambleSeconds: field("duration").valueAsNumber,
      gravity: gravity.valueAsNumber * normalGravity,
    }, scramble.checked);
  }
  let player = create();
  let at = 0, last = 0, request = 0, playing = false, lost = false;
  let pinned: number | undefined;
  const settings = document.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement>("button:not(#meter), input, select");

  function setAvailable(enabled: boolean) {
    for (const control of settings) control.disabled = !enabled;
    if (!enabled) meter.disabled = true;
  }
  function render() {
    if (lost) return;
    const world = player.seek(at);
    if (player.reading !== tokens.valueAsNumber) {
      slider(tokens, player.reading);
      reading();
    }
    const view = display.paint(world, player.reading);
    if (view.button) {
      for (const [name, px] of Object.entries(view.button)) meter.style.setProperty(name, px + "px");
    }
    meter.disabled = !view.button;
    meter.hidden = !view.button;
    message("state", status(world));
    message("population", count(view.count) + " pieces");
    message("code", player.code());
    message("strike", world.current ? "+ Shatter" : "+ Assemble");
    if (player.idle) {
      at = world.time;
      time.max = String(at);
    } else if (at >= Number(time.max)) time.max = String(at + .5);
    slider(time, at);
    message("elapsed", at.toFixed(2) + " s");
    scramble.checked = player.lettering;
    field("duration").disabled = !scramble.checked;
    slider(gravity, world.gravity / normalGravity);
    message("pull", gravity.valueAsNumber.toFixed(2) + " g");
  }

  function transport(running: boolean) {
    playing = running;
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
    at += Math.max(0, now - last) / 1000 * speed.valueAsNumber;
    last = now;
    render();
    graph.frame();
    if (!player.idle) request = requestAnimationFrame(frame);
    else transport(false);
  }
  function restart() {
    at = 0;
    render();
    transport(true);
  }
  function updateChoice() {
    for (const mode of modes) mode.setAttribute("aria-pressed", String(mode.dataset.example === example));
    chooser.parentElement!.hidden = example !== "chain";
    // The transport grows if a physical tail runs longer. Completion
    // still comes from the last live effect, never from this estimate.
    const sweep = 1 / field("shatter").valueAsNumber;
    const gather = 1.5 / field("assemble").valueAsNumber;
    const exit = Math.max(3, sweep + 2);
    const enter = Math.max(3, gather + field("duration").valueAsNumber);
    time.max = String(example === "shatter" ? exit : example === "assemble" ? enter :
      handoff() === "cold" ? exit + enter : sweep + enter);
    seedLabel();
  }
  function choose() {
    player = create();
    updateChoice();
    restart();
  }
  for (const mode of modes) mode.onclick = () => {
    example = mode.dataset.example as Example;
    choose();
  };
  chooser.onchange = choose;
  for (const input of effectInputs) {
    input.oninput = () => showEffect(input);
    input.onchange = choose;
  }
  button("reset").onclick = () => {
    for (const input of effectInputs) {
      input.value = input.defaultValue;
      showEffect(input);
    }
    chooser.value = "last";
    scramble.checked = true;
    speed.value = speed.defaultValue;
    gravity.value = gravity.defaultValue;
    rate();
    choose();
  };
  play.onclick = () => {
    if (player.idle) restart();
    else transport(!playing);
  };
  button("replay").onclick = restart;
  button("strike").onclick = () => {
    player.issue(player.world.current ? { kind: "depart" } : { kind: "introduce" });
    time.max = String(at + 3);
    render();
    transport(true);
  };
  time.oninput = () => {
    transport(false);
    at = time.valueAsNumber;
    render();
  };
  gravity.oninput = () => {
    player.issue({ kind: "gravity", value: gravity.valueAsNumber * normalGravity });
    render();
  };
  function seedLabel() {
    button("seed").querySelector("span")!.textContent = "#" + seed;
  }
  button("seed").onclick = () => {
    seed = seedIndex(seed + 1, 10000);
    art = fit();
    choose();
  };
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
    player.issue({ kind: "reading", value: tokens.valueAsNumber });
    reading();
    render();
  };
  meter.onclick = () => {
    pinned = tokens.valueAsNumber;
    reading();
  };
  scramble.onchange = () => {
    player.issue({ kind: "lettering", value: scramble.checked });
    render();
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
  setAvailable(true);
  rate();
  seedLabel();
  reading();
  updateChoice();
  resize();
  transport(atText === null && !matchMedia("(prefers-reduced-motion: reduce)").matches);
}

start().catch((error) => {
  message("state", "Unavailable");
  document.getElementById("error")!.hidden = false;
  console.error(error);
  message("error", "Could not start Shatter. " + error.message);
});
