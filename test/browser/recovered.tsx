import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { operate, Service } from "../../examples/plugins/service/app.mjs";
import type { Display, Examples, Guide } from "../../site/guide-api";
import { Bar } from "../../site/ui/bar";
import { pageBar } from "../../site/ui/controls";
import { Player } from "../../site/ui/player";
import { responseMs } from "../../src/render/response";
import { WASH_MS } from "../../src/window-app/motion";
import { barHost, handClock, litPixels, motionLayerOf, nextFrame, send, shownOf, until, within, type Box } from "./runner";

// Each reading by the label a visitor reads it by.
const LABELS = { Server: "Server", Boot: "Boot ·", Tests: "Tests ·", "/health": "/health" } as const;
type Reading = keyof typeof LABELS;
const READINGS = Object.keys(LABELS) as Reading[];

// [LAW:verifiable-goals] What a saved edit changed lights on the Qwen bar as
// Chrome paints it, and nothing else on the bar does: a broken edit, a
// partial and a full recovery, a regression, a stop and a start each light
// exactly the readings whose outcome moved. A first observation, another
// probe of the same outcome, a restart that changed nothing, a repaint, a
// remounted bar and a page that was hidden replay nothing. Newer evidence
// takes over a wash or a landing in flight. Under reduced motion nothing
// lights, and every reading still says its counts and opens its control.
export async function recovered(guide: Guide) {
  const examples = (await (await fetch("./examples.json")).json()) as Examples;
  const files = examples.plugins.service;
  guide.installPlugin("service", files);
  const notices = guide.apply(examples.recipes.qwen, "qwen");
  if (notices.length) throw Error(notices.join("\n"));
  // [LAW:one-source-of-truth] Every outcome is the service's own report on a
  // document, or after its own controls, as the session publishes it. That
  // the session publishes it after a save, an undo, a test run or a restart
  // is the session test's to prove; this phase draws it.
  const original = files["index.html"]!;
  // [LAW:no-silent-failure] An edit that no longer matches the document
  // would leave it as it was, and the phase would wait on a bar that never
  // changes.
  const edit = (html: string, from: string, to: string) => {
    if (!html.includes(from)) throw Error(`The service's index.html no longer holds ${from}`);
    return html.replace(from, to);
  };
  const repaired = edit(original, "/book", "./tickets?seat=4#pay");
  const unnamed = (html: string) => edit(html, "<h1>Afterglow</h1>", "");
  const host = barHost();
  const root = createRoot(host);
  const failures: string[] = [];
  const reported = () => {
    if (failures.length) throw Error(failures.join("\n"));
  };
  const player = new Player(guide, () => {}, (message) => void failures.push(message));
  // [LAW:no-ambient-temporal-coupling] A wash is product time, so the phase
  // turns the layer's clock by hand.
  const hand = handClock();
  const clock = hand.clock;
  // The page's own player, listening once a step hides the tab.
  let unlisten = () => {};
  const hide = (hidden: boolean) => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
    document.dispatchEvent(new Event("visibilitychange"));
  };
  const turn = (ms: number) => {
    hand.turn(ms);
    reported();
  };
  let drawn: Display | undefined;
  const show = async () => {
    flushSync(() => root.render(<Bar surface={pageBar(drawn!)} player={player} clock={clock} />));
    await nextFrame();
    reported();
  };
  // The service's report, as an idle session publishes it.
  const report = (service: Service) =>
    guide.setData("service", JSON.stringify({ ...service.snapshot(), agent: { busy: false, undo: false, label: "Ready" } }));
  // Waits for the guide to draw what the bar `shows`, and shows it.
  const draw = async (shows: string) => {
    await until(`the bar shows ${shows}`, async () => {
      drawn = await guide.render({ width: 100, rows: 12 });
      if (!drawn.window) throw Error("Expected the WebKit window renderer");
      return shownOf(drawn).includes(shows);
    });
    await show();
  };
  const publish = async (service: Service, shows: string) => {
    report(service);
    await draw(shows);
  };
  const half = WASH_MS / 2;
  // A landing's recoil peaks halfway through its shift, while its flash is
  // still bright.
  const peak = responseMs.shift / 2;
  const bar = () => host.querySelector<HTMLElement>(".bar")!;
  // Every reading on the bar whose own boxes hold light, and the light
  // outside them all. A clip whose edge falls inside a pixel paints that
  // pixel, so light is elsewhere only where its pixel touches no reading's
  // box. The layer draws up to one of its pixels toward its corner from where
  // Chrome shows its canvas (candybar-browser-motion-5qef.wyz), so a box
  // reaches one pixel further that way.
  const light = () => {
    const layer = motionLayerOf(bar());
    const { points, pixel } = litPixels(layer);
    const readings = readingsOf(bar(), layer).map(({ name, boxes }) => ({
      name,
      boxes,
      points: points.filter((p) => boxes.some((box) => within(p, box))),
    }));
    const touches = (box: Box) => ({
      left: box.left - 1.5 * pixel.w,
      right: box.right + pixel.w / 2,
      top: box.top - 1.5 * pixel.h,
      bottom: box.bottom + pixel.h / 2,
    });
    const elsewhere = points.filter((p) => !readings.some(({ boxes }) => boxes.some((box) => within(p, touches(box)))));
    return { readings, elsewhere, lit: readings.filter((reading) => reading.points.length).map((reading) => reading.name) };
  };
  const expectLit = (want: readonly Reading[], when: string) => {
    const { readings, elsewhere, lit } = light();
    if ([...lit].sort().join() === [...want].sort().join() && !elsewhere.length) return;
    const span = (v: number[]) => (v.length ? `${Math.round(Math.min(...v))}–${Math.round(Math.max(...v))}` : "-");
    const where = readings.map(({ name, boxes, points }) => {
      const at = boxes.map((b) => `${Math.round(b.left)},${Math.round(b.top)}–${Math.round(b.right)},${Math.round(b.bottom)}`).join(" ");
      return `${name} [${at}]: ${points.length} px across x ${span(points.map((p) => p.x))}, y ${span(points.map((p) => p.y))}`;
    });
    where.push(`Elsewhere: ${elsewhere.length} px across x ${span(elsewhere.map((p) => p.x))}, y ${span(elsewhere.map((p) => p.y))}`);
    throw Error(`${when}: expected ${want.join(", ") || "nothing"} lit, got ${lit.join(", ") || "nothing"} on ${shownOf(drawn!)}\n${where.join("\n")}`);
  };
  // Every reading lit by a change has gone dark once the longest change the
  // bar plays has played.
  const settle = () => {
    turn(Math.max(WASH_MS, responseMs.light, responseMs.shift));
    expectLit([], "Once the change has played");
  };
  const healthTop = () => Math.min(...spansOf(bar(), "/health").map((span) => span.getBoundingClientRect().top));
  try {
    const failing = new Service(original, "");
    await publish(failing, "/health 503");
    await document.fonts.ready;
    turn(half);
    expectLit([], "The bar's first observation");
    failing.probe();
    await publish(failing, `${failing.failures}/${failing.probes} failed`);
    turn(half);
    expectLit([], "Another probe with the same outcome");
    await show();
    turn(half);
    expectLit([], "A repaint of the same readings");

    // A broken edit that leaves the server running moves only what it broke.
    await publish(new Service(unnamed(original), ""), "1 pass · 3 fail");
    turn(half);
    expectLit(["Boot", "Tests"], "A save that removed the heading");
    settle();
    // A partial recovery: the link is fixed and the tests move, while the
    // heading is still missing and /health still fails, so it stays dark.
    const partial = () => new Service(unnamed(repaired), "");
    await publish(partial(), "2 pass · 2 fail");
    turn(half);
    expectLit(["Boot", "Tests"], "A save that fixed only the link");
    settle();
    // A full recovery lands on /health with its bound response. A landing's
    // light is a halo around each reading it reaches, fading with distance,
    // not a wash masked to the reading, so here the phase asks only that
    // what changed is lit and /health recoils.
    const resting = healthTop();
    await publish(new Service(repaired, ""), "/health 200");
    turn(peak);
    const landed = light().lit;
    for (const name of ["Boot", "Tests", "/health"] as const)
      if (!landed.includes(name)) throw Error(`The full recovery left ${name} dark: ${landed.join(", ")}`);
    if (healthTop() === resting) throw Error("The full recovery's landing left /health on its line");
    // A save that reverts the repair at the landing's peak takes over from
    // it: /health is back on its line at once, and only the save's own
    // changes light, with none of the landing's reflection.
    await publish(partial(), "2 pass · 2 fail");
    turn(1);
    if (healthTop() !== resting) throw Error("A save at the landing's peak left /health displaced by the landing");
    turn(half);
    expectLit(["Boot", "Tests", "/health"], "A save that reverts the repair at the landing's peak");
    settle();
    // The recovery again, then another healthy probe, which replays nothing.
    const healthy = new Service(repaired, "");
    await publish(healthy, "/health 200");
    settle();
    healthy.probe();
    await publish(healthy, `${healthy.failures}/${healthy.probes} failed`);
    turn(peak);
    expectLit([], "Another healthy probe");
    // A regression from the healthy service: the save that broke the link
    // again moves its boot warning, its tests and /health together.
    await publish(new Service(original, ""), "/health 503");
    turn(half);
    expectLit(["Boot", "Tests", "/health"], "A save that broke the link again");
    // Newer evidence mid-wash plays in full; what it did not change ends on
    // the clock of the change that lit it.
    await publish(new Service(unnamed(original), ""), "1 pass · 3 fail");
    turn(half + 1);
    expectLit(["Boot", "Tests"], "A save landing halfway through the regression's wash");
    settle();
    // The server's own controls: stopping and starting light the process and
    // its health. A restart that changed nothing changes no reading: only
    // the new process's probe count starts again.
    const boot = () => new Service(unnamed(original), "");
    let server = operate(boot(), "stop", boot).service;
    await publish(server, "Server stopped");
    turn(half);
    expectLit(["Server", "/health"], "Stopping the server");
    settle();
    server = operate(server, "start", boot).service;
    await publish(server, "Server running");
    turn(half);
    expectLit(["Server", "/health"], "Starting it again");
    settle();
    server.probe();
    await publish(server, `${server.failures}/${server.probes} failed`);
    server = operate(server, "restart", boot).service;
    await publish(server, `${server.failures}/${server.probes} failed`);
    turn(half);
    expectLit([], "A restart on the same document");
    // A server that fails to start lights every reading it changed. Its
    // tests read 1 of 4 passing, as they already did.
    await publish(new Service('<!doctype html><link rel="stylesheet" href="poster.css"><body><main><h1>Nothing to click</h1></main></body>', ""), "Server failed");
    turn(half);
    expectLit(["Server", "Boot", "/health"], "A save that stopped the server");
    settle();

    // A bar mounted again observes afresh.
    flushSync(() => root.render(null));
    await publish(new Service(original, ""), "Server running");
    turn(half);
    expectLit([], "A remounted bar's first observation");
    // A tab hidden as the browser reports one, through the page's own
    // player: hiding ends the display's lifetime and holds every draw until
    // the visitor returns. A recovery saved meanwhile is the returning bar's
    // first observation, not a change it replays. The player listens to the
    // end: stopping it ends the display's lifetime too, and the next change
    // would be a first observation, whatever it should have shown.
    unlisten = player.listen();
    hide(true);
    report(new Service(repaired, ""));
    hide(false);
    await draw("/health 200");
    turn(peak);
    expectLit([], "A tab shown again after a recovery it missed");

    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    try {
      await publish(partial(), "2 pass · 2 fail");
      turn(half);
      expectLit([], "Under reduced motion");
      for (const [name, shows] of [["Server", "Server running"], ["Boot", "1 warn"], ["Tests", "2 pass · 2 fail"], ["/health", "/health 503"]] as const) {
        const control = spansOf(bar(), name).map((span) => span.closest("button")).find(Boolean);
        if (!control || control.disabled || !control.textContent!.includes(shows))
          throw Error(`Under reduced motion, ${name} reads ${control?.textContent ?? "nothing"} ${control?.disabled ? "disabled" : ""}, not an operable ${shows}`);
      }
    } finally {
      await send("Emulation.setEmulatedMedia", { features: [] });
    }
  } finally {
    unlisten();
    Reflect.deleteProperty(document, "hidden");
    Reflect.deleteProperty(document, "visibilityState");
    root.unmount();
    host.remove();
  }
  // A painter that failed while the bar unmounted.
  reported();
}

