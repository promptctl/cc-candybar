import {
  firstEncounter,
  type Encounter,
  type TranslatingBox,
} from "@promptctl/candymotion";

interface Point2 {
  readonly x: number;
  readonly y: number;
}

interface Translation {
  readonly x: number;
  readonly vx: number;
  readonly y?: number;
}

interface Trial {
  readonly label: string;
  readonly parcel: Translation;
  readonly pickup?: Translation;
  readonly halfWidth?: number;
  readonly reach?: number;
}

const trials: readonly Trial[] = [
  { label: "Different speeds", parcel: { x: -0.6, vx: 12 } },
  { label: "Slower parcel", parcel: { x: -0.6, vx: 8 } },
  { label: "Same speed", parcel: { x: -0.6, vx: 2 } },
  { label: "Grazing edges", parcel: { x: -0.6, vx: 12, y: 0.2 } },
  { label: "Offset to miss", parcel: { x: -0.6, vx: 12, y: 0.23 } },
  { label: "Overlap at the start", parcel: { x: -0.12, vx: 12 } },
  { label: "Moving apart from contact", parcel: { x: -0.2, vx: -2 } },
  {
    label: "Contact at the deadline",
    parcel: { x: -0.375, vx: 2 },
    pickup: { x: 0, vx: 0 },
    halfWidth: 0.0625,
    reach: 125,
  },
  {
    label: "Horizontally short of contact",
    parcel: { x: -0.3002, vx: 2 },
    pickup: { x: 0, vx: 0 },
    halfWidth: 0.05,
  },
];

const parcel = Symbol("parcel");
const pickup = Symbol("pickup");
const mint = "#75e5ca";
const brass = "#ffc375";

function box<Id extends symbol>(
  id: Id,
  { x, vx, y = 0 }: Translation,
  halfWidth: number,
): TranslatingBox<Id> {
  return {
    id,
    shape: { kind: "box", halfWidth, halfHeight: 0.1 },
    at: { frame: "world", x, y },
    velocity: { frame: "world", xPerSecond: vx, yPerSecond: 0 },
  };
}

function centre(body: TranslatingBox<symbol>, ms: number): Point2 {
  const t = ms / 1000;
  const { x, y } = body.at;
  const { xPerSecond, yPerSecond } = body.velocity;
  return { x: x + xPerSecond * t, y: y + yPerSecond * t };
}

function scene(input: Trial, reversed: boolean) {
  const reach = input.reach ?? 100;
  const half = input.halfWidth ?? 0.1;
  const a = box(parcel, input.parcel, half);
  const b = box(pickup, input.pickup ?? { x: 0, vx: 2 }, half);
  const horizon = { unit: "simulation ms", value: reach } as const;
  const reading: Encounter<symbol, symbol> = reversed
    ? firstEncounter(b, a, horizon)
    : firstEncounter(a, b, horizon);
  const meeting =
    reading.kind === "entry" || reading.kind === "touch" ? reading : undefined;
  return { a, b, reading, meeting, reach };
}
type Sweep = ReturnType<typeof scene>;

function draw(canvas: HTMLCanvasElement, sweep: Sweep, ms: number) {
  const { width, height } = canvas.getBoundingClientRect();
  const density = canvas.ownerDocument.defaultView?.devicePixelRatio ?? 1;
  canvas.width = Math.round(width * density);
  canvas.height = Math.round(height * density);
  const ink = canvas.getContext("2d")!;
  ink.scale(density, density);
  const scale = Math.min((width - 34) / 1.62, (height - 50) / 0.68);
  const x = (n: number) => width / 2 + n * scale;
  const y = (n: number) => height * 0.57 - n * scale;

  ink.font = "11px ui-monospace, monospace";
  ink.textAlign = "center";
  ink.strokeStyle = "#33483d";
  ink.fillStyle = "#b2c8bb";
  for (let i = -3; i <= 3; ++i) {
    const coordinate = i / 5;
    const column = x(coordinate);
    ink.beginPath();
    ink.moveTo(column, 13);
    ink.lineTo(column, height - 28);
    ink.stroke();
    ink.fillText(coordinate.toFixed(1), column, height - 12);
  }

  function paint(body: TranslatingBox<symbol>, label: string, tint: string) {
    const start = centre(body, 0);
    const end = centre(body, sweep.reach);
    const position = centre(body, ms);
    const { halfWidth, halfHeight } = body.shape;
    ink.strokeStyle = tint;
    ink.globalAlpha = 0.48;
    ink.setLineDash([3, 5]);
    ink.beginPath();
    ink.moveTo(x(start.x), y(start.y));
    ink.lineTo(x(end.x), y(end.y));
    ink.stroke();
    ink.setLineDash([]);
    ink.globalAlpha = 0.21;
    for (const ghost of [start, end])
      ink.strokeRect(
        x(ghost.x - halfWidth),
        y(ghost.y + halfHeight),
        2 * halfWidth * scale,
        2 * halfHeight * scale,
      );
    ink.fillStyle = tint;
    ink.globalAlpha = 0.23;
    const left = x(position.x - halfWidth);
    const top = y(position.y + halfHeight);
    ink.fillRect(left, top, 2 * halfWidth * scale, 2 * halfHeight * scale);
    ink.globalAlpha = 1;
    ink.strokeRect(left, top, 2 * halfWidth * scale, 2 * halfHeight * scale);
    ink.font = "650 13px system-ui, sans-serif";
    ink.textBaseline = "middle";
    ink.fillText(label, x(position.x), y(position.y));
  }
  paint(sweep.a, "A", mint);
  paint(sweep.b, "B", brass);

  const hit = sweep.meeting;
  if (hit?.time.value === ms) {
    for (const sample of [hit.a, hit.b]) {
      const onParcel = sample.frame.local === parcel;
      const body = centre(onParcel ? sweep.a : sweep.b, ms);
      ink.beginPath();
      ink.arc(
        x(body.x + sample.x),
        y(body.y + sample.y),
        onParcel ? 5 : 2.5,
        0,
        2 * Math.PI,
      );
      ink.strokeStyle = onParcel ? mint : brass;
      ink.lineWidth = 2;
      ink.stroke();
    }
  }
}

