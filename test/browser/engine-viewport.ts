import { bindWebKitEngine } from "../../src/window-app/engine.js";
import type { PanelRow } from "../../src/render/picture.js";
import type { CanvasDocument } from "../../src/window-app/paint.js";
import type { RendererBridge, RendererPage } from "../../src/window-app/renderer-bridge.js";
import type {
  PanelView,
  WindowEngine,
  WindowEngineFactory,
  WindowEnginePorts,
} from "../../src/bar-window/page-engine.js";
import { land, nextFrame, until } from "./runner";

// The window page's engine, run as the panel runs it. The engine binds to a
// renderer, the renderer attaches a child window, and the engine paints the bar
// into that window. Three borders are faked, and only these: the bridge, the
// renderer's engine factory, and the child's named CSS canvases, which WebKit
// provides and Chrome does not. The engine's own listeners, remeasure and
// handoff run as shipped.
// [LAW:locality-or-seam] The fake is exactly the engine's three borders.

const WIDTH = 320;
// [LAW:one-source-of-truth] The terminal's cell sizes every row, so the bar's
// own box is its rows at this height. Only its rows and its width move what
// is painted.
const CELL = 16;
const CELL_WIDTH = 10;
const ROWS = 12;
// The bar is ROWS * CELL tall, so both viewports below scroll over it.
const SHORT = 80;
const TALL = 120;
// The pointer rests at row POINTER_ROW's centre. Scrolled by SCROLLED_ROW rows,
// that same point lies over row SCROLLED_ROW, whose control differs.
const POINTER_ROW = 0;
const SCROLLED_ROW = 4;
const CHANGED_ROW = 3;
const SESSION = "session";

type Told = Parameters<Parameters<RendererPage["attach"]>[2]>[0];

// [LAW:no-silent-failure] A probe that cannot find what it must measure fails by name.
function need<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined)
    throw Error(`The probe found no ${what}`);
  return value;
}

// A row whose one run is a control when it has an action.
function line(text: string, action?: string): PanelRow {
  return {
    runs: [
      {
        text,
        clickable: action !== undefined,
        attrs: [],
        ...(action === undefined ? {} : { action }),
      },
    ],
  };
}

// [LAW:no-ambient-temporal-coupling] A view with no change due owns no clock,
// so each repaint in this probe is one it asked for.
function viewOf(current: readonly PanelRow[]): PanelView {
  const paint = { rows: current, nextChangeMs: Infinity };
  return {
    ...paint,
    transitions: false,
    canvas: { kind: "sampled", sample: () => paint },
    commit() {},
    target: () => undefined,
  };
}

