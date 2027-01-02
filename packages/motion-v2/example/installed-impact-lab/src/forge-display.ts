import type { GrainId } from "@promptctl/candymotion";
import {
  forge,
  stepMs,
  defaultLife,
  defaultSpread,
  lifetimes,
  lifeStep,
  floorY,
  landing,
  mouth,
  type Aim,
  type Draft,
} from "./forge.js";
import { foundry, glow, torch } from "./foundry.js";

const canvas = document.querySelector("canvas")!;
const g = canvas.getContext("2d")!;
const layer = document.createElement("canvas");
const ink = layer.getContext("2d")!;
const button = (id: string) =>
  document.querySelector<HTMLButtonElement>("#" + id)!;
const haze = document.createElement("canvas");
const light = haze.getContext("2d")!;
const life = document.querySelector<HTMLInputElement>("#life")!;
const cone = document.querySelector<HTMLInputElement>("#cone")!;
life.step = String(lifeStep);
life.min = String(lifetimes[0]);
life.max = String(lifetimes.at(-1));
function tune() {
  const ms = life.valueAsNumber,
    degrees = cone.valueAsNumber;
  model.tune(ms, degrees);
  const seconds = (ms / 1000).toFixed(1) + " s";
  document.querySelector("#lifeValue")!.textContent = seconds;
  document.querySelector("#widthValue")!.textContent = degrees + "°";
  life.setAttribute("aria-valuetext", seconds);
  cone.setAttribute("aria-valuetext", degrees + " degrees");
}
life.oninput = cone.oninput = () => {
  tune();
  if (paused) freeze(false);
};
const pause = button("pause");
const fan = [
  [button("left"), -1],
  [button("calm"), 0],
  [button("right"), 1],
] as const;

function layout() {
  const pixels = (size: number) =>
    Math.max(1, Math.round(size * Math.min(devicePixelRatio, 1.6)));
  const w = pixels(canvas.clientWidth),
    h = pixels(canvas.clientHeight);
  canvas.width = layer.width = w;
  canvas.height = layer.height = h;
  haze.width = Math.ceil(w / 8);
  haze.height = Math.ceil(h / 8);
  const tall = h > w;
  const scale = h * (tall ? 0.085 : 0.103);
  const x = w * (tall ? 0.45 : 0.32),
    y = h * (tall ? 0.704 : 0.76);
  const floor = y - scale * floorY;
  return { w, h, x, y, scale, floor, back: foundry(w, h, floor), tall };
}
let view = layout();
let model = forge();
let aim: Aim;
let paused = false;
let previous = performance.now();
let pointer: number | undefined;
let remainder = 0;
const coolingMs = 840;
let embers: { x: number; born: number }[] = [];
type Stroke = { x: number; y: number; dx: number; dy: number; age: number };
const recent: Stroke[][] = [];
const fade = 0.46;
const history = new Map<GrainId, { x: number; y: number; born: number }>();
function blow(direction: Draft) {
  model.blow(direction);
  for (const [b, d] of fan)
    b.setAttribute("aria-pressed", String(d === direction));
}
function freeze(value: boolean) {
  paused = value;
  previous = performance.now();
  pause.title = value ? "Resume" : "Pause";
  pause.setAttribute("aria-label", pause.title);
  pause
    .querySelector("path")!
    .setAttribute("d", value ? "M6 4l13 8-13 8Z" : "M8 5v14M16 5v14");
}
function start() {
  life.value = String(defaultLife);
  cone.value = String(defaultSpread);
  tune();
  aim = { angle: view.tall ? 1.49 : 1.1, reach: 0.76 };
  model.fire(aim);
  blow(0);
  for (let i = 0; i < 45; i++) step();
  draw();
  freeze(false);
}
function reset() {
  model.dispose();
  model = forge();
  history.clear();
  embers = [];
  recent.length = 0;
  remainder = 0;
  ink.clearRect(0, 0, view.w, view.h);
  start();
}
function aimAt(angle: number, reach: number, flare: boolean) {
  if (paused) freeze(false);
  aim = {
    angle: Math.min(Math.PI - 0.12, Math.max(0.12, angle)),
    reach: Math.min(1, Math.max(0, reach)),
  };
  model.fire(aim, flare);
}
function steer(e: PointerEvent, flare: boolean) {
  const { w, h, x, y, scale } = view;
  const dx = (e.clientX * w) / canvas.clientWidth - x,
    dy = Math.max(0, y - (e.clientY * h) / canvas.clientHeight);
  aimAt(Math.atan2(dy, dx), Math.hypot(dx, dy) / (scale * 7), flare);
}
canvas.onpointerdown = (e) => {
  if (pointer !== undefined || e.button !== 0) return;
  canvas.setPointerCapture(e.pointerId);
  pointer = e.pointerId;
  steer(e, true);
};
canvas.onpointermove = (e) => {
  if (pointer === e.pointerId) steer(e, false);
};
canvas.onlostpointercapture = canvas.onpointercancel = (e) => {
  if (e.pointerId === pointer) pointer = undefined;
};
canvas.onkeydown = (e) => {
  if (e.altKey || e.metaKey || e.ctrlKey) return;
  const { angle, reach } = aim;
  switch (e.key) {
    case "ArrowLeft":
      aimAt(angle + 0.07, reach, false);
      break;
    case "ArrowRight":
      aimAt(angle - 0.07, reach, false);
      break;
    case "ArrowUp":
      aimAt(angle, reach + 0.06, false);
      break;
    case "ArrowDown":
      aimAt(angle, reach - 0.06, false);
      break;
    case " ":
    case "Enter":
      if (!e.repeat) aimAt(angle, reach, true);
      break;
    default:
      return;
  }
  e.preventDefault();
};
for (const [b, d] of fan)
  b.onclick = () => {
    blow(d);
    freeze(false);
  };
