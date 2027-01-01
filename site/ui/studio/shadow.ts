import { destination } from "./links";
import {
  Region,
  bearingCosine,
  incidentLight,
  materialSpans,
  projectIrradiance,
  sampleField,
  transmit,
  type Point,
  type Quantity,
} from "@promptctl/candymotion";
import type { Control, Frame, Instrument, Panel, Phase } from "./instrument";
import { library } from "./curve-library";
import { draws } from "../../../src/utils/seed";

type XY = { x: number; y: number };
type Channel = "amber" | "cyan";
type Lamp = XY & { id: symbol; channel: Channel };
type Glass = XY & { tint: Channel };
type Ink = readonly [number, number, number];
const amber: Ink = [255, 153, 49],
  cyan: Ink = [46, 207, 255];
const color = { amber, cyan };
const tau = 2 * Math.PI;
const bench = Symbol("optical bench");
const point = ({ x, y }: XY): Point<typeof bench> => ({ frame: bench, x, y });
const world = ({ x, y }: XY): Point<"world"> => ({ frame: "world", x: x / 100, y: -y / 100 });
const spacing = 12;
const sensors = Array.from({ length: 47 }, (_, i) => ({ x: 898, y: 44 + i * spacing }));
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));

// [LAW:one-source-of-truth] The facets the visitor sees are the material tested by every ray.
function cut(glass: Glass, pattern: number, radians: number) {
  const c = Math.cos(radians),
    s = Math.sin(radians);
  function vertex(x: number, y: number) {
    return point({ x: glass.x + c * x - s * y, y: glass.y + s * x + c * y });
  }
  function facet(side: number) {
    return [
      vertex(-62, 17 * side),
      vertex(62, 17 * side),
      vertex(62, 56 * side),
      vertex(26, 107 * side),
      vertex(-26, 107 * side),
      vertex(-62, 56 * side),
    ];
  }
  function slat(y: number) {
    return [
      vertex(-64, y),
      vertex(-49, y - 22),
      vertex(49, y - 22),
      vertex(64, y),
      vertex(49, y + 22),
      vertex(-49, y + 22),
    ];
  }
  const halves = [facet(-1), facet(1)];
  const contours =
    pattern === 0
      ? halves
      : pattern === 1
        ? [slat(-78), slat(0), slat(78)]
        : [[...halves[0]!.slice(2), ...halves[1]!.slice(2).reverse()]];
  return { tint: glass.tint, region: new Region(bench, contours) };
}

type Screen = ReturnType<typeof cut>;
type Power = Quantity<"W/m²">;
type Pass = { from: XY; to: XY; metres: number; before: number; after: number };
function through(
  screen: Screen,
  channel: Channel,
  strength: number,
  selectivity: number,
  source: XY,
  sensor: XY,
  power: Power,
  passes: Pass[],
) {
  // snippet
  const spans = materialSpans(screen.region, point(source), point(sensor));
  const absorption = strength * (screen.tint === channel ? 1 - selectivity : 1);
  for (const { start, end, length } of spans) {
    const distance = { unit: "m" as const, value: length / 100 };
    const next = transmit(power, distance, { unit: "1/m", value: absorption });
    passes.push({
      from: start,
      to: end,
      metres: distance.value,
      before: power.value,
      after: next.value,
    });
    power = next;
  }
  return power;
  // end-snippet
}

// [LAW:decomposition] Measure the incident and transmitted irradiance independently of exposure.
function measure(
  lamp: Lamp,
  screens: Screen[],
  strength: number,
  selectivity: number,
  intensity: number,
) {
  const field = incidentLight({
    kind: "point",
    id: lamp.id,
    at: world(lamp),
    intensity: { unit: "W/sr", value: intensity },
  });
  return sensors.map((sensor) => {
    const path = sampleField(field, world(sensor), { unit: "simulation tick", value: 0 }).paths[0]!;
    const entry = projectIrradiance(path.normal, bearingCosine([-1, 0], path.towardSource));
    const passes: Pass[] = [];
    const exit = screens.reduce(
      (power, screen) =>
        through(screen, lamp.channel, strength, selectivity, lamp, sensor, power, passes),
      entry,
    );
    return { lamp, sensor, passes, input: entry.value, output: exit.value };
  });
}

