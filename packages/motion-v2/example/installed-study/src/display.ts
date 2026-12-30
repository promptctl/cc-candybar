import type { StudyReading } from "./study.js";
import type { Variant } from "./stock.js";

type Shape = readonly (readonly (readonly [number, number])[])[];
type Bodies = { carrier: Shape; hinge: Shape; marked: Shape; cut: number };
type Role = { role: string; life: number };
type Inventory = {
  rows: readonly { id: Role; x: number; y: number; vx: number; vy: number }[];
};
type Reading = Omit<StudyReading, "bonds" | "dust" | "peer"> & {
  bonds: readonly Role[];
  dust?: Inventory;
  peer?: Inventory;
};
type Entry = { label: string; reading: Reading };
type PlateFile = Record<
  Variant,
  { scenes: Bodies; accepted: Reading[]; checkpoints: Record<string, Reading> }
>;
type Sign = { tick: number; carriage: Rigid; sign: Rigid; relative: number };
type Comets = { tick: number; cyan: Rigid; amber: Rigid };
type Rigid = {
  x: number;
  y: number;
  angle: number;
  vx: number;
  vy: number;
  sleeping: boolean;
};
type Joint = {
  kind: "fasten" | "pin";
  samples: Sign[];
  moving: [Rigid, Rigid];
  peakGap: number;
  release: { released: [Rigid, Rigid] };
};
type Controls = Record<"fixed" | "pin", Joint> & {
  star: { previous: [Rigid, Rigid]; loaded: [Rigid, Rigid]; paths: Comets[] };
};
type Scene = "plate" | "joint" | "star";

