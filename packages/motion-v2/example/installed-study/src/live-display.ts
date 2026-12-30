import { loadRapier } from "@promptctl/candymotion/rapier";
import { livePlate, type LiveStatus } from "./live.js";
import { outlines, paint } from "./plate-painter.js";
import type { StudyReading } from "./study.js";
import type { Variant } from "./stock.js";

function element<T extends HTMLElement>(id: string, type: { new (): T }) {
  const node = document.getElementById(id);
  if (!(node instanceof type)) throw Error(`missing control ${id}`);
  return node;
}

const screens = element("screens", HTMLDivElement);
const note = element("detached-note", HTMLParagraphElement);
const status = element("sample-status", HTMLParagraphElement);
const tickCount = element("tick", HTMLElement);
const revision = element("revision", HTMLElement);
const nativeSteps = element("native-steps", HTMLElement);
const owed = element("owed", HTMLElement);
const drawCount = element("draws", HTMLElement);
const play = element("play", HTMLButtonElement);
const step = element("step", HTMLButtonElement);
const retry = element("retry", HTMLButtonElement);
const strike = element("strike", HTMLButtonElement);
const rate = element("rate", HTMLSelectElement);
const stock = element("stock", HTMLSelectElement);
const detach = element("detach", HTMLButtonElement);
const second = element("second", HTMLInputElement);
const rapier = await loadRapier();
let variant: Variant = "ring";
let detached = false;
let draws = 0;
let glowUntil = 0;
let views: Array<{ refresh: () => void; close: () => void }> = [];
let app = start();

function controls(next: LiveStatus) {
  tickCount.textContent = String(next.tick);
  revision.textContent = String(next.revision);
  nativeSteps.textContent = String(next.nativeSteps);
  owed.textContent = String(next.backlog);
  play.textContent = next.running ? "Pause" : "Play";
  play.disabled = !!next.failure;
  step.disabled = !!next.failure;
  rate.disabled = !!next.failure;
  strike.disabled = !next.rest;
  retry.hidden = !next.repair;
  retry.textContent =
    next.repair === "pair" ? "Accept and retry" : "Adjust and retry";
  rate.value = next.rate === 1 ? "1" : ".045";
  status.dataset.state = next.failure
    ? "refused"
    : next.rest
      ? "rest"
      : "active";
  status.textContent = next.failure
    ? next.repair === "split"
      ? "The split proposal was refused. The carrier still holds at the accepted tick."
      : next.repair === "pair"
        ? "The particle exchange was refused. Both grains retain their accepted positions."
        : next.failure
    : next.rest
      ? "The marked piece is at rest. Strike it to wake the same body."
      : next.running
        ? "The physical clock is running."
        : "Play or step the physical clock.";
}

function start() {
  return livePlate(
    rapier,
    variant,
    {
      now: () => performance.now(),
      schedule(delay, wake) {
        const id = window.setTimeout(wake, delay);
        return () => window.clearTimeout(id);
      },
    },
    controls,
  );
}

function addView(index: number) {
  const screen = document.createElement("div");
  screen.className = "screen";
  const canvas = document.createElement("canvas");
  canvas.setAttribute("role", "img");
  canvas.setAttribute(
    "aria-label",
    index === 0 ? "Suspended plate" : "Second plate view",
  );
  const stamp = document.createElement("p");
  stamp.className = "stamp";
  screen.append(canvas, stamp);
  screens.append(screen);
  const { life, stock: material } = app.study;
  const shapes = outlines(material);
  const chosen = variant;
  let latest: StudyReading | undefined;
  let drawing: number | undefined;

  function requestPaint() {
    drawing ??= requestAnimationFrame(() => {
      drawing = undefined;
      if (!latest) return;
      const particles = (rows: StudyReading["dust"]) =>
        rows && {
          rows: rows.rows.map((row) => ({ ...row, id: life.find(row.id) })),
        };
      const fade = Math.max(0, (glowUntil - performance.now()) / 760);
      paint(
        canvas,
        {
          ...latest,
          bonds: latest.bonds.map(life.find),
          dust: particles(latest.dust),
          peer: particles(latest.peer),
        },
        chosen,
        shapes,
        fade,
      );
      stamp.textContent = `Tick ${latest.tick} · Rev ${latest.revision}`;
      drawCount.textContent = String(++draws);
      if (fade > 0) requestPaint();
    });
  }

  const stop = app.observe((frame) => {
    latest = frame;
    requestPaint();
  });
  const resized = new ResizeObserver(requestPaint);
  resized.observe(canvas);
  return {
    refresh: requestPaint,
    close() {
      stop.unsubscribe();
      resized.disconnect();
      if (drawing !== undefined) cancelAnimationFrame(drawing);
      screen.remove();
    },
  };
}

function closeViews() {
  for (const view of views) view.close();
  views = [];
}

function configure() {
  note.hidden = !detached;
  detach.textContent = detached ? "Attach views" : "Detach views";
  detach.setAttribute("aria-pressed", String(detached));
  screens.classList.toggle("two", second.checked && !detached);
  const count = detached ? 0 : second.checked ? 2 : 1;
  while (views.length > count) views.pop()?.close();
  while (views.length < count) views.push(addView(views.length));
}

function reset() {
  closeViews();
  app.stop();
  app = start();
  draws = 0;
  drawCount.textContent = "0";
  glowUntil = 0;
  configure();
  controls(app.status());
}

play.onclick = () => app.play(!app.status().running);
step.onclick = () => app.step();
retry.onclick = () => app.retry();
strike.onclick = () => app.strike();
rate.onchange = () => app.setRate(Number(rate.value));
stock.onchange = () => {
  variant = stock.value === "offset" ? "offset" : "ring";
  reset();
};
detach.onclick = () => {
  detached = !detached;
  configure();
};
second.onchange = configure;
element("reset", HTMLButtonElement).onclick = reset;
element("highlight", HTMLButtonElement).onclick = () => {
  glowUntil = performance.now() + 760;
  for (const view of views) view.refresh();
};
window.addEventListener("pagehide", () => {
  closeViews();
  app.stop();
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) reset();
});
configure();
controls(app.status());
document.querySelectorAll<HTMLElement>("main [inert]").forEach((group) => {
  group.inert = false;
});