type Ray = ReturnType<typeof measure>[number];
type Pen = CanvasRenderingContext2D;
const rgb = ([r, g, b]: Ink, a = 1) => `rgba(${r},${g},${b},${a})`;
function glow(ctx: Pen, pos: XY, ink: Ink, size: number, opacity: number) {
  const { x, y } = pos;
  const halo = ctx.createRadialGradient(x, y, 0, x, y, size);
  halo.addColorStop(0, rgb(ink, opacity));
  halo.addColorStop(0.37, rgb(ink, opacity * 0.35));
  halo.addColorStop(1, rgb(ink, 0));
  ctx.fillStyle = halo;
  ctx.fillRect(x - size, y - size, size * 2, size * 2);
}
function ring(ctx: Pen, at: XY, radius: number) {
  ctx.beginPath();
  ctx.arc(at.x, at.y, radius, 0, tau);
}
function emitter(ctx: Pen, lamp: Lamp) {
  const ink = color[lamp.channel];
  glow(ctx, lamp, ink, 135, 0.5);
  glow(ctx, lamp, ink, 56, 1);
  ctx.lineWidth = 2;
  ctx.strokeStyle = rgb(ink, 0.6);
  ring(ctx, lamp, 34);
  ctx.stroke();
  ring(ctx, lamp, 22);
  ctx.strokeStyle = rgb(ink);
  ctx.stroke();
  ctx.fillStyle = "#fffdf1";
  ring(ctx, lamp, 14);
  ctx.fill();
}

function paintGlass(ctx: Pen, screen: Screen) {
  const ink = color[screen.tint];
  for (const loop of screen.region.contours) {
    const centre = { x: 0, y: 0 };
    const outline = new Path2D();
    for (const p of loop) {
      outline.lineTo(p.x, p.y);
      centre.x += p.x / loop.length;
      centre.y += p.y / loop.length;
    }
    outline.closePath();
    const wash = ctx.createLinearGradient(
      centre.x - 52,
      centre.y - 48,
      centre.x + 55,
      centre.y + 58,
    );
    wash.addColorStop(0, rgb(ink, 0.9));
    wash.addColorStop(0.44, rgb(ink, 0.34));
    wash.addColorStop(1, rgb(ink, 0.72));
    ctx.fillStyle = "#131721c2";
    ctx.fill(outline);
    ctx.fillStyle = wash;
    ctx.fill(outline);
    const bevel = (p: XY) => ({ x: p.x * 0.67 + centre.x * 0.33, y: p.y * 0.67 + centre.y * 0.33 });
    for (const [i, p] of loop.entries()) {
      const q = loop[(i + 1) % loop.length]!;
      const edge = centre.x - p.x + centre.x - q.x + (centre.y - p.y + centre.y - q.y);
      ctx.beginPath();
      for (const v of [p, q, bevel(q), bevel(p)]) ctx.lineTo(v.x, v.y);
      ctx.closePath();
      ctx.fillStyle = edge > 0 ? "#fff6" : "#14273d66";
      ctx.fill();
      ctx.lineWidth = 1.3;
      ctx.strokeStyle = "#ffffff60";
      ctx.stroke();
    }
    ctx.lineWidth = 2.1;
    ctx.strokeStyle = rgb(ink);
    ctx.stroke(outline);
    ctx.fillStyle = "#fff";
    for (const p of loop) {
      ring(ctx, p, 1.8);
      ctx.fill();
    }
  }
}

