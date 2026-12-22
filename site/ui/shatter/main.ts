import { atlas } from "./art";
import { budget, count, scrambleSeconds } from "./fit";
import { cut, duration, ignition, normalGravity, world } from "./matter";
import { scene } from "./scene";
import { mixSeed } from "../../../src/utils/seed";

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
  let seed = Number(params.get("seed") ?? 813) >>> 0;
  tokens.max = String(budget);
  tokens.value = tokens.defaultValue;
  time.max = String(duration);
  const art = await atlas(tokens.valueAsNumber, 813, canvas.clientWidth < 650);
  const pieces = cut(art.spans, 813, art.area);
  let model = world(pieces, art.width, art.height, seed);
  const display = scene(canvas, art, pieces);
  let at = 0, last = 0, request = 0, playing = false, lost = false;
  let pinned: number | undefined;
  const settings = document.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button, input");

  function setAvailable(enabled: boolean) {
    for (const control of settings) control.disabled = !enabled;
  }
  function render() {
    if (lost) return;
    const poses = model.seek(at);
    display.paint(poses, model, scramble.checked);
    const loose = poses.some((p) => p.state === "loose");
    const moving = poses.some((p) => p.state === "captured");
    const stage = loose ? (moving ? "Return" : "Rupture") : moving ? "Assembly" :
      at === duration || at === 0 ? "Ready" : at < ignition ? "Ignition" : "Cooling";
    message("state", stage);
    slider(time, at);
    message("elapsed", at.toFixed(2) + " s");
    slider(gravity, model.gravity / normalGravity);
    message("pull", gravity.valueAsNumber.toFixed(2) + " g");
    // [LAW:one-source-of-truth] A button exists on the fitted body, never
    // on its joins or over a fractured or unresolved label.
    meter.disabled = pieces.some((piece, i) => {
      if (piece.section !== art.meter) return false;
      const pose = poses[i]!;
      const age = model.time - model.startOf(pose.face, art.meter);
      return pose.state !== "bonded" || (scramble.checked && age < scrambleSeconds);
    });
  }

  function transport(running: boolean) {
    playing = running;
    const label = playing ? "Pause" : "Play";
    play.title = label;
    play.setAttribute("aria-label", label);
    document.getElementById("symbol")!.setAttribute("d", playing ? "M4 3h4v14H4ZM12 3h4v14h-4Z" : "M5 2L18 10 5 18Z");
    cancelAnimationFrame(request);
    if (playing && !lost && !document.hidden) {
      last = performance.now();
      request = requestAnimationFrame(frame);
    }
  }
  function frame(now: number) {
    at = Math.min(duration, at + Math.max(0, now - last) / 1000 * speed.valueAsNumber);
    last = now;
    render();
    if (at < duration) request = requestAnimationFrame(frame);
    else transport(false);
  }
  function restart() {
    at = 0;
    render();
    transport(true);
  }
  play.onclick = () => {
    if (at === duration) restart();
    else transport(!playing);
  };
  button("replay").onclick = restart;
  button("strike").onclick = () => {
    model.strike(seed);
    restart();
  };
  time.oninput = () => {
    transport(false);
    at = time.valueAsNumber;
    render();
  };
  gravity.oninput = () => {
    model.setGravity(gravity.valueAsNumber * normalGravity);
    render();
  };
  function seedLabel() {
    button("seed").querySelector("span")!.textContent = "#" + seed;
  }
  button("seed").onclick = () => {
    seed = mixSeed(seed + 1) % 10000;
    model = world(pieces, art.width, art.height, seed, model.gravity);
    seedLabel();
    restart();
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
    art.setReading(tokens.valueAsNumber);
    reading();
    render();
  };
  meter.onclick = () => {
    pinned = tokens.valueAsNumber;
    reading();
  };
  scramble.onchange = render;
  function rate() {
    slider(speed, speed.valueAsNumber);
    message("rate", speed.valueAsNumber.toFixed(2) + "×");
  }
  speed.oninput = rate;

  function resize() {
    if (lost) return;
    const box = display.resize();
    if (!box) return;
    for (const [name, pixels] of Object.entries(box)) meter.style.setProperty(name, pixels + "px");
    render();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  canvas.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    lost = true;
    cancelAnimationFrame(request);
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
    display.dispose();
  });
  if (params.has("at")) {
    time.value = params.get("at")!;
    at = time.valueAsNumber;
  }
  setAvailable(true);
  rate();
  seedLabel();
  reading();
  message("population", count(pieces.length) + " pieces");
  resize();
  transport(!params.has("at") && !matchMedia("(prefers-reduced-motion: reduce)").matches);
}

start().catch((error) => {
  message("state", "Unavailable");
  document.getElementById("error")!.hidden = false;
  message("error", "Shatter needs WebGL 2. " + error.message);
});
