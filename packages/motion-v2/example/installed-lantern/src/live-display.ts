import { loadRapier } from "@promptctl/candymotion/rapier";
import { livePress, type PressStatus } from "./live.js";
import { createPress, type PressOptions, type PressScene } from "./study.js";

interface Point {
  readonly x: number;
  readonly y: number;
}

interface Highlight {
  readonly life: string;
  readonly intensity: number;
}

interface RecordedRun {
  readonly label: string;
  readonly frames: readonly PressScene[];
}

const number = new Intl.NumberFormat("en", { maximumFractionDigits: 3 });
const unit = (value: number, suffix: string) =>
  number.format(value) + " " + suffix;
const stamp = ({ tick, revision }: PressScene) =>
  "Tick " + tick + " · Rev " + revision;

function colour(name: string) {
  switch (name.toLowerCase()) {
    case "stencil":
      return "#ffc480";
    case "pickup":
      return "#82e6c7";
    case "collector":
      return "#a6baf1";
    default:
      return "#72948b";
  }
}

function drawPrint(
  ink: CanvasRenderingContext2D,
  scene: PressScene,
  width: number,
  top: number,
) {
  ink.strokeStyle = "#385348";
  ink.lineWidth = 1;
  ink.beginPath();
  ink.moveTo(14, top);
  ink.lineTo(width - 14, top);
  ink.stroke();

  ink.font = "11px system-ui";
  ink.fillStyle = "#bccbc2";
  ink.fillText("Release front", 17, top + 17);
  ink.fillText("Impression", width - 89, top + 17);

  const route = scene.front.routeMm;
  const start = route[0];
  if (start) {
    const xs = route.map(({ x }) => x);
    const ys = route.map(({ y }) => y);
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    const scale = Math.min(
      68 / Math.max(1, Math.max(...xs) - minX),
      21 / Math.max(1, Math.max(...ys) - minY),
    );
    const place = ({ x, y }: Point) => ({
      x: 20 + (x - minX) * scale,
      y: top + 24 + (y - minY) * scale,
    });
    const line = (distance: number, colour: string) => {
      ink.strokeStyle = colour;
      ink.lineWidth = 2.5;
      ink.beginPath();
      let from = start;
      let point = place(from);
      ink.moveTo(point.x, point.y);
      for (const to of route.slice(1)) {
        const length = Math.hypot(to.x - from.x, to.y - from.y);
        if (!length) continue;
        const part = Math.min(distance / length, 1);
        point = place({
          x: from.x + part * (to.x - from.x),
          y: from.y + part * (to.y - from.y),
        });
        ink.lineTo(point.x, point.y);
        if (distance <= length) break;
        distance -= length;
        from = to;
      }
      ink.stroke();
      return point;
    };

    line(Infinity, "#53695d");
    const head = line(scene.front.travelledMm, "#ffc480");
    ink.fillStyle = "#ffc480";
    ink.beginPath();
    ink.arc(head.x, head.y, 3, 0, 2 * Math.PI);
    ink.fill();
  }

  const printX = width - 89;
  const y = top + 27;
  for (const x of [printX, printX + 23, printX + 46]) {
    ink.strokeStyle = "#53695d";
    ink.lineWidth = 1;
    ink.strokeRect(x, y, 19, 17);
  }
  ink.fillStyle = "#82e6c7";
  ink.fillRect(printX + 4, y + 4, 11, 9);
  ink.fillRect(printX + 50, y + 4, 11, 9);
  if (scene.pickup === "caught") ink.fillRect(printX + 27, y + 4, 11, 9);
}