function beam(ctx: Pen, ray: Ray, index: number, exposure: number, tracer?: number) {
  const { lamp, sensor, passes } = ray;
  const ink = color[lamp.channel];
  const slope = (sensor.y - lamp.y) / (sensor.x - lamp.x);
  const spread = (x: number) => (x - lamp.x) / (sensor.x - lamp.x);
  let start: XY = lamp,
    brightness = ray.input;
  function segment(end: XY) {
    const energy = Math.min(1.5, brightness * exposure);
    ctx.fillStyle = rgb(ink, energy * 0.22);
    ctx.beginPath();
    for (const p of [start, end]) ctx.lineTo(p.x, p.y - spread(p.x) * 6.5);
    for (const p of [end, start]) ctx.lineTo(p.x, p.y + spread(p.x) * 6.5);
    ctx.fill();
    ctx.strokeStyle = rgb(ink, energy * (index % 4 === 3 ? 0.46 : 0.17));
    ctx.lineWidth = index % 4 === 3 ? 1.5 : 1;
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();
  }
  for (const pass of passes) {
    segment(pass.from);
    start = pass.to;
    brightness = pass.after;
  }
  segment(sensor);
  // Tracers show direction. Their speed is an illustration, not a light travel time.
  if (tracer !== undefined) {
    const x = lamp.x + tracer * (sensor.x - lamp.x);
    let energy = ray.input * exposure;
    for (const p of passes) {
      if (x < p.from.x) break;
      if (x <= p.to.x) return;
      energy = p.after * exposure;
    }
    const y = lamp.y + slope * (x - lamp.x);
    ctx.lineWidth = 2;
    ctx.strokeStyle = rgb(ink, energy * 0.85);
    ctx.beginPath();
    ctx.moveTo(Math.max(lamp.x, x - 10), lamp.y + slope * Math.max(0, x - 10 - lamp.x));
    ctx.lineTo(x, y);
    ctx.stroke();
  }
}

function strip(ctx: Pen, rows: Ray[][], exposure: number) {
  ctx.fillStyle = "#191e27";
  ctx.beginPath();
  ctx.roundRect(892, 26, 88, 588, 14);
  ctx.fill();
  ctx.strokeStyle = "#ffffff26";
  ctx.lineWidth = 1;
  ctx.stroke();
  for (const [i, at] of sensors.entries()) {
    let r = 0,
      g = 0,
      b = 0,
      total = 0;
    for (const row of rows) {
      const ray = row[i]!;
      const [red, green, blue] = color[ray.lamp.channel];
      r += red * ray.output;
      g += green * ray.output;
      b += blue * ray.output;
      total += ray.output;
    }
    const ink: Ink = [r * exposure, g * exposure, b * exposure];
    ctx.fillStyle = "#080d14";
    ctx.fillRect(at.x, at.y - 4, 74, 8);
    ctx.fillStyle = rgb(ink);
    ctx.fillRect(at.x, at.y - 4, 8 + (60 * total) / (total + 1.1), 8);
    ctx.fillRect(at.x + 69, at.y - 4, 5, 8);
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    glow(ctx, at, ink, 25, 0.45);
    ctx.restore();
  }
}

// [LAW:no-ambient-temporal-coupling] A recorded turn can be sampled anywhere,
// including halfway through two overlapping turns after a backward seek.
function turn(frame: Frame) {
  let angle = (frame.get("angle") * Math.PI) / 180;
  for (const at of frame.actions) {
    const t = clamp((frame.time - at) / 0.62, 0, 1);
    angle += (Math.PI / 2) * t * t * (3 - 2 * t);
  }
  return angle;
}

// Keep one set of readings per instrument. Inspecting a cell, changing the
// exposure or replaying sparks does not require another material intersection.
function latest<A extends unknown[], B>(compute: (...args: A) => B) {
  let last: { args: A; result: B } | undefined;
  return (...args: A) => {
    const cached = last;
    if (cached && args.every((value, i) => value === cached.args[i])) return cached.result;
    last = { args, result: compute(...args) };
    return last.result;
  };
}

function mount(
  key: string,
  name: string,
  x: number,
  y: number,
  xMin: number,
  xMax: number,
  margin: number,
) {
  const axis = (suffix: string, initial: number, min: number, max: number) =>
    ({
      kind: "range",
      recordDrag: true,
      key: key + suffix,
      label: name + " " + suffix,
      initial,
      min,
      max,
      step: 1,
      unit: "cm",
    }) satisfies Control;
  return [axis("X", x, xMin, xMax), axis("Y", y, margin, 640 - margin)] as const;
}
type Mount = ReturnType<typeof mount>;
// Keep separate lanes even at full rotation so a ray crosses the cyan-side
// station before the amber-side station. The two dyes can trade places.
const warm = mount("amber", "Amber", 108, 175, 42, 208, 44);
const cool = mount("cyan", "Cyan", 108, 465, 42, 208, 44);
const near = mount("left", "Left", 378, 283, 340, 435, 114);
const far = mount("right", "Right", 680, 358, 675, 764, 114);