const labels = {
  entry: "First entry",
  touch: "Touch only",
  overlap: "Already overlapping",
  miss: "No meeting in reach",
};
const number = new Intl.NumberFormat("en", { maximumFractionDigits: 4 });
const pair = ({ x, y }: Point2) =>
  `(${number.format(x)}, ${number.format(y)}) m`;

function mount(doc: Document) {
  const canvas = doc.querySelector("canvas")!;
  const loading = doc.querySelector<HTMLElement>("#loading")!;
  const trial = doc.querySelector<HTMLSelectElement>("#trial")!;
  const time = doc.querySelector<HTMLInputElement>("#time")!;
  const start = doc.querySelector<HTMLButtonElement>("#start")!;
  const end = doc.querySelector<HTMLButtonElement>("#end")!;
  const meeting = doc.querySelector<HTMLButtonElement>("#meeting")!;
  const reverse = doc.querySelector<HTMLButtonElement>("#reverse")!;
  const result = doc.querySelector<HTMLElement>("#result")!;
  const hitTime = doc.querySelector<HTMLOutputElement>("#hit-time")!;
  const witnesses = doc.querySelector<HTMLElement>("#witnesses")!;
  const sampleTime = doc.querySelector<HTMLOutputElement>("#sample-time")!;
  const parcelX = doc.querySelector<HTMLOutputElement>("#parcel-x")!;
  const pickupX = doc.querySelector<HTMLOutputElement>("#pickup-x")!;
  const leftWitness = doc.querySelector<HTMLElement>("#parcel-witness")!;
  const rightWitness = doc.querySelector<HTMLElement>("#pickup-witness")!;

  trial.replaceChildren(...trials.map(({ label }) => new Option(label)));
  let reversed = false;
  let sweep = scene(trials[0]!, reversed);

  // The sampler only projects the declared translations. The query is
  // repeated when the chosen motion changes, independent of the diagram.
  function sample(ms: number) {
    time.value = String(ms);
    sampleTime.value = `${number.format(ms)} ms`;
    parcelX.value = `${number.format(centre(sweep.a, ms).x)} m`;
    pickupX.value = `${number.format(centre(sweep.b, ms).x)} m`;
    start.dataset.at = String(ms === 0);
    meeting.dataset.at = String(ms === sweep.meeting?.time.value);
    end.dataset.at = String(ms === sweep.reach);
    draw(canvas, sweep, ms);
  }

  function measure() {
    const selected = sweep.meeting;
    time.max = String(sweep.reach);
    result.textContent = labels[sweep.reading.kind];
    hitTime.value = selected ? `${number.format(selected.time.value)} ms` : "—";
    meeting.disabled = witnesses.hidden = !selected;
    if (selected) {
      const [a, b] =
        selected.a.frame.local === parcel
          ? [selected.a, selected.b]
          : [selected.b, selected.a];
      leftWitness.textContent = pair(a);
      rightWitness.textContent = pair(b);
    }
  }

  trial.onchange = () => {
    sweep = scene(trials[trial.selectedIndex]!, reversed);
    measure();
    sample(0);
  };
  time.oninput = () => sample(time.valueAsNumber);
  start.onclick = () => sample(0);
  end.onclick = () => sample(sweep.reach);
  meeting.onclick = () => {
    if (sweep.meeting) sample(sweep.meeting.time.value);
  };
  reverse.onclick = () => {
    reversed = !reversed;
    reverse.setAttribute("aria-pressed", String(reversed));
    sweep = scene(trials[trial.selectedIndex]!, reversed);
    measure();
    sample(time.valueAsNumber);
  };
  new ResizeObserver(() => draw(canvas, sweep, time.valueAsNumber)).observe(
    canvas,
  );
  measure();
  sample(0);
  for (const control of [trial, time, start, end, reverse])
    control.disabled = false;
  loading.hidden = true;
}

if (typeof document !== "undefined") mount(document);
