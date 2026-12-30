import { loadRapier } from "@promptctl/candymotion/rapier";
import {
  corridor,
  halfWidth,
  movingPickup,
  type PickupTrial,
} from "./rapier-lantern-pickup.js";

const labels = {
  latch: "Open path",
  blocker: "Fixed wall",
  retry: "Refuse the first latch",
  free: "No latch requested",
} satisfies Record<PickupTrial, string>;
const trials = Object.entries(labels) as Array<[PickupTrial, string]>;
const parcelColour = "#75e5ca";
const pickupColour = "#ffc375";
const format = new Intl.NumberFormat("en", { maximumFractionDigits: 4 });

type Reading = ReturnType<ReturnType<typeof movingPickup>["read"]>;

function draw(canvas: HTMLCanvasElement, reading: Reading, trial: PickupTrial) {
  const { width, height } = canvas.getBoundingClientRect();
  const density = canvas.ownerDocument.defaultView?.devicePixelRatio ?? 1;
  canvas.width = Math.round(width * density);
  canvas.height = Math.round(height * density);
  const ink = canvas.getContext("2d")!;
  ink.scale(density, density);
  const minX = Math.min(-0.82, reading.parcel.x - 0.25);
  const maxX = Math.max(0.78, reading.pickup.x + 0.25, reading.parcel.x + 0.25);
  const scale = (width - 32) / (maxX - minX);
  const x = (n: number) => 16 + (n - minX) * scale;
  const y = (n: number) => height * 0.55 - n * scale;

  ink.font = "11px ui-monospace, monospace";
  ink.textAlign = "center";
  ink.strokeStyle = "#33483d";
  ink.fillStyle = "#b2c8bb";
  const interval = Math.ceil((maxX - minX) / 2) / 5;
  for (let i = Math.ceil(minX / interval); i <= maxX / interval; i++) {
    const column = x(i * interval);
    ink.beginPath();
    ink.moveTo(column, 13);
    ink.lineTo(column, height - 28);
    ink.stroke();
    ink.fillText(format.format(i * interval), column, height - 12);
  }

  if (trial === "blocker") {
    ink.fillStyle = "#8b6577";
    ink.fillRect(
      x(corridor.x - corridor.halfWidth),
      y(corridor.halfHeight),
      2 * corridor.halfWidth * scale,
      2 * corridor.halfHeight * scale,
    );
  }

  if (reading.connection) {
    ink.strokeStyle = "#f4daa9";
    ink.lineWidth = 6;
    ink.beginPath();
    ink.moveTo(x(reading.parcel.x), y(reading.parcel.y));
    ink.lineTo(x(reading.pickup.x), y(reading.pickup.y));
    ink.stroke();
  }

  function body(pose: Reading["parcel"], colour: string, label: string) {
    const size = 2 * halfWidth * scale;
    ink.save();
    ink.translate(x(pose.x), y(pose.y));
    ink.rotate(-pose.angle);
    ink.fillStyle = colour;
    ink.globalAlpha = 0.32;
    ink.fillRect(-size / 2, -size / 2, size, size);
    ink.globalAlpha = 1;
    ink.lineWidth = 1.3;
    ink.strokeStyle = colour;
    ink.strokeRect(-size / 2, -size / 2, size, size);
    ink.font = "650 13px system-ui, sans-serif";
    ink.textBaseline = "middle";
    ink.fillText(label, 0, 0);
    ink.restore();
  }
  body(reading.parcel, parcelColour, "A");
  body(reading.pickup, pickupColour, "B");

  // Filled boxes are the accepted end poses. The marked points are
  // the solved witnesses from earlier in that same interval.
  const hit =
    reading.latest?.tick === reading.tick ? reading.latest.reading : undefined;
  if (hit?.kind === "latched" || hit?.kind === "miss") {
    ink.lineWidth = 2;
    const { atA, atB } = hit.witness;
    for (const [at, colour, radius] of [
      [atA, parcelColour, 6],
      [atB, pickupColour, 3.5],
    ] as const) {
      ink.beginPath();
      ink.arc(x(at.x), y(at.y), radius, 0, 2 * Math.PI);
      ink.strokeStyle = colour;
      ink.stroke();
    }
  }
}