function lampReader(channel: Channel, [x, y]: Mount) {
  const id = Symbol(channel);
  const place = latest((x: number, y: number): Lamp => ({ x, y, channel, id }));
  const trace = latest(measure);
  return (frame: Frame, screens: Screen[]) =>
    trace(
      place(frame.get(x.key), frame.get(y.key)),
      screens,
      frame.get("absorb"),
      frame.get("select"),
      frame.get("power"),
    );
}

function opticalBench() {
  const first = lampReader("amber", warm);
  const second = lampReader("cyan", cool);
  const glass = latest(
    (
      ax: number,
      ay: number,
      bx: number,
      by: number,
      angle: number,
      shape: number,
      swap: number,
    ) => [
      cut({ x: ax, y: ay, tint: swap ? "amber" : "cyan" }, shape, angle - 0.19),
      cut({ x: bx, y: by, tint: swap ? "cyan" : "amber" }, shape, 0.23 - angle),
    ],
  );
  return (frame: Frame) => {
    const screens = glass(
      frame.get(near[0].key),
      frame.get(near[1].key),
      frame.get(far[0].key),
      frame.get(far[1].key),
      turn(frame),
      frame.get("cut"),
      frame.get("swap"),
    );
    const rows: Ray[][] = [];
    if (frame.get("lamps") !== 2) rows.push(first(frame, screens));
    if (frame.get("lamps") !== 1) rows.push(second(frame, screens));
    return { rows, screens };
  };
}

function read(rows: Ray[][], sensor: number) {
  let before = 0,
    after = 0,
    peak = 0,
    open = 0,
    probe = 0;
  for (let i = 0; i < sensors.length; i++) {
    let sum = 0;
    for (const row of rows) {
      const ray = row[i]!;
      before += ray.input;
      sum += ray.output;
      if (!ray.passes.length) open++;
    }
    after += sum;
    peak = Math.max(peak, sum);
    if (i === sensor) probe = sum;
  }
  return [(100 * after) / before, peak, open, probe];
}

function highlight(ctx: Pen, row: Ray[], selected: number) {
  const { lamp, sensor, passes } = row[selected]!;
  const ink = color[lamp.channel];
  function line(a: XY, b: XY, width: number, stroke: string) {
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width;
    ctx.stroke();
  }
  const start = { x: lamp.x + 22, y: lamp.y + (22 * (sensor.y - lamp.y)) / (sensor.x - lamp.x) };
  line(start, sensor, 4, "#080c17aa");
  line(start, sensor, 2.2, rgb(ink));
  for (const p of passes) {
    line(p.from, p.to, 7, "#131721cc");
    ctx.setLineDash([6, 4]);
    line(p.from, p.to, 3.5, "#fff");
    ctx.setLineDash([]);
    for (const end of [p.from, p.to]) {
      ring(ctx, end, 5);
      ctx.fillStyle = rgb(ink);
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "#fff";
      ctx.stroke();
    }
  }
}

// [LAW:one-source-of-truth] Each probe label reads the same measured passes
// as its dashed chords. No material length is inferred from rounded pixels.
function inspect(ctx: Pen, rows: Ray[][], selected: number, frame: Frame) {
  for (const row of rows) highlight(ctx, row, selected);
  const { x, y } = sensors[selected]!;
  ctx.beginPath();
  ctx.roundRect(x - 9, y - 7, 92, 14, 5);
  ctx.lineWidth = 2;
  ctx.strokeStyle = "#fff";
  ctx.stroke();
  // Use the emptier edge of the bench so the caption stays clear of the optics.
  const top = Math.min(frame.get("leftY"), frame.get("rightY"));
  const bottom = Math.max(frame.get("leftY"), frame.get("rightY"));
  const base = top > 640 - bottom ? 44 : 596;
  const width = 78 + 274 * rows.length;
  let left = 533 - width / 2;
  ctx.beginPath();
  ctx.roundRect(left, base - 23, width, 46, 13);
  ctx.fillStyle = "#10141df5";
  ctx.fill();
  ctx.strokeStyle = "#ffffff36";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.font = '600 20px "Space Grotesk", sans-serif';
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#fff";
  ctx.fillText("#" + String(selected + 1).padStart(2, "0"), left + 16, base);
  left += 78;
  for (const row of rows) {
    const ray = row[selected]!;
    const metres = ray.passes.reduce((sum, pass) => sum + pass.metres, 0);
    ctx.fillStyle = rgb(color[ray.lamp.channel]);
    ring(ctx, { x: left, y: base }, 5);
    ctx.fill();
    ctx.fillText(metres.toFixed(2) + " m  →  " + ray.output.toFixed(3) + " W/m²", left + 14, base);
    left += 274;
  }
}