function drawing(canvas: HTMLCanvasElement) {
  const ink = canvas.getContext("2d")!;
  const density = () => canvas.ownerDocument.defaultView?.devicePixelRatio ?? 1;
  return (scene: PressScene, close: boolean, highlight?: Highlight) => {
    const { width, height } = canvas.getBoundingClientRect();
    if (!width || !height) return false;
    const stageHeight = close ? height : height - 52;
    const dpr = density();
    const w = Math.round(width * dpr);
    const h = Math.round(height * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ink.setTransform(dpr, 0, 0, dpr, 0, 0);
    ink.clearRect(0, 0, width, height);

    const bodies = scene.bodies.map((body) => {
      const c = Math.cos(body.angle);
      const s = Math.sin(body.angle);
      return {
        body,
        rings: body.contours.map((ring) =>
          ring.map(({ x, y }) => ({
            x: body.x + c * x - s * y,
            y: body.y + s * x + c * y,
          })),
        ),
      };
    });
    const stencil = bodies.find(
      ({ body }) => body.name.toLowerCase() === "stencil",
    );
    const points =
      close && stencil
        ? stencil.rings.flat()
        : bodies
            .flatMap(({ rings }) => rings.flat())
            .concat(scene.grains, scene.marks);
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const { x, y } of points) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
    const scale = points.length
      ? Math.min(
          Math.max(1, width - 44) / Math.max(maxX - minX, 0.08),
          Math.max(1, stageHeight - 45) / Math.max(maxY - minY, 0.08),
        )
      : 1;
    const centre = points.length
      ? { x: (minX + maxX) * 0.5, y: (minY + maxY) * 0.5 }
      : { x: 0, y: 0 };
    const place = ({ x, y }: Point): Point => ({
      x: width * 0.5 + (x - centre.x) * scale,
      y: stageHeight * 0.48 - (y - centre.y) * scale,
    });

    ink.save();
    ink.beginPath();
    ink.rect(0, 0, width, stageHeight);
    ink.clip();

    // A reference line at a fixed physical height helps separate motion from the camera fit.
    const level = place({ x: centre.x, y: 0 }).y;
    ink.strokeStyle = "#385348";
    ink.lineWidth = 1;
    ink.setLineDash([3, 6]);
    ink.beginPath();
    ink.moveTo(12, level);
    ink.lineTo(width - 12, level);
    ink.stroke();
    ink.setLineDash([]);

    for (const part of bodies) {
      const tint = colour(part.body.name);
      ink.beginPath();
      for (const ring of part.rings) {
        const start = ring[0];
        if (!start) continue;
        const first = place(start);
        ink.moveTo(first.x, first.y);
        for (const point of ring.slice(1)) {
          const { x, y } = place(point);
          ink.lineTo(x, y);
        }
        ink.closePath();
      }
      ink.fillStyle = tint + "64";
      ink.strokeStyle = tint;
      ink.lineWidth = 1.5;
      ink.fill("evenodd");
      ink.stroke();
    }

    ink.fillStyle = "#ffc480";
    for (const grain of scene.grains) {
      const { x, y } = place(grain);
      ink.beginPath();
      ink.arc(x, y, 2.8, 0, 2 * Math.PI);
      ink.fill();
    }
    ink.fillStyle = "#f2f5f0";
    for (const mark of scene.marks) {
      const { x, y } = place(mark);
      ink.fillRect(x - 2, y - 2, 4, 4);
    }

    const target =
      highlight && scene.bodies.find(({ life }) => life === highlight.life);
    if (highlight && target) {
      const { x, y } = place(target);
      ink.save();
      ink.globalAlpha = highlight.intensity;
      ink.strokeStyle = "#ffc480";
      ink.lineWidth = 2;
      ink.beginPath();
      ink.arc(x, y, 21 + 18 * (1 - highlight.intensity), 0, 2 * Math.PI);
      ink.stroke();
      ink.restore();
    }

    ink.restore();
    if (!close) drawPrint(ink, scene, width, stageHeight);
    return true;
  };
}

type Transport = ReturnType<typeof livePress>;

function attach(
  clock: Transport,
  canvas: HTMLCanvasElement,
  label: HTMLElement,
  close: boolean,
  painted: () => void,
) {
  const view = canvas.ownerDocument.defaultView!;
  const draw = drawing(canvas);
  let scene = clock.read();
  let halo: Highlight | undefined;
  let animation: number | undefined;
  function paint() {
    if (draw(scene, close, halo)) {
      label.textContent = stamp(scene);
      painted();
    }
  }
  const stop = clock.observe((accepted) => {
    scene = accepted;
    paint();
  });
  const size = new ResizeObserver(paint);
  size.observe(canvas);
  return {
    highlight() {
      const life = scene.strikeTarget;
      if (!life) return;
      if (animation !== undefined) view.cancelAnimationFrame(animation);
      const start = view.performance.now();
      const fade = (at: number) => {
        const intensity = Math.max(0, 1 - (at - start) / 650);
        halo = intensity > 0 ? { life, intensity } : undefined;
        paint();
        animation = halo ? view.requestAnimationFrame(fade) : undefined;
      };
      animation = view.requestAnimationFrame(fade);
    },
    dispose() {
      stop();
      size.disconnect();
      if (animation !== undefined) view.cancelAnimationFrame(animation);
    },
  };
}

