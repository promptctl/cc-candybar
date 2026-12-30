import { loadRapier } from "@promptctl/candymotion/rapier";
import {
  collectorShape,
  parcelCollection,
  type CollectionTrial,
  type StrikePoint,
} from "./rapier-lantern-collection.js";

const trials: Record<CollectionTrial, string> = {
  offset: "Collect at the deadline",
  early: "Collect with time to turn",
  retry: "Refuse the first collection",
  outlet: "Send the parcel to an outlet",
};
const choices = Object.entries(trials) as Array<[CollectionTrial, string]>;
const mint = "#75e5ca";
const brass = "#ffc375";
const format = new Intl.NumberFormat("en", { maximumFractionDigits: 6 });
const amount = (n: number, unit: string) =>
  `${format.format(n === 0 ? 0 : n)} ${unit}`;
type Reading = ReturnType<ReturnType<typeof parcelCollection>["read"]>;

function draw(canvas: HTMLCanvasElement, value: Reading) {
  const { width, height } = canvas.getBoundingClientRect();
  const density = canvas.ownerDocument.defaultView?.devicePixelRatio ?? 1;
  canvas.width = Math.round(width * density);
  canvas.height = Math.round(height * density);
  const ink = canvas.getContext("2d")!;
  ink.scale(density, density);
  const scale = Math.min((width - 24) / 1.05, (height - 38) / 0.84);
  const x = (n: number) => width * 0.52 + n * scale;
  const y = (n: number) => height * 0.58 - n * scale;

  ink.strokeStyle = "#33483d";
  ink.fillStyle = "#b2c8bb";
  ink.font = "11px ui-monospace, monospace";
  ink.textAlign = "center";
  for (let i = -4; i <= 4; ++i) {
    const p = x(i / 10);
    ink.beginPath();
    ink.moveTo(p, 12);
    ink.lineTo(p, height - 28);
    ink.stroke();
    ink.fillText(String(i / 10), p, height - 12);
  }

  function body(pose: Reading["collector"], tint: string) {
    const w = collectorShape.halfWidth * scale;
    const h = collectorShape.halfHeight * scale;
    ink.save();
    ink.translate(x(pose.x), y(pose.y));
    ink.rotate(-pose.angle);
    ink.fillStyle = tint;
    ink.globalAlpha = 0.32;
    ink.fillRect(-w, -h, 2 * w, 2 * h);
    ink.globalAlpha = 1;
    ink.strokeStyle = tint;
    ink.strokeRect(-w, -h, 2 * w, 2 * h);
    ink.restore();
  }
  if (value.parcel) body(value.parcel, mint);
  body(value.collector, brass);

  const { centre, mark } = value;
  ink.strokeStyle = "#abc9bd";
  ink.beginPath();
  ink.moveTo(x(mark.x), y(mark.y));
  ink.lineTo(x(centre.x), y(centre.y));
  ink.stroke();

  ink.fillStyle = brass;
  ink.beginPath();
  ink.arc(x(centre.x), y(centre.y), 5, 0, 2 * Math.PI);
  ink.fill();
  ink.strokeStyle = "#f6f1e7";
  ink.lineWidth = 1.5;
  ink.strokeRect(x(mark.x) - 3, y(mark.y) - 3, 6, 6);
}

async function mount(doc: Document) {
  const loading = doc.querySelector<HTMLElement>("#loading")!;
  const canvas = doc.querySelector("canvas")!;
  const select = doc.querySelector<HTMLSelectElement>("#trial")!;
  const button = (id: string) =>
    doc.querySelector<HTMLButtonElement>("#" + id)!;
  const receive = button("receive");
  const retry = button("retry");
  const reset = button("reset");
  const strikeCentre = button("strike-centre");
  const strikeMark = button("strike-mark");
  const text = (id: string, value: string) => {
    doc.querySelector<HTMLElement>("#" + id)!.textContent = value;
  };
  const fork = await loadRapier();
  select.replaceChildren(
    ...choices.map(([value, label]) => new Option(label, value)),
  );
  const selected = () => choices[select.selectedIndex]![0];
  let run = parcelCollection(fork, selected());
  let view = run.read();
  function paint() {
    const { received, parcel, collector, mass, markSpeed } = view;
    const collected = received?.kind === "collected";
    const exited = received?.kind === "exited";
    text("parcel", parcel ? "Present" : "Retired");
    text("mass", amount(mass.mass, "kg"));
    text("inertia", amount(mass.inertia, "kg·m²"));
    text("speed", amount(collector.vx, "m/s"));
    text("spin", amount(collector.spin, "rad/s"));
    text("stamp", `${view.tick} · ${view.revision}`);
    text("owed", String(view.backlog));
    text(
      "result",
      collected
        ? "Parcel collected"
        : exited
          ? "Parcel sent to outlet"
          : received
            ? "No transfer"
            : "Waiting for the crossing",
    );
    text(
      "time",
      collected || exited ? amount(received.witness.time.value, "ms") : "—",
    );
    text(
      "debit",
      collected || exited ? amount(received.donor.mass, "kg") : "—",
    );
    text(
      "centre",
      `(${format.format(mass.centre.x)}, ${format.format(mass.centre.y)}) m`,
    );
    text(
      "mark-speed",
      `(${format.format(markSpeed.xPerSecond)}, ${format.format(markSpeed.yPerSecond)}) m/s`,
    );
    receive.disabled = !!received || view.canRetry;
    retry.disabled = !view.canRetry;
    strikeCentre.disabled = strikeMark.disabled =
      !collected || view.strikeAt !== undefined;
    draw(canvas, view);
  }

  function report(
    edit:
      | { readonly accepted: true }
      | { readonly accepted: false; readonly cause: string },
    accepted: string,
  ) {
    view = run.read();
    text(
      "status",
      edit.accepted
        ? accepted
        : view.canRetry
          ? "Collection refused. The parcel and collector retain their mass."
          : edit.cause,
    );
    paint();
  }

  function strike(at: StrikePoint) {
    report(run.strike(at), "Impulse delivered.");
  }

  function reload() {
    const prior = run;
    run = parcelCollection(fork, selected());
    prior.dispose();
    view = run.read();
    text("status", "Ready to advance.");
    paint();
  }

  receive.onclick = () => report(run.receive(), "Interval accepted.");
  retry.onclick = () => report(run.retry(), "Owed interval accepted.");
  strikeCentre.onclick = () => strike("centre");
  strikeMark.onclick = () => strike("mark");
  reset.onclick = select.onchange = reload;
  new ResizeObserver(() => draw(canvas, view)).observe(canvas);
  doc.defaultView?.addEventListener("pagehide", (event) => {
    if (!event.persisted) run.dispose();
  });
  text("status", "Ready to advance.");
  paint();
  select.disabled = reset.disabled = false;
  loading.hidden = true;
}

if (typeof document !== "undefined")
  void mount(document).catch((error: unknown) => {
    document.querySelector<HTMLElement>("#loading")!.textContent =
      error instanceof Error
        ? error.message
        : "The collection study could not start.";
  });
