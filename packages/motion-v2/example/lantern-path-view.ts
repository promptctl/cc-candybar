import { polyline, type PathSample } from "@promptctl/candymotion";

const frame = Symbol("laid-out rail");
const begin = Symbol("Start");
const bend = Symbol("Corner");
const duplicate = Symbol("Duplicate knot");
const finish = Symbol("End");
const start = { id: begin, at: { frame, x: 0, y: 0 } } as const;
const corner = { id: bend, at: { frame, x: 2, y: 0 } } as const;
const end = { id: finish, at: { frame, x: 2, y: 1 } } as const;
const design = [start, corner, end] as const;

type Sample = PathSample<typeof frame>;
const format = new Intl.NumberFormat("en", { maximumFractionDigits: 6 });

function draw(canvas: HTMLCanvasElement, sample: Sample | undefined) {
  const { width, height } = canvas.getBoundingClientRect();
  const density = canvas.ownerDocument.defaultView?.devicePixelRatio ?? 1;
  const pixelsX = Math.round(width * density);
  const pixelsY = Math.round(height * density);
  if (canvas.width !== pixelsX || canvas.height !== pixelsY) {
    canvas.width = pixelsX;
    canvas.height = pixelsY;
  }
  const ink = canvas.getContext("2d")!;
  ink.setTransform(density, 0, 0, density, 0, 0);
  ink.clearRect(0, 0, width, height);

  const scale = Math.min((width - 72) / 2.6, (height - 72) / 1.55);
  const projectX = (v: number) => width / 2 + (v - 1) * scale;
  const projectY = (v: number) => height * 0.62 - (v - 0.25) * scale;
  ink.strokeStyle = "#374a42";
  ink.fillStyle = "#b9c7bc";
  ink.textAlign = "center";
  ink.font = "11px ui-monospace, monospace";
  for (const x of [0, 0.5, 1, 1.5, 2]) {
    const column = projectX(x);
    ink.beginPath();
    ink.moveTo(column, 12);
    ink.lineTo(column, height - 22);
    ink.stroke();
    ink.fillText(format.format(x), column, height - 7);
  }

  ink.strokeStyle = "#75e5ca";
  ink.lineWidth = 3.5;
  ink.lineJoin = "round";
  ink.beginPath();
  ink.moveTo(projectX(start.at.x), projectY(start.at.y));
  for (const { at } of [corner, end])
    ink.lineTo(projectX(at.x), projectY(at.y));
  ink.stroke();

  ink.fillStyle = "#b0efd9";
  for (const { id, at } of design) {
    ink.beginPath();
    ink.arc(projectX(at.x), projectY(at.y), 3, 0, 2 * Math.PI);
    ink.fill();
    ink.fillText(
      id.description!,
      projectX(at.x),
      projectY(at.y) + (at.y ? -13 : 24),
    );
  }

  if (sample) {
    const [dx, dy] = sample.tangent;
    const x = projectX(sample.at.x);
    const y = projectY(sample.at.y);
    const arm = 23;
    const stopX = x + arm * dx;
    const stopY = y - arm * dy;
    ink.strokeStyle = "#ffc375";
    ink.fillStyle = "#ffc375";
    ink.lineWidth = 2;
    ink.beginPath();
    ink.moveTo(x, y);
    ink.lineTo(stopX, stopY);
    ink.lineTo(stopX - 7 * dx - 4 * dy, stopY + 7 * dy - 4 * dx);
    ink.moveTo(stopX, stopY);
    ink.lineTo(stopX - 7 * dx + 4 * dy, stopY + 7 * dy + 4 * dx);
    ink.stroke();
    ink.beginPath();
    ink.arc(x, y, 5, 0, 2 * Math.PI);
    ink.fill();
  }
}

function mount(doc: Document) {
  const canvas = doc.querySelector("canvas")!;
  const loading = doc.querySelector<HTMLElement>("#loading")!;
  const along = doc.querySelector<HTMLInputElement>("#distance")!;
  const repeat = doc.querySelector<HTMLInputElement>("#duplicate")!;
  const scale = doc.querySelector<HTMLSelectElement>("#scale")!;
  const byId = (id: string) => doc.querySelector<HTMLElement>("#" + id)!;
  const presets = Array.from(
    doc.querySelectorAll<HTMLButtonElement>("[data-distance]"),
  );
  let sample: Sample | undefined;

  function chosenPath() {
    const knots = repeat.checked
      ? [start, corner, { ...corner, id: duplicate }, end]
      : design;
    return polyline(frame, knots, Number(scale.value));
  }
  let path = chosenPath();

  function update() {
    const value = along.valueAsNumber;
    byId("length").textContent = `${format.format(path.length.value)} m`;
    try {
      sample = path.sample({ unit: "m", value });
      along.removeAttribute("aria-invalid");
      byId("position").textContent =
        `(${format.format(sample.at.x)}, ${format.format(sample.at.y)})`;
      byId("tangent").textContent =
        `(${sample.tangent.map((component) => format.format(component)).join(", ")})`;
      byId("span").textContent =
        `${sample.span.from.description} → ${sample.span.to.description}`;
      byId("status").textContent = "Point and bearing measured.";
    } catch (error) {
      if (!(error instanceof RangeError) && !(error instanceof TypeError))
        throw error;
      sample = undefined;
      along.setAttribute("aria-invalid", "true");
      byId("position").textContent =
        byId("tangent").textContent =
        byId("span").textContent =
          "—";
      byId("status").textContent =
        `Enter a distance from 0 to ${format.format(path.length.value)} m.`;
    }
    draw(canvas, sample);
  }

  function remeasure() {
    path = chosenPath();
    update();
  }
  along.oninput = update;
  repeat.onchange = scale.onchange = remeasure;
  for (const button of presets) {
    button.onclick = () => {
      const distance = button.dataset.distance!;
      along.value =
        distance === "end"
          ? String(path.length.value)
          : distance === "corner"
            ? String(2 * Number(scale.value))
            : distance;
      update();
    };
  }
  new ResizeObserver(() => draw(canvas, sample)).observe(canvas);
  update();
  for (const control of [along, repeat, scale, ...presets])
    control.disabled = false;
  loading.hidden = true;
}

if (typeof document !== "undefined") mount(document);