async function mount(doc: Document) {
  const loading = doc.querySelector<HTMLElement>("#loading")!;
  const canvas = doc.querySelector("canvas")!;
  const trial = doc.querySelector<HTMLSelectElement>("#trial")!;
  const button = (id: string) =>
    doc.querySelector<HTMLButtonElement>("#" + id)!;
  const advance = button("advance");
  const release = button("release");
  const retry = button("retry");
  const reset = button("reset");
  const text = (id: string, value: string) => {
    doc.querySelector<HTMLElement>("#" + id)!.textContent = value;
  };
  const withUnit = (n: number, unit: string) => `${format.format(n)} ${unit}`;
  const position = (p: Reading["parcel"]) =>
    `x ${withUnit(p.x, "m")} · ${withUnit(p.vx, "m/s")}`;

  const fork = await loadRapier();
  trial.replaceChildren(
    ...trials.map(([key, label]) => new Option(label, key)),
  );
  const selected = () => trials[trial.selectedIndex]![0];
  let current = movingPickup(fork, selected());
  let reading = current.read();

  function paint() {
    const { parcel, pickup } = reading;
    const latest = reading.latest?.reading;
    text("parcel-reading", position(parcel));
    text("pickup-reading", position(pickup));
    text("stamp", `${reading.tick} · ${reading.revision}`);
    text(
      "steps",
      reading.steps.length
        ? reading.steps.map((ms) => withUnit(ms, "ms")).join(" + ")
        : "—",
    );
    text("transfers", String(reading.transfers));
    text("catches", String(reading.catches));
    text("owed", String(reading.backlog));
    text(
      "forecast",
      current.forecast === undefined ? "—" : withUnit(current.forecast, "ms"),
    );
    text(
      "result",
      latest?.kind === "latched"
        ? "Verified latch"
        : latest?.kind === "miss"
          ? "Forecast missed"
          : latest?.kind === "none"
            ? "No entry in reach"
            : selected() === "free"
              ? "Forecast only"
              : "Awaiting an interval",
    );
    const witness =
      latest?.kind === "latched" || latest?.kind === "miss"
        ? latest.witness
        : undefined;
    text("witness-time", witness ? withUnit(witness.time.value, "ms") : "—");
    text("separation", witness ? withUnit(witness.separation, "m") : "—");
    text(
      "relative",
      witness ? withUnit(witness.relative.xPerSecond, "m/s") : "—",
    );
    text("link", reading.connection ? "Connected" : "Free");
    retry.disabled = !reading.canRetry;
    advance.disabled = reading.canRetry;
    release.disabled = !reading.connection;
    draw(canvas, reading, selected());
  }

  function run(repair: boolean) {
    const report = repair ? current.retry() : current.advance();
    reading = current.read();
    text(
      "status",
      report.accepted
        ? "Interval accepted."
        : reading.canRetry
          ? "Latch refused. The prior poses still hold. Retry with a changed push."
          : report.cause,
    );
    paint();
  }

  function reload() {
    const old = current;
    current = movingPickup(fork, selected());
    old.dispose();
    reading = current.read();
    text("status", "Ready to advance.");
    paint();
  }
  advance.onclick = () => run(false);
  retry.onclick = () => run(true);
  release.onclick = () => {
    const edit = current.release();
    text(
      "status",
      edit.accepted ? "Latch released at the accepted pose." : edit.cause,
    );
    reading = current.read();
    paint();
  };
  reset.onclick = trial.onchange = reload;
  new ResizeObserver(() => draw(canvas, reading, selected())).observe(canvas);
  doc.defaultView?.addEventListener("pagehide", (event) => {
    if (!event.persisted) current.dispose();
  });
  text("status", "Ready to advance.");
  paint();
  trial.disabled = reset.disabled = false;
  loading.hidden = true;
}

if (typeof document !== "undefined")
  void mount(document).catch((error: unknown) => {
    document.querySelector<HTMLElement>("#loading")!.textContent =
      error instanceof Error
        ? error.message
        : "The pickup study could not start.";
  });
