import {
  amber,
  grid,
  ink,
  line,
  outlines,
  paint as paintPlate,
  point,
  polygon,
  rectangle,
  rigid,
  worldLabel,
  type PlateReading as Reading,
  type Shape,
} from "./plate-painter.js";
import { stockOf, type Variant } from "./stock.js";
type Entry = { label: string; reading: Reading };
type PlateFile = Record<
  Variant,
  { accepted: Reading[]; checkpoints: Record<string, Reading> }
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
  // The deployed module and its recorded inputs come from the same build.
  const response = await fetch(url + new URL(import.meta.url).search);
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
const cyan = "#6ee5ff";
const shapes = {
  ring: outlines(stockOf("ring")),
  offset: outlines(stockOf("offset")),
};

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
  if (scene === "plate") {
    const entry = plateFrames[index]!;
    paintPlate(
      canvas,
      entry.reading,
      variant,
      shapes[variant],
      entry.label === "quiet gap" ? 1 : 0,
    );
    return;
  }
  const ctx = grid(canvas, 6.8, 4.2, 0.5);
  if (!ctx) return;
  if (scene === "joint") paintJoint(ctx, signFrames()[index]!);
  else paintStar(ctx, cometFrames()[index]!, useTrails);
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
document.querySelectorAll<HTMLElement>("main [inert]").forEach((group) => {
  group.inert = false;
});
const initialScene = new URLSearchParams(location.search).get("scene");
if (initialScene === "joint" || initialScene === "star")
  document
    .querySelector<HTMLButtonElement>(`button[data-scene="${initialScene}"]`)!
    .click();
else reset();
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
