import { bindWebKitEngine } from "../../src/window-app/engine.js";
import { changesTo, serveViews } from "../../src/window-app/renderer-link.js";
import { graphical } from "../../src/window-app/impact.js";
import { viewportOf } from "../../src/window-app/geometry.js";
import type { PanelRow } from "../../src/render/picture.js";
import type { CanvasDocument } from "../../src/window-app/paint.js";
import type {
  RendererBridge,
  RendererPage,
} from "../../src/window-app/renderer-bridge.js";
import type {
  PanelView,
  WindowEngine,
} from "../../src/bar-window/page-engine.js";
import { land, nextFrame, until } from "./runner";

// The window page's engine, run as the panel runs it. The engine binds to a
// renderer, the renderer attaches a child window, and the engine paints the bar
// into that window. Four borders are faked, and only these: the bridge, the
// native message transport, the child's named CSS canvases, which WebKit provides
// and Chrome does not, and the display's ratio with the resolution query that
// reports its change. The engine's own listeners, remeasure and handoff run as
// shipped. Collect paint warnings at the renderer and local transport errors
// at the console.
// [LAW:locality-or-seam] The fake is exactly the engine's four borders.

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

// [left, top] of a box, in client pixels, for the copy a switch lands on and the bar.
interface Placement {
  copy: [left: number, top: number];
  bar: [left: number, top: number];
}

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
    sampledAt: performance.timeOrigin + performance.now(),
    transitions: false,
    canvas: { kind: "sampled", sample: () => paint },
    commit() {},
    target: () => undefined,
  };
}

// A resolution query the engine arms with addEventListener. A change reaches each
// listener still armed, and a listener asked for once is spent by its delivery, as
// a browser's is. The engine arms the next query inside that delivery, so a second
// move reaches a listener only if the engine re-armed it.
interface ResolutionQuery {
  addEventListener(
    type: string,
    listener: () => void,
    options?: { once?: boolean },
  ): void;
  fire(): void;
}

