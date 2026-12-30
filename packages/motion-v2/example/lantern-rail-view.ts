import { closedPolyline } from "@promptctl/candymotion";

const frame = Symbol("register rail");
const seam = { id: Symbol("Seam"), at: { frame, x: 2, y: 0 } } as const;
const corners = [
  { id: Symbol("Lower right"), at: { frame, x: 4, y: 0 } },
  { id: Symbol("Upper right"), at: { frame, x: 4, y: 3 } },
  { id: Symbol("Upper left"), at: { frame, x: 0, y: 3 } },
  { id: Symbol("Lower left"), at: { frame, x: 0, y: 0 } },
] as const;

function rail(reverse: boolean) {
  return closedPolyline(frame, [
    seam,
    ...(reverse ? corners.slice().reverse() : corners),
  ]);
}
type Reading = ReturnType<ReturnType<typeof rail>["sample"]>;
const decimal = new Intl.NumberFormat("en", { maximumFractionDigits: 6 });
const n = (value: number) => decimal.format(value === 0 ? 0 : value);
const pair = (x: number, y: number) => `(${n(x)}, ${n(y)})`;

function stamp({ at, left }: Reading) {
  const metres = 0.2;
  return { x: at.x + metres * left[0], y: at.y + metres * left[1] };
}

function draw(canvas: HTMLCanvasElement, reading: Reading | undefined) {
  const { width, height } = canvas.getBoundingClientRect();
  const density = canvas.ownerDocument.defaultView?.devicePixelRatio ?? 1;
  const px = Math.round(width * density);
  const py = Math.round(height * density);
  if (canvas.width !== px || canvas.height !== py) {
    canvas.width = px;
    canvas.height = py;
  }
  const ink = canvas.getContext("2d")!;
  ink.setTransform(density, 0, 0, density, 0, 0);
  ink.clearRect(0, 0, width, height);
  const scale = Math.min((width - 45) / 4.6, (height - 50) / 3.65);
  const x = (u: number) => width * 0.5 + (u - 2) * scale;
  const y = (v: number) => height * 0.5 - (v - 1.5) * scale;

  ink.strokeStyle = "#3a5347";
  ink.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    ink.beginPath();
    ink.moveTo(x(i), y(-0.18));
    ink.lineTo(x(i), y(3.18));
    ink.stroke();
  }
  ink.strokeStyle = "#75e5ca";
  ink.lineWidth = 2.5;
  ink.strokeRect(x(0), y(3), scale * 4, scale * 3);
  ink.fillStyle = "#eaf2ed";
  ink.fillRect(x(seam.at.x) - 2, y(seam.at.y) - 2, 4, 4);
  ink.font = "12px ui-monospace, monospace";
  ink.textAlign = "center";
  ink.fillText("Seam", x(seam.at.x), y(seam.at.y) + 21);

  if (reading) {
    const { at, tangent, left } = reading;
    const mark = stamp(reading);
    ink.beginPath();
    ink.moveTo(x(at.x - tangent[0] * 0.17), y(at.y - tangent[1] * 0.17));
    ink.lineTo(x(at.x + tangent[0] * 0.17), y(at.y + tangent[1] * 0.17));
    ink.lineTo(
      x(at.x + tangent[0] * 0.07 + left[0] * 0.07),
      y(at.y + tangent[1] * 0.07 + left[1] * 0.07),
    );
    ink.moveTo(x(at.x + tangent[0] * 0.17), y(at.y + tangent[1] * 0.17));
    ink.lineTo(
      x(at.x + tangent[0] * 0.07 - left[0] * 0.07),
      y(at.y + tangent[1] * 0.07 - left[1] * 0.07),
    );
    ink.strokeStyle = "#ffc375";
    ink.stroke();
    ink.beginPath();
    ink.moveTo(x(at.x), y(at.y));
    ink.lineTo(x(mark.x), y(mark.y));
    ink.strokeStyle = "#eaf2ed";
    ink.stroke();
    ink.fillStyle = "#ffc375";
    ink.fillRect(x(mark.x) - 3.5, y(mark.y) - 3.5, 7, 7);
  }
}

function mount(doc: Document) {
  const canvas = doc.querySelector("canvas")!;
  const loading = doc.querySelector<HTMLElement>("#loading")!;
  const distance = doc.querySelector<HTMLInputElement>("#distance")!;
  const reverse = doc.querySelector<HTMLButtonElement>("#reverse")!;
  const presets = Array.from(
    doc.querySelectorAll<HTMLButtonElement>("[data-distance]"),
  );
  const set = (id: string, text: string) => {
    doc.querySelector<HTMLElement>("#" + id)!.textContent = text;
  };
  let reversed = false;
  let path = rail(reversed);
  let reading: Reading | undefined;
  function sample() {
    set("length", `${n(path.length.value)} m`);
    try {
      reading = path.sample({ unit: "m", value: distance.valueAsNumber });
      const mark = stamp(reading);
      set("position", pair(reading.at.x, reading.at.y) + " m");
      set("forward", pair(...reading.tangent));
      set("left", pair(...reading.left));
      set("stamp-point", pair(mark.x, mark.y) + " m");
      set(
        "source",
        `${reading.span.from.description} → ${reading.span.to.description}`,
      );
      set("status", "");
      distance.removeAttribute("aria-invalid");
    } catch (error) {
      if (!(error instanceof RangeError) && !(error instanceof TypeError))
        throw error;
      reading = undefined;
      for (const id of ["position", "forward", "left", "stamp-point", "source"])
        set(id, "—");
      distance.setAttribute("aria-invalid", "true");
      set("status", "Enter a finite distance.");
    }
    draw(canvas, reading);
  }
  distance.oninput = sample;
  reverse.onclick = () => {
    reversed = !reversed;
    reverse.setAttribute("aria-pressed", String(reversed));
    path = rail(reversed);
    sample();
  };
  for (const button of presets) {
    button.onclick = () => {
      distance.value = button.dataset.distance!;
      sample();
    };
  }
  new ResizeObserver(() => draw(canvas, reading)).observe(canvas);
  sample();
  for (const control of [distance, reverse, ...presets])
    control.disabled = false;
  loading.hidden = true;
}

if (typeof document !== "undefined") mount(document);