async function measure(): Promise<string> {
  // [LAW:no-silent-failure] The engine reports a canvas it cannot paint through
  // the console, so the probe reads that report. The page's console is the
  // probe's for its one run, which ends with its landing.
  // [LAW:no-shared-mutable-globals] exception: the page's console belongs to this run alone.
  const warnings: string[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
    warn.apply(console, args);
  };

  // The engine's view input is the bar's rows. The probe changes them and then
  // tells the engine through its changed port, as the renderer does.
  let rows: PanelRow[] = Array.from({ length: ROWS }, (_, index) =>
    line(
      `row ${index}`,
      index === POINTER_ROW ? "first" : index === SCROLLED_ROW ? "second" : undefined,
    ),
  );
  // Holders, so the engine's callbacks fill them and narrowing does not hide that.
  const seen: { page?: RendererPage; ports?: WindowEnginePorts } = {};
  const engine: WindowEngine = { receive() {}, view: () => viewOf(rows) };
  const windowEngineOf: WindowEngineFactory = (ports) => {
    seen.ports = ports;
    return engine;
  };
  Object.defineProperty(window, "CandybarRenderer", { value: { windowEngineOf } });

  // The bridge binds the page. The probe attaches the child itself, in place of
  // the related window the page would open.
  const bridge = {
    bind(page: RendererPage) {
      seen.page = page;
      return () => {};
    },
  } as unknown as RendererBridge;
  bindWebKitEngine(bridge);
  const page = need(seen.page, "renderer page");

  const frame = document.createElement("iframe");
  frame.style.cssText = `position:absolute;left:0;top:0;border:0;width:${WIDTH}px;height:${SHORT}px`;
  document.body.append(frame);
  const child = need(frame.contentWindow, "child window");
  const doc = child.document;

  // [LAW:single-enforcer] Every named canvas the engine asks the child for lands
  // here, so each request is counted once and the palette's layers are named.
  // The canvases are real, so the palette paints into them.
  const requests: string[] = [];
  const named = new Map<string, HTMLCanvasElement>();
  (doc as CanvasDocument).getCSSCanvasContext = (type, name, width, height) => {
    requests.push(name);
    const canvas = named.get(name) ?? doc.createElement("canvas");
    named.set(name, canvas);
    canvas.width = width;
    canvas.height = height;
    return canvas.getContext(type);
  };

  const told: Told[] = [];
  const tell = (event: Told) => {
    told.push(event);
  };
  const source = {
    kind: "attachPanel",
    generation: "generation",
    attachment: "attachment",
    session: SESSION,
  } as const;
  const panel = page.attach(child, source, tell);
  // The controls the host has been told lie under the pointer, in order.
  const reports = () =>
    told.flatMap((event) => (event.kind === "panelPointer" ? [event.action] : []));

  // [LAW:no-ambient-temporal-coupling] Each wait below ends on what the browser
  // reports, or on one rendering update, which delivers the observers and events
  // the update before it raised.
  await nextFrame();
  panel.update({ ...source, kind: "panelMetrics", metrics: { height: CELL, width: CELL_WIDTH } });
  await nextFrame();
  const sheet = need(
    doc.querySelector<HTMLLinkElement>('link[rel="stylesheet"]'),
    "panel stylesheet",
  );
  await until("the panel's stylesheet to load", () => sheet.sheet !== null);
  await nextFrame();
  // The panel is on screen. Its state change installs the palette, which asks
  // for its two named layers.
  panel.update({ ...source, kind: "panelState", state: "ready", reason: "on screen" });
  await nextFrame();
  await nextFrame();
  const initial = [...requests];

  const bar = need(doc.querySelector("main"), "bar");
  const box = (): [number, number] => [bar.clientWidth, bar.clientHeight];
  const rowRun = (row: number) =>
    need(doc.querySelector(`[data-row="${row}"] [data-run]`), `run of row ${row}`);
  const pointAt = (element: Element) => {
    const { left, top, width, height } = element.getBoundingClientRect();
    return { clientX: left + width / 2, clientY: top + height / 2, bubbles: true };
  };
  bar.dispatchEvent(new PointerEvent("pointermove", pointAt(rowRun(POINTER_ROW))));
  const hovered = reports();

  // A scroll of the body moves the viewport over the bar and nothing the bar paints.
  const body = doc.body;
  const requestsBeforeScroll = requests.length;
  let scrolled = false;
  body.addEventListener("scroll", () => {
    scrolled = true;
  }, { once: true });
  body.scrollTop = SCROLLED_ROW * CELL;
  await until("the body to scroll", () => scrolled);
  await nextFrame();
  const scroll = {
    requests: [requestsBeforeScroll, requests.length],
    reported: reports(),
  };

  // A viewport resize over an unchanged bar asks for no canvas.
  const requestsBeforeResize = requests.length;
  const boxBeforeResize = box();
  let resized = false;
  child.addEventListener("resize", () => {
    resized = true;
  }, { once: true });
  frame.style.height = `${TALL}px`;
  await until("the viewport to resize", () => resized);
  await nextFrame();
  const resize = {
    requests: [requestsBeforeResize, requests.length],
    bar: [boxBeforeResize, box()],
  };

  // A change to the bar's rows asks for its canvases again.
  rows = rows.map((row, index) => (index === CHANGED_ROW ? line(`row ${index} changed`) : row));
  const requestsBeforeContent = requests.length;
  need(seen.ports, "engine ports").changed(SESSION);
  await until("the bar to repaint its changed row", () => requests.length > requestsBeforeContent);
  const content = {
    requests: [requestsBeforeContent, requests.length],
    text: need(doc.querySelector(`[data-row="${CHANGED_ROW}"]`), "changed row").textContent,
  };

  return JSON.stringify({ initial, warnings, hovered, scroll, resize, content });
}

land(measure());
