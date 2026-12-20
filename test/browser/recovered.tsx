import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { operate, Service } from "../../examples/plugins/service/app.mjs";
import type { Display, Examples, Guide } from "../../site/guide-api";
import { Bar } from "../../site/ui/bar";
import { pageBar } from "../../site/ui/controls";
import { Player } from "../../site/ui/player";
import { responseOf } from "../../src/render/response";
import { WASH_MS } from "../../src/window-app/motion";
import { barHost, handClock, nextFrame, send, until } from "./runner";

type Reading = "Server" | "Boot" | "Tests" | "/health";
const READINGS: readonly Reading[] = ["Server", "Boot", "Tests", "/health"];

// [LAW:verifiable-goals] What a saved edit changed lights on the Qwen bar as
// Chrome paints it, and nothing else does: a broken edit, a partial and a
// full recovery, a regression, a stop and a start each light exactly the
// readings whose outcome moved. A first observation, another probe of the
// same outcome, a restart that changed nothing, a repaint, a remounted bar
// and a page that was hidden replay nothing. Newer
// evidence takes over a change in flight. Under reduced motion nothing
// lights, and every reading still says its counts and opens its control.
export async function recovered(guide: Guide) {
  const examples = (await (await fetch("./examples.json")).json()) as Examples;
  const files = examples.plugins.service!;
  guide.installPlugin("service", files);
  const notices = guide.apply(examples.recipes.qwen, "qwen");
  if (notices.length) throw Error(notices.join("\n"));
  // [LAW:one-source-of-truth] Each outcome is the service's own report on a
  // document, or after its own controls, as the session publishes it. That
  // the session publishes it after a save, an undo, a test run or a restart
  // is the session test's to prove; this phase draws it. One step alone
  // overrides the report, to draw a pair this service never reports.
  const original = files["index.html"]!;
  const repaired = original.replace("/book", "./tickets?seat=4#pay");
  const unnamed = (html: string) => html.replace("<h1>Afterglow</h1>", "");
  const report = (service: Service, overrides: object = {}) =>
    JSON.stringify({ ...service.snapshot(), ...overrides, agent: { busy: false, undo: false, label: "Ready" } });
  const host = barHost();
  const root = createRoot(host);
  const failures: string[] = [];
  const reported = () => {
    if (failures.length) throw Error(failures.join("\n"));
  };
  const player = new Player(guide, () => {}, (message) => void failures.push(message));
  // [LAW:no-ambient-temporal-coupling] A wash is product time, so the phase
  // turns the layer's clock by hand. The layer reads whether its page is
  // shown from the same clock, so the phase hides it there too.
  const hand = handClock();
  let hidden = false;
  const page: Document = Object.create(document, {
    visibilityState: { get: () => (hidden ? "hidden" : "visible") },
  });
  const clock = { ...hand.clock, document: page };
  const turn = (ms: number) => {
    hand.turn(ms);
    reported();
  };
  let drawn: Display | undefined;
  // Publishes the service's report and waits for the guide to draw it.
  const publish = async (data: string, shows: string) => {
    guide.setData("service", data);
    await until(`the bar shows ${shows}`, async () => {
      drawn = await guide.render({ width: 100, rows: 12 });
      if (!drawn.window) throw Error("Expected the WebKit window renderer");
      return text(drawn).includes(shows);
    });
    await show();
  };
  const show = async () => {
    flushSync(() => root.render(<Bar surface={pageBar(drawn!)} player={player} clock={clock} />));
    await nextFrame();
    reported();
  };
  const half = WASH_MS / 2;
  // The light inside each reading's own boxes, and where that light lies.
  const light = () => {
    const bar = host.querySelector<HTMLElement>(".bar")!;
    const layer = bar.querySelector<HTMLCanvasElement>(":scope > canvas:not(.prism-wake)");
    if (!layer) throw Error("The bar mounted no motion layer");
    const points = litPixels(layer);
    return READINGS.map((name) => {
      const boxes = boxesOf(bar, layer, name);
      return { name, boxes, points: points.filter((p) => boxes.some((box) => within(p, box))) };
    });
  };
  const lit = () => light().filter((reading) => reading.points.length).map((reading) => reading.name);
  const expect = (want: readonly Reading[], when: string) => {
    const seen = light();
    const got = seen.filter((reading) => reading.points.length).map((reading) => reading.name);
    if (got.join() === want.join()) return;
    const where = seen.map(({ name, boxes, points }) => {
      const span = (v: number[]) => (v.length ? `${Math.round(Math.min(...v))}–${Math.round(Math.max(...v))}` : "-");
      const at = boxes.map((b) => `${Math.round(b.left)},${Math.round(b.top)}–${Math.round(b.right)},${Math.round(b.bottom)}`).join(" ");
      return `${name} [${at}]: ${points.length} px across x ${span(points.map((p) => p.x))}, y ${span(points.map((p) => p.y))}`;
    });
    throw Error(`${when}: expected ${want.join(", ") || "nothing"} lit, got ${got.join(", ") || "nothing"} on ${text(drawn!)}\n${where.join("\n")}`);
  };
  // Every reading lit by a change has gone dark once the change has played.
  const settle = () => {
    turn(Math.max(WASH_MS, responseOf(["flash", "recoil", "reflection"]).duration) + 1);
    expect([], "Once the change has played");
  };
  try {
    const failing = new Service(original, "");
    await publish(report(failing), "/health 503");
    await document.fonts.ready;
    turn(half);
    expect([], "The bar's first observation");
    failing.probe();
    await publish(report(failing), `${failing.failures}/${failing.probes} failed`);
    turn(half);
    expect([], "Another probe with the same outcome");
    await show();
    turn(half);
    expect([], "A repaint of the same readings");

    // A broken edit that leaves the server running moves only what it broke.
    const nameless = new Service(unnamed(original), "");
    await publish(report(nameless), "1 pass · 3 fail");
    turn(half);
    expect(["Boot", "Tests"], "A save that removed the heading");
    settle();
    // A partial recovery: the link is fixed, the heading still missing, and
    // /health is still failing, so it stays dark.
    const partial = new Service(unnamed(repaired), "");
    await publish(report(partial), "2 pass · 2 fail");
    turn(half);
    expect(["Boot", "Tests"], "A save that fixed only the link");
    settle();
    // A full recovery: /health plays its bound response, which lights its
    // neighbours too, so a lit Server here is the reflection.
    const healthy = new Service(repaired, "");
    await publish(report(healthy), "/health 200");
    turn(48);
    const recovered = lit();
    for (const name of ["Boot", "Tests", "/health"] as const)
      if (!recovered.includes(name)) throw Error(`The full recovery left ${name} dark: ${recovered.join(", ")}`);
    settle();
    healthy.probe();
    await publish(report(healthy), `${healthy.failures}/${healthy.probes} failed`);
    turn(48);
    expect([], "Another healthy probe");
    // A green response beside failing tests: each reading answers only to
    // its own outcome.
    await publish(report(healthy, { passed: 2, failed: 2 }), "2 pass · 2 fail");
    turn(half);
    expect(["Tests"], "Tests failing beside a green /health");
    settle();
    // A regression washes /health back to its failure. The tests already
    // read 2 of 4 failing, so Tests stays dark.
    await publish(report(new Service(original, "")), "/health 503");
    turn(half);
    expect(["Boot", "/health"], "A save that broke the link again");
    // Newer evidence mid-wash plays in full; what it did not change ends on
    // the clock of the change that lit it.
    await publish(report(new Service(unnamed(original), "")), "1 pass · 3 fail");
    turn(half + 1);
    expect(["Boot", "Tests"], "A save landing halfway through the regression's wash");
    settle();
    // The server's own controls: stopping and starting light the process and
    // its health. A restart that changed nothing changes no reading: only
    // the new process's probe count starts again.
    const boot = () => new Service(unnamed(original), "");
    let process = operate(boot(), "stop", boot).service;
    await publish(report(process), "Server stopped");
    turn(half);
    expect(["Server", "/health"], "Stopping the server");
    settle();
    process = operate(process, "start", boot).service;
    await publish(report(process), "Server running");
    turn(half);
    expect(["Server", "/health"], "Starting it again");
    settle();
    process.probe();
    await publish(report(process), `${process.failures}/${process.probes} failed`);
    process = operate(process, "restart", boot).service;
    await publish(report(process), `${process.failures}/${process.probes} failed`);
    turn(half);
    expect([], "A restart on the same document");
    // A server that fails to start lights every reading it changed. Its
    // tests read 1 of 4 passing, as they already did.
    await publish(report(new Service('<!doctype html><link rel="stylesheet" href="poster.css"><body><main><h1>Nothing to click</h1></main></body>', "")), "Server failed");
    turn(half);
    expect(["Server", "Boot", "/health"], "A save that stopped the server");
    settle();

    // A bar mounted again observes afresh.
    flushSync(() => root.render(null));
    await publish(report(new Service(original, "")), "Server running");
    turn(half);
    expect([], "A remounted bar's first observation");
    // A change observed while the page is hidden is not played when it
    // shows again.
    hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    await publish(report(new Service(repaired, "")), "/health 200");
    turn(48);
    expect([], "While the page is hidden");
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    turn(48);
    expect([], "Once the hidden page shows again");

    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    try {
      await publish(report(new Service(unnamed(repaired), "")), "2 pass · 2 fail");
      turn(half);
      expect([], "Under reduced motion");
      const bar = host.querySelector<HTMLElement>(".bar")!;
      for (const [name, shows] of [["Server", "Server running"], ["Boot", "1 warn"], ["Tests", "2 pass · 2 fail"], ["/health", "/health 503"]] as const) {
        const control = spansOf(bar, name).map((span) => span.closest("button")).find(Boolean);
        if (!control || control.disabled || !control.textContent!.includes(shows))
          throw Error(`Under reduced motion, ${name} reads ${control?.textContent ?? "nothing"} ${control?.disabled ? "disabled" : ""}, not an operable ${shows}`);
      }
    } finally {
      await send("Emulation.setEmulatedMedia", { features: [] });
    }
  } finally {
    root.unmount();
    host.remove();
  }
}