type Drag = { kind: "probe" } | { kind: "part"; slot: Mount; dx: number; dy: number };
function picking() {
  let drag: Drag | undefined;
  return (phase: Phase, x: number, y: number, frame: Frame): Record<string, number> | void => {
    if (phase === "up" || phase === "cancel") {
      drag = undefined;
      return;
    }
    if (phase === "down") {
      drag = undefined;
      if (x >= 882 && y >= 24 && y <= 616) drag = { kind: "probe" };
      else {
        let best = Infinity;
        for (const slot of [warm, cool, near, far]) {
          if (slot === warm && frame.get("lamps") === 2) continue;
          if (slot === cool && frame.get("lamps") === 1) continue;
          const dx = x - frame.get(slot[0].key),
            dy = y - frame.get(slot[1].key);
          const distance = Math.hypot(dx, dy);
          if (distance < best && distance <= (slot === warm || slot === cool ? 46 : 112)) {
            drag = { kind: "part", slot, dx, dy };
            best = distance;
          }
        }
        if (!drag && frame.get("inspect")) return { inspect: 0 };
        return;
      }
    }
    if (drag?.kind === "probe")
      return {
        inspect: frame.get("inspect") || 1,
        sensor: clamp(1 + Math.round((y - sensors[0]!.y) / spacing), 1, sensors.length),
      };
    if (drag?.kind === "part") {
      const [u, v] = drag.slot;
      return {
        [u.key]: clamp(Math.round(x - drag.dx), u.min, u.max),
        [v.key]: clamp(Math.round(y - drag.dy), v.min, v.max),
      };
    }
  };
}

const panels: Panel[] = [
  {
    name: "Optics",
    hint: "A matching dye absorbs less of its own color.",
    controls: [
      {
        kind: "choice",
        key: "lamps",
        label: "Lamps",
        labels: ["Both", "Amber", "Cyan"],
        initial: 0,
      },
      {
        kind: "range",
        key: "power",
        label: "Intensity",
        min: 5,
        max: 100,
        step: 5,
        initial: 60,
        unit: "W/sr",
        to: 100,
        roll: [45, 55, 70, 85, 100],
      },
      {
        kind: "range",
        key: "absorb",
        label: "Absorption",
        min: 0,
        max: 8,
        step: 0.1,
        initial: 3.2,
        unit: "m⁻¹",
        to: 0,
        roll: [1.1, 2.4, 3.8, 5, 6.8],
      },
      {
        kind: "range",
        key: "select",
        label: "Selectivity",
        min: 0,
        max: 1,
        step: 0.01,
        initial: 0.79,
        unit: "",
        to: 1,
        roll: [0.35, 0.7, 0.86, 0.94, 1],
      },
      { kind: "toggle", key: "swap", label: "Trade dyes", initial: 0 },
    ],
  },
  {
    name: "Filters",
    hint: "Place the glass or drag it directly on the bench.",
    controls: [
      { kind: "choice", key: "cut", label: "Cut", labels: ["Split", "Slats", "Solid"], initial: 0 },
      ...near,
      ...far,
    ],
  },
  {
    name: "Alignment",
    hint: "Move the lamps and turn the two filters in opposite directions.",
    controls: [
      {
        kind: "range",
        key: "angle",
        label: "Turn",
        min: -180,
        max: 180,
        step: 1,
        unit: "°",
        initial: 0,
        to: 180,
      },
      ...warm,
      ...cool,
    ],
  },
  {
    name: "Sensor strip",
    hint: "Drag down the strip. Dashes show the path through glass for each color.",
    controls: [
      {
        kind: "choice",
        key: "inspect",
        label: "Probe",
        labels: ["Off", "Trace", "Solo"],
        initial: 0,
        roll: false,
      },
      {
        kind: "range",
        key: "sensor",
        label: "Sensor",
        min: 1,
        max: sensors.length,
        step: 1,
        initial: 24,
        unit: "",
        roll: false,
      },
      {
        kind: "range",
        key: "exposure",
        label: "Exposure",
        min: 20,
        max: 220,
        step: 5,
        initial: 100,
        unit: "%",
        to: 160,
        roll: [80, 95, 115, 130, 160],
      },
      { kind: "toggle", key: "tracers", label: "Tracers", initial: 1, roll: false },
    ],
  },
];