function resolutionQuery(): ResolutionQuery {
  const listeners: Array<{ run: () => void; once: boolean }> = [];
  return {
    addEventListener(_type, run, options) {
      listeners.push({ run, once: options?.once === true });
    },
    fire() {
      for (const listener of listeners.splice(0)) {
        listener.run();
        if (!listener.once) listeners.push(listener);
      }
    },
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
      index === POINTER_ROW
        ? "first"
        : index === SCROLLED_ROW
          ? "second"
          : undefined,
    ),
  );
  // Holders, so the engine's callbacks fill them and narrowing does not hide that.
  const seen: { page?: RendererPage } = {};
  const engine: WindowEngine = {
    receive() {},
    paintFailed: (_, { line }) => warnings.push(line),
    height: () => rows.length,
    view: () => viewOf(rows),
  };
  // [LAW:effects-at-boundaries] Loop the two owners' messages through the
  // production link, so viewport changes race the same asynchronous replies.
  const changes = changesTo(
    async (text) => window.receiveLink(text),
    console.warn,
  );
  const receive = serveViews(engine, changes.watch);
  const { changed } = changes;
  Object.defineProperty(window, "webkit", {
    value: {
      messageHandlers: {
        toRenderer: { postMessage: async (text: string) => receive(text) },
      },
    },
  });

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

  // [LAW:locality-or-seam] The display's ratio is the child's border: its device
  // pixel ratio, and the resolution query the engine arms for it. Headless Chrome
  // does not report that query under DevTools emulation, so the probe moves the
  // display itself: the ratio changes, and the query armed for the old ratio fires.
  // The engine arms its first query when it attaches, so the wrap goes in first.
  let ratio = 1;
  Object.defineProperty(child, "devicePixelRatio", {
    configurable: true,
    get: () => ratio,
  });
  const armed: ResolutionQuery[] = [];
  const matchMedia = child.matchMedia.bind(child);
  child.matchMedia = (media: string) => {
    if (!media.startsWith("(resolution:")) return matchMedia(media);
    const query = resolutionQuery();
    armed.push(query);
    return query as unknown as MediaQueryList;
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
  let sequence = 0;
  const panel = page.attach(child, source, tell, () => ++sequence, 0);
  // The controls the host has been told lie under the pointer, in order.
  const reports = () =>
    told.flatMap((event) =>
      event.kind === "panelPointer" ? [event.action] : [],
    );

  // [LAW:no-ambient-temporal-coupling] Each wait ends on what the page does. A wait
  // for something the page must not do (a canvas asked for, a report sent) takes one
  // rendering update after its event, so a late request would show.
  const sheet = need(
    doc.querySelector<HTMLLinkElement>('link[rel="stylesheet"]'),
    "panel stylesheet",
  );
  await until("the panel's stylesheet to load", () => sheet.sheet !== null);
  const bar = need(doc.querySelector("main"), "bar");
  panel.update({
    ...source,
    kind: "panelMetrics",
    metrics: { height: CELL, width: CELL_WIDTH },
  });
  await until(
    "the bar to take the cell's line height",
    () => bar.style.lineHeight === `${CELL}px`,
  );
  // The panel is on screen. Its state change installs the palette, which asks for
  // its two named layers. A late load of the sheet or of the fonts measures again and
  // asks once more, so the page has settled when its requests hold still for two
  // rendering updates.
  panel.update({
    ...source,
    kind: "panelState",
    state: "ready",
    reason: "on screen",
  });
  let held = -1;
  let still = 0;
  await until("the palette's two named layers to settle", () => {
    if (
      !requests.includes("candybar-ink") ||
      !requests.includes("candybar-paper")
    )
      return false;
    still = requests.length === held ? still + 1 : 0;
    held = requests.length;
    return still >= 2;
  });
  const initial = [...requests];

  const box = (): [number, number] => [bar.clientWidth, bar.clientHeight];
  const rowRun = (row: number) =>
    need(
      doc.querySelector(`[data-row="${row}"] [data-run]`),
      `run of row ${row}`,
    );
  const pointAt = (element: Element) => {
    const { left, top, width, height } = element.getBoundingClientRect();
    return {
      clientX: left + width / 2,
      clientY: top + height / 2,
      bubbles: true,
    };
  };
  const pointed = pointAt(rowRun(POINTER_ROW));
  bar.dispatchEvent(new PointerEvent("pointermove", pointed));
  const hovered = reports();

  // [LAW:one-source-of-truth] A switch's copy is measured from the viewport and
  // must stand where the bar shows, so both are read from the same origin here.
  const placed = (): Placement => {
    const viewport = viewportOf(child);
    const shown = graphical(bar, rows, viewport);
    if ("unmeasured" in shown) throw Error(shown.unmeasured);
    const stage = doc.createElement("div");
    stage.className = "handoff";
    stage.append(shown.element);
    doc.body.append(stage);
    const copy = shown.element.getBoundingClientRect();
    stage.remove();
    const real = bar.getBoundingClientRect();
    return { copy: [copy.left, copy.top], bar: [real.left, real.top] };
  };

  // A scroll of the body moves the viewport over the bar and nothing the bar paints.
  const body = doc.body;
  const requestsBeforeScroll = requests.length;
  let scrolled = false;
  body.addEventListener(
    "scroll",
    () => {
      scrolled = true;
    },
    { once: true },
  );
  body.scrollTop = SCROLLED_ROW * CELL;
  await until("the body to scroll", () => scrolled);
  await nextFrame();
  const scroll = {
    requests: [requestsBeforeScroll, requests.length],
    reported: reports(),
  };
  // Scrolled, the bar's top lies above the viewport's origin.
  const scrolledPlacement = placed();

  // A viewport resize over an unchanged bar asks for no canvas.
  const requestsBeforeResize = requests.length;
  const boxBeforeResize = box();
  let resized = false;
  child.addEventListener(
    "resize",
    () => {
      resized = true;
    },
    { once: true },
  );
  frame.style.height = `${TALL}px`;
  await until("the viewport to resize", () => resized);
  await nextFrame();
  const resize = {
    requests: [requestsBeforeResize, requests.length],
    bar: [boxBeforeResize, box()],
  };

  // A change to the bar's rows asks for its canvases again.
  rows = rows.map((row, index) =>
    index === CHANGED_ROW ? line(`row ${index} changed`) : row,
  );
  const requestsBeforeContent = requests.length;
  changed(SESSION);
  await until(
    "the bar to repaint its changed row",
    () => requests.length > requestsBeforeContent,
  );
  const content = {
    requests: [requestsBeforeContent, requests.length],
    text: need(doc.querySelector(`[data-row="${CHANGED_ROW}"]`), "changed row")
      .textContent,
  };

  // A bar shorter than the viewport is pushed to its bottom edge, off the origin.
  rows = rows.slice(0, 2);
  const requestsBeforeShort = requests.length;
  changed(SESSION);
  await until(
    "the bar to repaint at two rows",
    () => requests.length > requestsBeforeShort,
  );
  await nextFrame();
  const bottomPlacement = placed();
  // [LAW:single-enforcer] A press in the spare rows above the bar is the page's
  // press, so the page suppresses its own menu there, as it does over the bar.
  const menu = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    clientX: 8,
    clientY: 8,
  });
  need(doc.elementFromPoint(8, 8), "spare row").dispatchEvent(menu);
  const spareMenuSuppressed = menu.defaultPrevented;

  // [LAW:dataflow-not-control-flow] Each move runs the same steps; only the ratio it
  // moves to differs. The second move repaints only if the first re-armed the query.
  const inkSize = (): [number, number] => {
    const canvas = need(named.get("candybar-ink"), "ink canvas");
    return [canvas.width, canvas.height];
  };
  const inkBefore = inkSize();
  const moves: Array<{
    to: number;
    requests: [number, number];
    ink: [number, number];
  }> = [];
  for (const to of [2, 3]) {
    const requestsBeforeMove = requests.length;
    ratio = to;
    need(armed.at(-1), "resolution query").fire();
    await until(
      `the bar to repaint at ratio ${to}`,
      () => requests.length > requestsBeforeMove,
    );
    moves.push({
      to,
      requests: [requestsBeforeMove, requests.length],
      ink: inkSize(),
    });
  }

  // A cell change moves the rows under the pointer, which has not moved, so the control
  // now under it is reported again. The pointer first rests on a control the page shows
  // now, since the scroll and the resize moved the first point off every control.
  const resting = Array.from(
    doc.querySelectorAll<HTMLElement>("[data-run][data-action]"),
  ).find((run) => {
    const { left, top, width, height } = run.getBoundingClientRect();
    return (
      doc
        .elementFromPoint(left + width / 2, top + height / 2)
        ?.closest("[data-run]") === run
    );
  });
  const rest = pointAt(need(resting, "a control the page shows"));
  bar.dispatchEvent(new PointerEvent("pointermove", rest));
  const hoverBefore = reports().at(-1) ?? null;
  const underPointer = (): string | null =>
    doc
      .elementFromPoint(rest.clientX, rest.clientY)
      ?.closest<HTMLElement>("[data-run]")?.dataset.action ?? null;
  panel.update({
    ...source,
    kind: "panelMetrics",
    metrics: { height: CELL * 2, width: CELL_WIDTH },
  });
  await until(
    "the bar to take the doubled cell height",
    () => bar.style.lineHeight === `${CELL * 2}px`,
  );
  const hover = {
    before: hoverBefore,
    under: underPointer(),
    reported: reports().at(-1) ?? null,
  };

  // A pointer in the spare rows comes to rest over a control when the
  // menu grows. Replace the pending layout while it crosses the link.
  const point = { ...rest, clientY: CELL };
  body.dispatchEvent(new PointerEvent("pointermove", point));
  const spare = reports().at(-1) ?? null;
  const state = (state: "covered" | "ready") =>
    panel.update({ ...source, kind: "panelState", state, reason: "return" });
  await state("covered");
  changed(SESSION);
  const showing = state("ready");
  rows = [line("returned", "replacement"), ...rows, line("last")];
  changed(SESSION);
  await showing;
  const returned = {
    spare,
    hover: reports().at(-1) ?? null,
    text: rowRun(0).textContent,
  };

  return JSON.stringify({
    initial,
    warnings,
    hovered,
    scroll,
    resize,
    content,
    placed: { scrolled: scrolledPlacement, bottom: bottomPlacement },
    spareMenuSuppressed,
    ratio: { before: inkBefore, moves },
    hover,
    returned,
  });
}

land(measure());