// Every span of the one reading whose label is `name`'s.
function spansOf(bar: HTMLElement, name: Reading) {
  const spans = Array.from(bar.querySelectorAll<HTMLElement>("[data-motion]"));
  const keys = new Set(spans.filter((s) => s.textContent!.includes(LABELS[name])).map((s) => s.dataset.motion));
  if (keys.size !== 1) throw Error(`${keys.size} readings read ${JSON.stringify(LABELS[name])}, not one ${name}`);
  const [key] = keys;
  return spans.filter((s) => s.dataset.motion === key);
}

// Every motion reading on the bar, named by its label where the phase names
// it and by its text where it does not, with its spans' boxes in the light
// layer's CSS px. Measured apart from the layer's own boxes, so a mistake in
// how the layer finds them shows here.
function readingsOf(bar: HTMLElement, light: HTMLCanvasElement) {
  const area = light.getBoundingClientRect();
  const byKey = Map.groupBy(bar.querySelectorAll<HTMLElement>("[data-motion]"), (span) => span.dataset.motion);
  return Array.from(byKey.values(), (spans) => {
    const text = spans.map((span) => span.textContent).join("");
    const boxes: Box[] = spans.map((span) => {
      const r = span.getBoundingClientRect();
      return { left: r.left - area.left, right: r.right - area.left, top: r.top - area.top, bottom: r.bottom - area.top };
    });
    return { name: READINGS.find((name) => text.includes(LABELS[name])) ?? text.trim(), boxes };
  });
}
