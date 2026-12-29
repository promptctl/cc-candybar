import { bounds, evaluate, type Curve } from "./easing";
import { defaultCurve } from "./curve-library";
import { presetGallery } from "./gallery";
import { resetButton } from "./reset";

// [LAW:decomposition] The canvas plots a unit curve. Only the consumer
// knows what a unit means, whether a second, a segment or a distance.
const inset = 56, side = 224;
function plot(canvas: HTMLCanvasElement, curve: Curve, scale: number, handles: boolean) {
  const ctx = canvas.getContext("2d")!;
  const y = (v: number) => 168 + (.5 - v) * scale;
  const x = (v: number) => inset + side * v;
  ctx.setTransform(canvas.width / 336, 0, 0, canvas.height / 336, 0, 0);
  ctx.clearRect(0, 0, 336, 336);
  if (handles) {
    ctx.strokeStyle = "#686573";
    ctx.setLineDash([5, 6]);
    ctx.beginPath();
    for (const level of [0, 1]) {
      ctx.moveTo(14, y(level));
      ctx.lineTo(322, y(level));
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.lineCap = "round";
  ctx.lineWidth = handles ? 4 : 19;
  ctx.strokeStyle = handles ? "#faf9ff" : getComputedStyle(canvas).color;
  ctx.beginPath();
  ctx.moveTo(x(0), y(0));
  if (curve.kind === "cubic")
    ctx.bezierCurveTo(x(curve.x1), y(curve.y1), x(curve.x2), y(curve.y2), x(1), y(1));
  else for (let i = 1; i <= side; i++) ctx.lineTo(x(i / side), y(evaluate(curve, i / side)));
  ctx.stroke();
  if (!handles || curve.kind !== "cubic") return;
  ctx.strokeStyle = ctx.fillStyle = "#ff985f";
  ctx.lineWidth = 3;
  function handle(origin: number, a: number, b: number) {
    ctx.beginPath();
    ctx.moveTo(x(origin), y(origin));
    ctx.lineTo(x(a), y(b));
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x(a), y(b), 8, 0, 2 * Math.PI);
    ctx.fill();
  }
  handle(0, curve.x1, curve.y1);
  handle(1, curve.x2, curve.y2);
}

export function thumbnail(canvas: HTMLCanvasElement, curve: Curve = defaultCurve) {
  plot(canvas, curve, curve.kind === "cubic" ? side : 142, false);
}

type Parameter = keyof typeof bounds;
const fields: Record<Curve["kind"], Parameter[]> = {
  cubic: ["x1", "y1", "x2", "y2"], spring: ["mass", "stiffness", "damping"],
};

export function curveEditor(root: HTMLElement, change: (curve: Curve) => void) {
  const canvas = root.querySelector<HTMLCanvasElement>("#curveGraph")!;
  const controls = root.querySelector<HTMLElement>("#curveParameters")!;
  const kind = root.querySelector<HTMLElement>("#curveKind")!;
  const reset = root.querySelector<HTMLButtonElement>("#curveReset")!;
  const gallery = presetGallery(root, (value) => {
    original = value;
    update(value);
  });

  let original: Curve = defaultCurve;
  let curve: Curve = original;
  let dragging: 1 | 2 | undefined;
  let scale = side;
  function edit(key: Parameter, n: number) {
    update({ ...curve, [key]: n });
  }
  function parameter(key: Parameter) {
    const row = document.createElement("div");
    const name = key.length === 2 ? key : key[0]!.toUpperCase() + key.slice(1);
    const label = document.createElement("label");
    label.textContent = name;
    label.htmlFor = key;
    const range = document.createElement("input"), number = document.createElement("input");
    const [min, max] = bounds[key];
    for (const input of [range, number]) {
      input.type = input === range ? "range" : "number";
      input.min = String(min);
      input.max = String(max);
      input.step = key.length === 2 ? ".001" : ".1";
      input.oninput = () => {
        if (input.validity.valid && input.value) edit(key, input.valueAsNumber);
      };
    }
    number.id = key;
    number.onblur = () => refresh();
    range.setAttribute("aria-label", name + " slider");
    row.append(label, range, number, resetButton(key, name, () => {
      const initial = Number(number.defaultValue);
      if (number.valueAsNumber !== initial) edit(key, initial);
    }));
    return { row, show(value: number) {
      if (curve === original) number.defaultValue = String(value);
      if (document.activeElement !== number) number.value = String(value);
      range.valueAsNumber = value;
      range.style.setProperty("--pct", 100 * (value - min) / (max - min) + "%");
    } };
  }
  const inputs = new Map([...fields.cubic, ...fields.spring].map((key) => [key, parameter(key)]));
  function refresh() {
    if (!dragging) {
      // Leave space to grab overshooting handles, but keep the coordinate
      // system fixed under the pointer until the drag is complete.
      const reach = curve.kind === "spring" ? 1.45 : Math.max(.65, Math.abs(curve.y1 - .5), Math.abs(curve.y2 - .5));
      scale = Math.min(side, 152 / reach);
    }
    plot(canvas, curve, scale, true);
    for (const [k, n] of Object.entries(curve)) {
      if (k !== "kind") inputs.get(k as Parameter)!.show(Number(n));
    }
    canvas.classList.toggle("draggable", curve.kind === "cubic");
  }
  function update(value: Curve, initialize = false) {
    if (initialize || value.kind !== curve.kind) {
      kind.textContent = value.kind === "cubic" ? "Cubic Bézier" : "Spring";
      controls.replaceChildren(...fields[value.kind].map((key) => inputs.get(key)!.row));
    }
    curve = value;
    if (!initialize) gallery.select(curve);
    refresh();
    if (!initialize) change(curve);
  }
  reset.onclick = () => update(original);

  function position(event: PointerEvent) {
    const r = canvas.getBoundingClientRect();
    return { x: (336 * (event.clientX - r.left) / r.width - inset) / side,
      y: .5 - (336 * (event.clientY - r.top) / r.height - 168) / scale };
  }
  canvas.onpointerdown = (event) => {
    if (curve.kind !== "cubic" || !event.isPrimary || event.button !== 0) return;
    const { x, y } = position(event);
    const distance = (a: number, b: number) => Math.hypot((x - a) * side, (y - b) * scale);
    dragging = distance(curve.x1, curve.y1) < distance(curve.x2, curve.y2) ? 1 : 2;
    canvas.setPointerCapture(event.pointerId);
    drag(event);
  };
  function drag(event: PointerEvent) {
    if (!dragging || !canvas.hasPointerCapture(event.pointerId) || curve.kind !== "cubic") return;
    const { x, y } = position(event);
    function clamp(v: number, [min, max]: readonly [number, number]) {
      return Math.round(1000 * Math.min(max, Math.max(min, v))) / 1000;
    }
    update({ ...curve, ["x" + dragging]: clamp(x, bounds.x1), ["y" + dragging]: clamp(y, bounds.y1) });
  }
  canvas.onpointermove = drag;
  canvas.onlostpointercapture = () => { dragging = undefined; refresh(); };

  function show(value?: Curve) {
    original = value ?? defaultCurve;
    update(original, true);
    gallery.open(value);
  }
  return { show, apply() { update(curve); } };
}