export const shadow: Instrument = {
  ...destination("shadow"),
  motion: { key: "angle", from: 0, to: 90 },
  category: "Optics",
  accent: "#ffbc67",
  intro: "Cross two beams through cut glass. Measure the light that reaches 47 sensors.",
  tip: "Drag to record motion or pause to place the glass. Tap any sensor to trace its light.",
  action: "Spin filters",
  duration: 8,
  seed: 4538,
  panels,
  meters: [
    { label: "Transmission", unit: "%", digits: 1 },
    { label: "Peak", unit: "W/m²", digits: 2 },
    { label: "Clear rays", unit: "", digits: 0 },
    { label: "Probe", unit: "W/m²", digits: 3 },
  ],
  recipes: [
    { name: "Split light", tip: "Drag a lamp, then spin both filters.", values: {} },
    {
      name: "Venetian",
      tip: "Watch the bright bands slide between the slats.",
      values: { cut: 1, angle: -62, leftY: 215, rightY: 432, absorb: 5.4, power: 80, swap: 1 },
      ramps: { angle: { curve: library.Linear, to: 118 } },
    },
    {
      name: "Blue hour",
      tip: "Follow one cyan ray as its path through the glass changes.",
      values: {
        lamps: 2,
        cyanY: 110,
        cut: 2,
        leftY: 240,
        rightY: 406,
        sensor: 35,
        inspect: 1,
        angle: 40,
        exposure: 155,
      },
      ramps: { cyanY: { curve: library["In Out Cubic"], to: 530 } },
    },
    {
      name: "Crossfade",
      tip: "The lamps trade heights. Which band reaches the middle first?",
      values: {
        amberX: 190,
        amberY: 555,
        cyanX: 66,
        cyanY: 85,
        angle: 90,
        cut: 1,
        select: 1,
        power: 75,
      },
      ramps: {
        amberY: { curve: library["In Out"], to: 85 },
        cyanY: { curve: library["In Out"], to: 555 },
      },
    },
    {
      name: "Glass gauge",
      tip: "Slide the probe down the strip and compare both paths.",
      values: {
        cut: 2,
        amberY: 290,
        cyanY: 525,
        angle: 32,
        inspect: 2,
        sensor: 18,
        select: 0,
        absorb: 1.3,
      },
    },
  ],
  create() {
    const trace = opticalBench();
    const phases = latest((seed: number) => {
      const draw = draws(seed);
      const forBand = (name: Channel) => sensors.map((_, i) => draw(name + i));
      return { amber: forBand("amber"), cyan: forBand("cyan") };
    });
    return {
      pointer: picking(),
      draw(ctx, frame) {
        const { rows, screens } = trace(frame);
        const selected = Math.round(frame.get("sensor")) - 1;
        const mode = frame.get("inspect"),
          exposure = frame.get("exposure") / 100;
        const offsets = phases(frame.seed),
          tracers = frame.get("tracers");
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        for (const row of rows) {
          row.forEach((ray, i) => {
            if (mode === 2 && i !== selected) return;
            const t = ((3 * frame.time) / frame.duration + offsets[ray.lamp.channel][i]!) % 1;
            beam(ctx, ray, i, exposure, tracers && i % 3 === 0 ? t : undefined);
          });
        }
        ctx.globalCompositeOperation = "source-over";
        for (const screen of screens) paintGlass(ctx, screen);
        ctx.globalCompositeOperation = "lighter";
        for (const row of rows) {
          for (const ray of row) {
            if (mode === 2 && ray !== row[selected]) continue;
            for (const p of ray.passes) {
              const loss = p.before - p.after;
              if (loss > 0) glow(ctx, p.from, color[ray.lamp.channel], 17, 0.23 * loss * exposure);
            }
          }
        }
        ctx.globalCompositeOperation = "source-over";
        for (const row of rows) emitter(ctx, row[0]!.lamp);
        strip(ctx, rows, exposure);
        if (mode) inspect(ctx, rows, selected, frame);
        ctx.restore();
        return read(rows, selected);
      },
    };
  },
};