function byId<T extends HTMLElement>(doc: Document, id: string): T {
  return doc.getElementById(id) as T;
}

function say(doc: Document, id: string, value: string) {
  const node = byId(doc, id);
  if (node.textContent !== value) node.textContent = value;
}

function comparisons(doc: Document) {
  const panel = byId<HTMLDetailsElement>(doc, "comparison");
  const controls = byId<HTMLFieldSetElement>(doc, "compare-controls");
  const selector = byId<HTMLSelectElement>(doc, "recording");
  const sample = byId<HTMLInputElement>(doc, "sample");
  const canvas = byId<HTMLCanvasElement>(doc, "recorded");
  const draw = drawing(canvas);
  let recordings: readonly RecordedRun[] | undefined;

  function paint() {
    if (!panel.open) return;
    const record = recordings?.[selector.selectedIndex];
    const scene = record?.frames[sample.valueAsNumber];
    if (!scene || !record) return;
    draw(scene, false);
    say(doc, "recorded-stamp", stamp(scene));
    const outcome =
      scene.pickup === "waiting" ? "Pickup pending" : "Pickup " + scene.pickup;
    say(
      doc,
      "compare-status",
      "Sample " +
        (sample.valueAsNumber + 1) +
        " of " +
        record.frames.length +
        " · " +
        outcome +
        " · Collector " +
        unit(scene.collectorMassKg, "kg"),
    );
  }

  function select() {
    const record = recordings?.[selector.selectedIndex];
    if (!record) return;
    sample.max = String(record.frames.length - 1);
    sample.value = sample.max;
    paint();
  }
  selector.onchange = select;
  sample.oninput = paint;
  new ResizeObserver(paint).observe(canvas);

  let loading = false;
  async function showRecording() {
    if (!panel.open || loading) return;
    if (recordings) {
      paint();
      return;
    }
    loading = true;
    say(doc, "compare-status", "Loading the accepted press runs…");
    try {
      const source = new URL(panel.dataset.source!, doc.baseURI);
      const version = new URL(import.meta.url).searchParams.get("v");
      if (version) source.searchParams.set("v", version);
      const response = await fetch(source);
      if (!response.ok) throw Error("Failed to load comparisons");
      const loaded: RecordedRun[] = await response.json();
      if (!loaded.length || loaded.some((record) => !record.frames.length))
        throw Error("Missing accepted press samples");
      recordings = loaded;
      selector.replaceChildren(
        ...recordings.map(({ label }) => new Option(label)),
      );
      controls.disabled = false;
      select();
    } catch {
      say(
        doc,
        "compare-status",
        "The recorded runs could not be loaded. Close and open to retry.",
      );
    } finally {
      loading = false;
    }
  }

  panel.ontoggle = () => void showRecording();
  void showRecording();
}

