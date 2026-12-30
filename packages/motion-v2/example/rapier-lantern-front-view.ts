import { loadRapier } from "@promptctl/candymotion/rapier";
import { movingFront, type FrontTrial } from "./rapier-lantern-front.js";

const labels = {
  fast: "Fast front · 100 mm/s",
  slow: "Slow front · 50 mm/s",
  "edit-40": "Slow the front at 40 ms",
  "edit-90": "Slow the armed front at 90 ms",
  interrupt: "Break the route at 40 ms",
} satisfies Record<FrontTrial, string>;
const trials = Object.entries(labels) as Array<[FrontTrial, string]>;
const decimal = new Intl.NumberFormat("en", { maximumFractionDigits: 4 });
const units = (value: number, unit: string) =>
  `${decimal.format(value)} ${unit}`;
const atTime = (time: number | undefined) =>
  time === undefined ? "—" : units(time, "ms");

type Reading = ReturnType<ReturnType<typeof movingFront>["read"]>;

function draw(canvas: HTMLCanvasElement, reading: Reading) {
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

  const scale = height * 0.086;
  const left = width * 0.5 - scale / 2;
  const right = left + scale;
  const top = height * 0.13;
  const base = top + 4.5 * scale;
  ink.lineWidth = 5;
  ink.lineCap = "round";
  ink.strokeStyle = "#637668";
  ink.beginPath();
  ink.moveTo(left, top);
  ink.lineTo(left, base);
  if (reading.interrupted) ink.moveTo(right, base);
  else ink.lineTo(right, base);
  ink.lineTo(right, top);
  ink.stroke();

  function part(s: number, length: number) {
    return Math.max(0, Math.min(length, s));
  }
  const distance = reading.progress;
  const x = left + part(distance - 4.5, 1) * scale;
  const y = top + (part(distance, 4.5) - part(distance - 5.5, 4.5)) * scale;
  ink.strokeStyle = "#ffc375";
  ink.fillStyle = "#ffc375";
  ink.beginPath();
  ink.moveTo(left, top);
  ink.lineTo(left, top + part(distance, 4.5) * scale);
  if (distance > 4.5) {
    ink.lineTo(x, base);
    if (distance > 5.5) ink.lineTo(right, y);
  }
  ink.stroke();
  ink.beginPath();
  ink.arc(x, y, 5.5, 0, 2 * Math.PI);
  ink.fill();

  const rail = height * 0.77;
  const extent = Math.max(2.7, reading.support.x + 0.25);
  const place = (n: number) =>
    22 + ((width - 44) * (n + 0.25)) / (extent + 0.25);
  ink.strokeStyle = "#3a5046";
  ink.lineWidth = 2;
  ink.beginPath();
  ink.moveTo(10, rail);
  ink.lineTo(width - 10, rail);
  ink.stroke();
  if (reading.mounted) {
    ink.beginPath();
    ink.strokeStyle = "#ffc375";
    ink.moveTo(place(reading.support.x), rail);
    ink.lineTo(place(reading.stencil.x), rail);
    ink.stroke();
  }
  for (const [position, tint] of [
    [reading.neighbour.x, "#9bb6f6"],
    [reading.support.x, "#75e5ca"],
    [reading.stencil.x, "#ffc375"],
  ] as const) {
    ink.fillStyle = tint;
    ink.beginPath();
    ink.arc(place(position), rail, 5, 0, 2 * Math.PI);
    ink.fill();
  }
  ink.fillStyle = "#f2f5f0";
  ink.fillRect(place(reading.mark.x) - 2, rail - 13, 4, 4);
}

async function mount(doc: Document) {
  const canvas = doc.querySelector("canvas")!;
  const loading = doc.querySelector<HTMLElement>("#loading")!;
  const trial = doc.querySelector<HTMLSelectElement>("#trial")!;
  const veto = doc.querySelector<HTMLInputElement>("#veto")!;
  const button = (id: string) =>
    doc.querySelector<HTMLButtonElement>("#" + id)!;
  const advance = button("advance");
  const next = button("next");
  const retry = button("retry");
  const reset = button("reset");
  const strike = button("strike");
  const set = (id: string, value: string) => {
    doc.querySelector<HTMLElement>("#" + id)!.textContent = value;
  };

  const fork = await loadRapier();
  trial.replaceChildren(
    ...trials.map(([key, label]) => new Option(label, key)),
  );
  const selected = () => trials[trial.selectedIndex]![0];
  let run = movingFront(fork, selected(), veto.checked);
  let reading = run.read();
  function paint() {
    set("time", units(reading.time, "ms"));
    set("rate", reading.rate === undefined ? "—" : units(reading.rate, "mm/s"));
    set("progress", units(reading.progress, "mm"));
    set("deadline", atTime(reading.opening));
    set("opened", atTime(reading.openedAt));
    set("coated", atTime(reading.coatedAt));
    set("pickup", atTime(reading.pickupAt));
    set("owed", String(reading.backlog));
    set("releases", String(reading.releaseCount));
    set("mount", reading.mounted ? "Mounted" : "Free");
    set("other", reading.neighbourMounted ? "Mounted" : "Free");
    set("retained-mark", units(reading.mark.x, "m"));
    set("stencil-velocity", units(reading.markSpeed, "m/s"));
    set("support-velocity", units(reading.support.vx, "m/s"));
    set("revision", String(reading.revision));
    set(
      "result",
      reading.interrupted
        ? "Route interrupted"
        : !reading.mounted
          ? "Stencil released"
          : reading.prepared
            ? "Opening armed"
            : "Front advancing",
    );
    retry.disabled = !reading.canRetry;
    advance.disabled = next.disabled = reading.canRetry;
    strike.disabled = reading.mounted || reading.canRetry;
    draw(canvas, reading);
  }

  function report(
    action: () => ReturnType<typeof run.advance>,
    message: string,
  ) {
    const result = action();
    reading = run.read();
    set(
      "status",
      result.accepted
        ? message
        : reading.canRetry
          ? "Opening refused. The same stencil is still mounted."
          : result.cause,
    );
    paint();
  }

  function reload() {
    const old = run;
    run = movingFront(fork, selected(), veto.checked);
    old.dispose();
    reading = run.read();
    set("status", "Ready to advance.");
    paint();
  }
  advance.onclick = () => report(() => run.advance(), "Interval accepted.");
  next.onclick = () => report(() => run.advance(true), "Time advanced.");
  retry.onclick = () => report(() => run.retry(), "Owed interval accepted.");
  strike.onclick = () =>
    report(() => run.strike(), "Support struck after release.");
  trial.onchange = veto.onchange = reset.onclick = reload;
  new ResizeObserver(() => draw(canvas, reading)).observe(canvas);
  doc.defaultView?.addEventListener("pagehide", (event) => {
    if (!event.persisted) run.dispose();
  });
  set("status", "Ready to advance.");
  paint();
  trial.disabled = veto.disabled = reset.disabled = false;
  loading.hidden = true;
}

if (typeof document !== "undefined")
  void mount(document).catch((error: unknown) => {
    document.querySelector<HTMLElement>("#loading")!.textContent =
      error instanceof Error
        ? error.message
        : "The front study could not start.";
  });