const text = (display: Display) => display.lines.flat(2).flatMap((c) => c.runs.map((r) => r.text)).join("");

// Every span of the reading whose label begins with `name`.
function spansOf(bar: HTMLElement, name: Reading) {
  const spans = Array.from(bar.querySelectorAll<HTMLElement>("[data-motion]"));
  const first = spans.find((s) => s.textContent!.includes(name === "Boot" || name === "Tests" ? name + " ·" : name));
  if (!first) throw Error(`${name} was not drawn as a reading`);
  return spans.filter((s) => s.dataset.motion === first.dataset.motion);
}

type Point = { x: number; y: number };
type Box = { left: number; right: number; top: number; bottom: number };
// Half-open, as pixels tile. Readings on adjacent rows meet at a fractional
// edge, and a pixel there is the reading's that holds its centre.
const within = (p: Point, box: Box) => p.x >= box.left && p.x < box.right && p.y >= box.top && p.y < box.bottom;

// A reading's spans, in the light layer's CSS px, measured apart from the
// layer's own boxes so a mistake in how the layer finds them shows here.
function boxesOf(bar: HTMLElement, light: HTMLCanvasElement, name: Reading): Box[] {
  const area = light.getBoundingClientRect();
  return spansOf(bar, name).map((s) => {
    const r = s.getBoundingClientRect();
    return { left: r.left - area.left, right: r.right - area.left, top: r.top - area.top, bottom: r.bottom - area.top };
  });
}

// The centres of the light layer's painted pixels, in CSS px from its corner.
function litPixels(light: HTMLCanvasElement) {
  const { width, height } = light;
  const scale = width / light.getBoundingClientRect().width;
  const pixels = light.getContext("2d")!.getImageData(0, 0, width, height).data;
  const points: Point[] = [];
  for (let i = 3; i < pixels.length; i += 4)
    if (pixels[i]! > 0) points.push({ x: (((i >> 2) % width) + 0.5) / scale, y: (Math.floor((i >> 2) / width) + 0.5) / scale });
  return points;
}