async function mount(doc: Document) {
  const parent = doc.defaultView!;
  const fork = await loadRapier();
  const controls = byId<HTMLFieldSetElement>(doc, "controls");
  const stock = byId<HTMLSelectElement>(doc, "stock");
  const front = byId<HTMLSelectElement>(doc, "front");
  const rate = byId<HTMLSelectElement>(doc, "rate");
  const veto = byId<HTMLInputElement>(doc, "veto");
  const button = (id: string) => byId<HTMLButtonElement>(doc, id);
  const play = button("play");
  const next = button("next");
  const retry = button("retry");
  const strike = button("strike");
  const attached = button("attached");
  const second = button("second");
  const highlight = button("highlight");
  const overview = byId(doc, "overview");
  const detailView = byId(doc, "detail-view");
  const detached = byId(doc, "detached");

  const stocks: readonly PressOptions["stock"][] = ["original", "offset"];
  const fronts: readonly PressOptions["front"][] = ["fast", "slow", "edited"];
  const host = {
    now: () => parent.performance.now(),
    schedule(delay: number, run: () => void) {
      const timer = parent.setTimeout(run, delay);
      return () => parent.clearTimeout(timer);
    },
  };
  const open = () =>
    livePress(
      createPress(fork, {
        stock: stocks[stock.selectedIndex] ?? "original",
        front: fronts[front.selectedIndex] ?? "fast",
        refuseFirstPickup: veto.checked,
      }),
      host,
    );

  let run = open();
  let show = true;
  let showClose = false;
  let views: ReturnType<typeof attach>[] = [];
  let paints = 0;
  let playing = false;
  let stopStatus: (() => void) | undefined;

  function painted() {
    say(doc, "paints", String(++paints));
  }

  function bindViews() {
    for (const view of views) view.dispose();
    views = [];
    overview.hidden = !show;
    detailView.hidden = !show || !showClose;
    detached.hidden = show;
    attached.textContent = show ? "Detach views" : "Attach views";
    attached.setAttribute("aria-pressed", String(show));
    second.textContent = showClose ? "Remove close-up" : "Add close-up";
    second.setAttribute("aria-pressed", String(showClose));
    highlight.disabled = !show || !run.read().strikeTarget;
    if (show) {
      views.push(
        attach(run, byId(doc, "press"), byId(doc, "stamp"), false, painted),
      );
      if (showClose)
        views.push(
          attach(
            run,
            byId(doc, "detail"),
            byId(doc, "detail-stamp"),
            true,
            painted,
          ),
        );
    }
  }

  function readings(status: PressStatus) {
    const scene = run.read();
    const transport = status.playback;
    const blocked = transport.kind === "refused";
    playing = transport.kind === "running";
    play.textContent = playing ? "Pause" : "Play";
    play.disabled = rate.disabled = blocked;
    strike.disabled = blocked || status.hasWake || !scene.strikeTarget;
    highlight.disabled = !show || !scene.strikeTarget;
    next.disabled = blocked || playing || !status.hasWake;
    retry.disabled = !blocked;
    rate.value = String(status.rate);
    say(
      doc,
      "status",
      transport.kind === "refused"
        ? transport.reason
        : !status.hasWake
          ? "Press settled."
          : playing
            ? "Press running."
            : "Press paused.",
    );
    say(doc, "tick", String(scene.tick));
    say(doc, "debt", String(status.backlog));
    say(doc, "native", String(scene.nativeSteps));
    say(
      doc,
      "release",
      scene.front.openedMs !== undefined
        ? "Open at " + unit(scene.front.openedMs, "ms")
        : scene.front.dueMs !== undefined
          ? "Due at " + unit(scene.front.dueMs, "ms")
          : "Held",
    );
    say(
      doc,
      "pickup",
      scene.pickup === "caught"
        ? "Caught · print complete"
        : scene.pickup === "missed"
          ? "Missed · print gap"
          : "Waiting",
    );
    say(
      doc,
      "encounter",
      scene.witnessMs === undefined ? "—" : unit(scene.witnessMs, "ms"),
    );
    say(doc, "collector", unit(scene.collectorMassKg, "kg"));
    say(doc, "damage", number.format(scene.damage));
    say(doc, "grains", String(scene.grains.length));
  }

  function bindRun() {
    stopStatus = run.onStatus(readings);
    bindViews();
  }

  function reset() {
    const speed = Number(rate.value);
    stopStatus?.();
    run.dispose();
    run = open();
    if (speed !== 1) run.setRate(speed);
    bindRun();
  }

  play.onclick = () => (playing ? run.pause() : run.play());
  next.onclick = () => run.nextEvent();
  retry.onclick = () => run.retry();
  strike.onclick = () => run.strike();
  attached.onclick = () => {
    show = !show;
    bindViews();
  };
  second.onclick = () => {
    showClose = !showClose;
    bindViews();
  };
  highlight.onclick = () => {
    for (const view of views) view.highlight();
  };
  rate.onchange = () => run.setRate(Number(rate.value));
  stock.onchange =
    front.onchange =
    veto.onchange =
    button("reset").onclick =
      reset;
  parent.addEventListener("pagehide", (event) => {
    if (event.persisted) return;
    for (const view of views) view.dispose();
    stopStatus?.();
    run.dispose();
  });
  bindRun();
  comparisons(doc);
  controls.disabled = false;
}

void mount(document).catch(() => {
  say(
    document,
    "status",
    "The press could not start. Reload the page to try again.",
  );
});