function element<T extends HTMLElement>(id: string, type: { new (): T }) {
  const node = document.getElementById(id);
  if (!(node instanceof type)) throw new Error(`Missing element ${id}`);
  return node;
}
const status = element("sample-status", HTMLParagraphElement);
const canvases = [
  element("main-sample", HTMLCanvasElement),
  element("second-sample", HTMLCanvasElement),
] as const;
const position = element("position", HTMLInputElement);
const display = element("screens", HTMLDivElement);
const play = element("play", HTMLButtonElement);
const rate = element("rate", HTMLSelectElement);
const facts = element("facts", HTMLDListElement);
const stamp = element("frame-stamp", HTMLParagraphElement);
const twoViews = element("second", HTMLInputElement);
const detachedButton = element("detach", HTMLButtonElement);
const landmarks = element("landmarks", HTMLDivElement);
const getJSON = async <T>(url: string): Promise<T> => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load ${url}`);
  return response.json() as Promise<T>;
};
const [plates, controls] = await Promise.all([
  getJSON<PlateFile>("../evidence/display.json"),
  getJSON<Controls>("../evidence/rigid-controls.json"),
]).catch((error) => {
  status.textContent = String(error);
  throw error;
});
let scene: Scene = "plate",
  variant: Variant = "ring",
  joint: keyof Pick<Controls, "fixed" | "pin"> = "pin";
let index = 0,
  playing = false,
  detached = false,
  last = 0,
  overrun = 0;
let plateFrames: Entry[] = [];
const ink = "#a5f0dd",
  amber = "#ffbb76",
  cyan = "#6ee5ff";

const keyFrames = [
  "initial",
  "upper bridge failed",
  "refused prefix",
  "accepted split",
  "zero flight birth",
  "first flight",
  "after separate release",
  "field crossing",
  "collection",
  "first rest",
  "quiet gap",
  "wake first interval",
  "second rest",
] as const;
const captions: Record<string, string> = {
  initial:
    "The pin carries one marked plate. Two material bridges join its halves.",
  "upper bridge failed":
    "The upper jack passed 10 N. The lower bridge carries the original plate and its mark.",
  "refused prefix":
    "A downstream reader refused the proposed split. The accepted reading still shows one carrier.",
  "accepted split":
    "Zero elapsed time pays the owed tick. The bearing holds the left piece. The right piece carries the mark.",
  "zero flight birth":
    "A grain inherits the current solved mark’s point velocity plus its launch speed. Its elapsed flight is zero.",
  "first flight":
    "The donated grain and the original transit grain advance together after the emitter is withdrawn.",
  "after separate release":
    "The hinge piece leaves the bearing with the pose and velocity it had at the boundary.",
  "field crossing":
    "The dust grain crosses the finite acceleration region and continues at its exit speed.",
  collection: "Both populations reach the authored collection trays.",
  "first rest":
    "The surviving pieces are asleep on the floor. Contact facts remain readable.",
  "quiet gap":
    "The clock accounts for one hour of simulation time while the view highlights the sleeping piece.",
  "wake first interval":
    "A strike wakes the same marked piece. This is its first affected 10 ms interval.",
  "second rest": "The marked piece has settled again.",
};
const labels: Record<string, string> = {
  initial: "Start",
  "upper bridge failed": "Upper bridge",
  "refused prefix": "Refusal",
  "accepted split": "Retry",
  "zero flight birth": "Birth",
  "first flight": "Flight",
  "after separate release": "Release",
  "field crossing": "Field exit",
  collection: "Trays",
  "first rest": "Rest",
  "quiet gap": "Quiet gap",
  "wake first interval": "Wake",
  "second rest": "Rest again",
};

function buildPlateFrames() {
  const data = plates[variant],
    labelsByStamp = new Map<string, string>();
  const byStamp = new Map<string, Reading>();
  const stampKey = (f: Reading) => `${f.tick}/${f.revision}`;
  for (const f of data.accepted) byStamp.set(stampKey(f), f);
  for (const label of keyFrames) {
    const frame =
      label === "field crossing"
        ? data.accepted.find((f) => f.tick === data.checkpoints[label]?.tick)
        : data.checkpoints[label];
    if (frame) {
      const key = stampKey(frame);
      labelsByStamp.set(key, label);
      byStamp.set(key, frame);
    }
  }
  plateFrames = [...byStamp.entries()]
    .map(([key, reading]) => ({ label: labelsByStamp.get(key) ?? "", reading }))
    .sort(
      (a, b) =>
        a.reading.tick - b.reading.tick ||
        a.reading.revision - b.reading.revision,
    );
}

function point(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  fill: string,
) {
  ctx.beginPath();
  ctx.arc(x, y, size, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
}
function line(
  ctx: CanvasRenderingContext2D,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  color: string,
  thickness = 0.022,
) {
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(bx, by);
  ctx.strokeStyle = color;
  ctx.lineWidth = thickness;
  ctx.stroke();
}
function polygon(
  ctx: CanvasRenderingContext2D,
  shape: Shape,
  fill: string,
  edge: string,
) {
  ctx.beginPath();
  for (const loop of shape) {
    if (!loop.length) continue;
    ctx.moveTo(...loop[0]!);
    for (const pt of loop.slice(1)) ctx.lineTo(...pt);
    ctx.closePath();
  }
  ctx.fillStyle = fill;
  ctx.fill("evenodd");
  ctx.strokeStyle = edge;
  ctx.lineWidth = 0.032;
  ctx.stroke();
}
function rectangle(hw: number, hh: number): Shape {
  return [
    [
      [-hw, -hh],
      [hw, -hh],
      [hw, hh],
      [-hw, hh],
    ],
  ];
}
function rigid(
  ctx: CanvasRenderingContext2D,
  pose: Rigid | undefined,
  shape: Shape,
  fill: string,
  edge: string,
) {
  if (!pose) return;
  ctx.save();
  ctx.translate(pose.x, pose.y);
  ctx.rotate(pose.angle);
  polygon(ctx, shape, fill, edge);
  ctx.restore();
}
function sector(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  reach: number,
  half: number,
  color: string,
  rim: string,
) {
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.arc(x, y, reach, angle - half, angle + half);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = rim;
  ctx.setLineDash([0.075, 0.06]);
  ctx.lineWidth = 0.022;
  ctx.stroke();
  ctx.setLineDash([]);
}
function worldLabel(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  color: string,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(1, -1);
  ctx.font = "600 .16px ui-monospace, monospace";
  ctx.fillStyle = color;
  ctx.fillText(text, 0, 0);
  ctx.restore();
}
function paintPlate(
  ctx: CanvasRenderingContext2D,
  frame: Reading,
  label: string,
) {
  const shapes = plates[variant].scenes;
  const light = frame.lamp;
  sector(
    ctx,
    light.at.x,
    light.at.y,
    Math.atan2(light.forward[1], light.forward[0]),
    2.2,
    Math.acos(0.9),
    "#efbd5730",
    "#edbc65c0",
  );
  point(ctx, light.at.x, light.at.y, 0.065, "#fff3b3");
  if (frame.dust) {
    sector(ctx, -0.5, 5.5, 0, 1.5, Math.acos(0.9), "#2eb39927", "#6db6a8ad");
    if (variant === "offset") {
      ctx.strokeStyle = "#a8e4d6ac";
      ctx.lineWidth = 0.02;
      ctx.strokeRect(-0.25, 5.25, 0.95, 0.5);
    }
    worldLabel(
      ctx,
      -0.55,
      6.26,
      variant === "ring" ? "FINITE FAN" : "FAN / CHANNEL FIELD",
      ink,
    );
  }
  rigid(ctx, frame.carrier, shapes.carrier, "#517d83", "#afd5d0");
  rigid(ctx, frame.left, shapes.hinge, "#517d83", "#afd5d0");
  rigid(ctx, frame.right, shapes.marked, "#a36548", amber);
  rigid(ctx, frame.bracket, rectangle(0.16, 0.16), "#7d8b8e", "#b9d1d0");
  rigid(ctx, frame.roller, rectangle(0.2, 0.2), "#bd8f5b", "#f1c893");
  line(ctx, -10, 0, 10, 0, "#a7bfbd", 0.04);
  for (let x = -10; x <= 10; x += 0.24)
    line(ctx, x, -0.16, x + 0.14, 0, "#4c666b", 0.019);
  const carrier = frame.carrier;
  if (carrier) {
    ctx.save();
    ctx.translate(carrier.x, carrier.y);
    ctx.rotate(carrier.angle);
    for (const bridge of frame.bonds) {
      const y = bridge.role === "bridge upper" ? 1.52 : -1.52;
      line(ctx, shapes.cut - 0.24, y, shapes.cut + 0.24, y, amber, 0.075);
    }
    ctx.restore();
  }
  if (frame.pin && frame.bracket)
    point(ctx, frame.bracket.x, frame.bracket.y - 0.17, 0.085, amber);
  point(ctx, frame.mark.x, frame.mark.y, 0.09, ink);
  ctx.beginPath();
  ctx.arc(
    frame.mark.x,
    frame.mark.y,
    label === "quiet gap" ? 0.33 : 0.17,
    0,
    7,
  );
  ctx.strokeStyle = label === "quiet gap" ? amber : ink;
  ctx.lineWidth = 0.03;
  ctx.stroke();
  for (const pop of [frame.dust, frame.peer]) {
    if (!pop) continue;
    for (const row of pop.rows) {
      const color = pop === frame.dust ? ink : amber;
      point(
        ctx,
        row.x,
        row.y,
        row.id.role === "marked grain" ? 0.115 : 0.073,
        color,
      );
      if (row.id.role === "marked grain")
        line(
          ctx,
          row.x,
          row.y,
          row.x + 0.35 * row.vx,
          row.y + 0.35 * row.vy,
          color,
        );
    }
  }
  worldLabel(ctx, -3.44, 0.24, "SUPPORT", "#c3d6d4");
}
function signFrames(): Sign[] {
  const run = controls[joint];
  const [a, b] = run.moving,
    [c, d] = run.release.released;
  return [
    { tick: 5, carriage: a, sign: b, relative: b.angle - a.angle },
    ...run.samples,
    { tick: 15, carriage: c, sign: d, relative: d.angle - c.angle },
  ];
}
function paintJoint(ctx: CanvasRenderingContext2D, frame: Sign) {
  rigid(ctx, frame.carriage, rectangle(0.5, 0.5), "#54777f", "#b2d6d7");
  rigid(ctx, frame.sign, rectangle(0.5, 0.5), "#a1674b", amber);
  ctx.save();
  ctx.translate(frame.carriage.x, frame.carriage.y);
  ctx.rotate(frame.carriage.angle);
  line(ctx, -0.4, -0.32, 0.4, -0.32, "#314b54", 0.065);
  if (index > 0 && index < signFrames().length - 1)
    point(ctx, 0.55, 0.55, 0.095, ink);
  ctx.restore();
  ctx.save();
  ctx.translate(frame.sign.x, frame.sign.y);
  ctx.rotate(frame.sign.angle);
  worldLabel(ctx, -0.32, -0.04, "ORBIT", "#ffe3be");
  ctx.restore();
  worldLabel(ctx, -1.62, -1.22, "LIVE CARRIAGE", "#b2d6d7");
}
const starShape: Shape = [
  Array.from({ length: 10 }, (_, i) => {
    const radius = i % 2 === 0 ? 1.04 : 0.45;
    const angle = Math.PI / 2 + (i * Math.PI) / 5;
    return [radius * Math.cos(angle), radius * Math.sin(angle)] as const;
  }),
];
function cometFrames(): Comets[] {
  const {
    previous: [a, b],
    loaded: [c, d],
    paths,
  } = controls.star;
  return [
    { tick: 1, cyan: a, amber: b },
    { tick: 2, cyan: c, amber: d },
    ...paths,
  ];
}
function paintStar(
  ctx: CanvasRenderingContext2D,
  frame: Comets,
  useTrails: boolean,
) {
  for (const [key, color, fill, side] of [
    ["cyan", cyan, "#1f576d", -1],
    ["amber", amber, "#774635", 1],
  ] as const) {
    const pose = frame[key];
    if (useTrails && index > 2) {
      const path = cometFrames().slice(Math.max(1, index - 15), index + 1);
      for (let i = 1; i < path.length; i++) {
        const a = path[i - 1]![key],
          b = path[i]![key];
        ctx.globalAlpha = (i / path.length) * 0.7;
        line(ctx, a.x, a.y, b.x, b.y, color, 0.12);
        point(ctx, a.x, a.y, 0.045, color);
      }
      ctx.globalAlpha = 1;
    }
    ctx.save();
    ctx.translate(pose.x - side * 0.53, pose.y);
    ctx.beginPath();
    ctx.rect(side < 0 ? -1.12 : 0, -1.12, 1.12, 2.24);
    ctx.clip();
    ctx.shadowColor = color;
    ctx.shadowBlur = 13;
    polygon(ctx, starShape, fill, color);
    ctx.restore();
  }
  if (index === 0) line(ctx, 0, -0.4, 0, 1.0, ink);
  if (index === 1) {
    point(ctx, frame.cyan.x + 0.53, 0.12, 0.1, "#fff6d5");
    worldLabel(ctx, -0.73, -1.19, "12 N · NAMED SEAM", amber);
  }
}
function paint(canvas: HTMLCanvasElement, useTrails: boolean) {
  const ctx = canvas.getContext("2d");
  if (!ctx || canvas.clientWidth === 0) return;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth,
    h = canvas.clientHeight;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = "#0d1c23";
  ctx.fillRect(0, 0, w, h);
  const plate = scene === "plate";
  const scale = Math.min(w / (plate ? 10 : 6.8), h / (plate ? 8.2 : 4.2));
  ctx.translate(w * 0.49, h * (plate ? 0.91 : 0.5));
  ctx.scale(scale, -scale);
  for (let x = -18; x <= 18; x++)
    line(ctx, x * 0.5, -10, x * 0.5, 10, "#243941", 0.01);
  for (let y = -18; y <= 18; y++)
    line(ctx, -10, y * 0.5, 10, y * 0.5, "#243941", 0.01);
  if (scene === "plate") {
    const entry = plateFrames[index]!;
    paintPlate(ctx, entry.reading, entry.label);
  } else if (scene === "joint") {
    paintJoint(ctx, signFrames()[index]!);
  } else {
    paintStar(ctx, cometFrames()[index]!, useTrails);
  }
  canvas.dataset.tick = stamp.dataset.tick;
  canvas.dataset.revision = stamp.dataset.revision;
}
function factsOf(items: readonly (readonly [string, string])[]) {
  facts.replaceChildren(
    ...items.map(([label, value]) => {
      const entry = document.createElement("div");
      const dt = document.createElement("dt"),
        dd = document.createElement("dd");
      dt.textContent = label;
      dd.textContent = value;
      entry.append(dt, dd);
      return entry;
    }),
  );
}
function render() {
  let tick: number;
  let revision = "";
  if (scene === "plate") {
    const { reading: frame, label } = plateFrames[index]!;
    tick = frame.tick;
    revision = String(frame.revision);
    status.textContent =
      captions[label] ?? "Accepted physical state from the installed run.";
    factsOf([
      ["Live bridges", String(frame.bonds.length)],
      ["Bearing", frame.pin ? "engaged" : "released"],
      [
        "Marked point",
        `${frame.mark.x.toFixed(3)}, ${frame.mark.y.toFixed(3)} m`,
      ],
      [
        "Grains in flight",
        String((frame.dust?.rows.length ?? 0) + (frame.peer?.rows.length ?? 0)),
      ],
      ["Native steps", String(frame.native.advances)],
    ]);
  } else if (scene === "joint") {
    const frame = signFrames()[index]!;
    tick = frame.tick;
    status.textContent =
      index === 0
        ? "The carriage and sign are already moving before the live attachment."
        : index === signFrames().length - 1
          ? "The release preserves both bodies’ instantaneous motion."
          : joint === "pin"
            ? "The local anchors travel together as the sign turns independently."
            : "The fixed mount keeps the same relative orientation.";
    factsOf([
      ["Relative angle", `${frame.relative.toFixed(4)} rad`],
      [
        "Maximum anchor gap",
        `${(controls[joint].peakGap * 1e6).toFixed(2)} µm`,
      ],
      ["Carriage velocity X", `${frame.carriage.vx.toFixed(3)} m/s`],
    ]);
  } else {
    const frame = cometFrames()[index]!;
    tick = frame.tick;
    status.textContent =
      index === 0
        ? "Two halves are joined along the named seam."
        : index === 1
          ? "The joined solve gives both halves the same motion. The named seam opens at this tick."
          : "Two separate impulses send the halves along independent paths.";
    factsOf([
      ["Cyan velocity X", `${frame.cyan.vx.toFixed(2)} m/s`],
      ["Amber velocity X", `${frame.amber.vx.toFixed(2)} m/s`],
      ["Neon seam", index === 0 ? "joined at start" : "open"],
    ]);
  }
  stamp.dataset.tick = String(tick);
  stamp.dataset.revision = revision;
  stamp.textContent = `TICK ${tick}${revision ? `  /  REV ${revision}` : ""}`;
  position.value = String(index);
  position.setAttribute("aria-valuetext", stamp.textContent);
  if (detached) return;
  paint(canvases[0], element("trails-main", HTMLInputElement).checked);
  if (twoViews.checked)
    paint(canvases[1], element("trails-second", HTMLInputElement).checked);
}
function seek(next: number) {
  index = Math.max(0, Math.min(Number(position.max), next));
  render();
}
function togglePlay(value: boolean) {
  playing = value;
  play.textContent = value ? "Pause" : "Play";
  play.setAttribute(
    "aria-label",
    value ? "Pause accepted readings" : "Play accepted readings",
  );
  last = 0;
  overrun = 0;
}
function reset() {
  togglePlay(false);
  index = 0;
  document.title = `CandyMotion · ${scene}`;
  element("scene-title", HTMLHeadingElement).textContent = {
    plate: "Suspended plate",
    joint: "Moving sign",
    star: "Neon star",
  }[scene];
  element("variants", HTMLFieldSetElement).hidden = scene !== "plate";
  element("joints", HTMLFieldSetElement).hidden = scene !== "joint";
  element("trails", HTMLDivElement).hidden = scene !== "star";
  position.max = String(
    (scene === "plate"
      ? plateFrames.length
      : scene === "joint"
        ? signFrames().length
        : cometFrames().length) - 1,
  );
  const links =
    scene === "plate"
      ? keyFrames.map(
          (key) =>
            [
              labels[key]!,
              plateFrames.findIndex((f) => f.label === key),
            ] as const,
        )
      : scene === "joint"
        ? ([
            ["Before join", 0],
            ["Loaded mount", 7],
            ["Release", Number(position.max)],
          ] as const)
        : ([
            ["Joined", 0],
            ["Seam failure", 1],
            ["Departures", 2],
            ["Comets", Number(position.max)],
          ] as const);
  landmarks.replaceChildren(
    ...links.map(([label, target]) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.addEventListener("click", () => {
        togglePlay(false);
        seek(target);
      });
      return button;
    }),
  );
  seek(0);
}
function buttons(attribute: string, choose: (choice: string) => void) {
  const controls = Array.from(
    document.querySelectorAll<HTMLButtonElement>(`button[data-${attribute}]`),
  );
  for (const button of controls)
    button.addEventListener("click", () => {
      for (const other of controls)
        other.setAttribute("aria-pressed", String(other === button));
      choose(button.getAttribute(`data-${attribute}`) ?? "");
      reset();
    });
}
function toggleViews() {
  display.hidden = detached;
  element("secondary", HTMLDivElement).hidden = !twoViews.checked;
  display.classList.toggle("two", twoViews.checked);
  element("detached-note", HTMLParagraphElement).hidden = !detached;
  detachedButton.textContent = detached ? "Return views" : "Detach views";
  detachedButton.setAttribute("aria-pressed", String(detached));
  render();
}
buttons("scene", (value) => {
  scene = value as Scene;
});
buttons("variant", (value) => {
  variant = value as Variant;
  buildPlateFrames();
});
buttons("joint", (value) => {
  joint = value as typeof joint;
});
play.addEventListener("click", () => togglePlay(!playing));
element("step", HTMLButtonElement).addEventListener("click", () => {
  togglePlay(false);
  seek(index + 1);
});
position.addEventListener("input", () => {
  togglePlay(false);
  seek(Number(position.value));
});
detachedButton.addEventListener("click", () => {
  detached = !detached;
  toggleViews();
});
twoViews.addEventListener("change", toggleViews);
for (const id of ["trails-main", "trails-second"])
  element(id, HTMLInputElement).addEventListener("change", render);
new ResizeObserver(render).observe(display);
buildPlateFrames();
reset();
function animate(now: number) {
  if (playing) {
    if (last) overrun += (now - last) * Number(rate.value);
    if (overrun >= 10) {
      const amount = Math.floor(overrun / 10);
      overrun -= amount * 10;
      seek(index + amount);
      if (index >= Number(position.max)) togglePlay(false);
    }
    last = now;
  }
  requestAnimationFrame(animate);
}
requestAnimationFrame(animate);