pause.onclick = () => freeze(!paused);
button("reset").onclick = reset;
window.onresize = () => {
  view = layout();
  for (const strokes of recent) lightTrails(strokes);
  draw();
};
function step() {
  model.advance();
  const frameTime = model.elapsedMs;
  const strokes: Stroke[] = [];
  embers = embers.filter((e) => frameTime - e.born < coolingMs);
  const live = model.read();
  live.visit((id, px, py) => {
    const old = history.get(id);
    if (!old) {
      history.set(id, { x: px, y: py, born: frameTime });
      return;
    }
    if (old.y <= floorY) return;
    const contact = landing(old, px, py);
    if (contact !== undefined) {
      embers.push({ x: contact, born: frameTime });
      px = contact;
      py = floorY;
    }
    strokes.push({
      x: px,
      y: py,
      dx: px - old.x,
      dy: py - old.y,
      age: frameTime - old.born,
    });
    old.x = px;
    old.y = py;
  });
  for (const id of history.keys()) if (!live.get(id)) history.delete(id);
  lightTrails(strokes);
  // A resized canvas can expose trajectories beyond the old viewport.
  // Keep strokes until their brightest channel fades below one colour step.
  recent.push(strokes);
  if (255 * (1 - fade) ** recent.length < 1) recent.shift();
}
function lightTrails(strokes: Stroke[]) {
  const { x, y, w, h, scale } = view;
  ink.globalCompositeOperation = "destination-out";
  ink.globalAlpha = fade;
  ink.fillRect(0, 0, w, h);
  ink.globalCompositeOperation = "lighter";
  ink.lineCap = "round";
  for (const { x: px, y: py, dx, dy, age } of strokes) {
    const hot = Math.max(0, 1 - age / 2600);
    const len = Math.hypot(dx, dy);
    const size = Math.max(0.86, scale * 0.017) * (1 + Math.min(0.9, len * 2));
    const ax = x + scale * px,
      ay = y - scale * py;
    ink.beginPath();
    ink.moveTo(ax, ay);
    ink.lineTo(ax - dx * scale, ay + dy * scale);
    ink.strokeStyle = "#ff4306";
    ink.globalAlpha = 0.16 * hot;
    ink.lineWidth = size * 5;
    ink.stroke();
    ink.strokeStyle = age < 250 ? "#fff2ae" : age < 700 ? "#ffad32" : "#ff5009";
    ink.globalAlpha = Math.min(1, hot * 2);
    ink.lineWidth = size * 0.8;
    ink.stroke();
    ink.fillStyle = age < 600 ? "#ffffe0" : "#ffa234";
    ink.fillRect(ax - size * 0.5, ay - size * 0.5, size, size);
    if (py === floorY) {
      glow(ink, ax, view.floor, scale * 0.22, "#ff6d1a9a");
    }
  }
}
function draw() {
  const { w, h, x, y, scale, floor, back } = view;
  const tip = mouth(aim),
    a = x + scale * tip.x,
    b = y - scale * tip.y;
  g.drawImage(back, 0, 0);
  light.clearRect(0, 0, haze.width, haze.height);
  light.drawImage(layer, 0, 0, haze.width, haze.height);
  g.save();
  g.globalCompositeOperation = "lighter";
  g.globalAlpha = 0.56;
  for (let i = 0; i < h - floor; i += 3) {
    const ripple = Math.sin(i * 41.6 + model.elapsedMs * 0.004) * i * 0.13;
    g.drawImage(layer, 0, floor - i * 3, w, 8, ripple, floor + i, w, 2);
  }
  g.globalAlpha = 1;
  for (const ember of embers) {
    const ex = x + ember.x * scale;
    if (ex < 0 || ex > w) continue;
    const heat = 1 - (model.elapsedMs - ember.born) / coolingMs;
    g.globalAlpha = heat * heat * 0.68;
    g.fillStyle = heat > 0.85 ? "#ffefa2" : "#ff520a";
    const r = Math.max(1.3, scale * 0.025);
    g.fillRect(ex - r, floor - r * 0.4, r * 2, r * 0.85);
    g.globalAlpha *= 0.25;
    g.fillRect(ex - r * 2, floor + r, r * 4, r * heat * 4);
    if (heat > 0.88) glow(g, ex, floor, r * 8, "#ff641e");
  }
  g.globalAlpha = 1;
  g.beginPath();
  g.rect(0, 0, w, floor);
  g.clip();
  glow(g, a, b, scale * 4.6, "#fe440526");
  g.drawImage(haze, 0, 0, w, h);
  g.drawImage(layer, 0, 0);
  g.restore();
  torch(g, x, y, scale, aim);
  g.save();
  g.globalCompositeOperation = "lighter";
  glow(g, a, b, scale * 1.45, "#ff5b0399");
  glow(g, a, b, scale * 0.38, "#ffb327ed");
  glow(g, a, b, scale * 0.2, "#fffbd7");
  g.restore();
}
function animate(now: number) {
  if (!paused) {
    remainder += Math.max(0, Math.min(now - previous, 80));
    const changed = remainder >= stepMs;
    while (remainder >= stepMs) {
      step();
      remainder -= stepMs;
    }
    if (changed) draw();
  }
  previous = now;
  requestAnimationFrame(animate);
}
try {
  start();
  requestAnimationFrame(animate);
} catch (error) {
  document.querySelector("#tip")!.textContent =
    "Couldn’t start the forge. Reload to try again.";
  throw error;
}
