import type { Hover } from "../../src/click/gesture.js";
import { DEFAULT_SWITCH } from "../../src/config/animation-settings.js";
import { bindWebKitEngine } from "../../src/window-app/engine.js";
import { changesTo, serveViews } from "../../src/window-app/renderer-link.js";
import { partKey } from "../../src/render/part.js";
import type { PanelRow } from "../../src/render/picture.js";
import type {
  RendererBridge,
  RendererPage,
} from "../../src/window-app/renderer-bridge.js";
import type {
  PanelView,
  WindowEngine,
} from "../../src/bar-window/page-engine.js";
import { handClock, land, nextFrame, until } from "./runner";

// The production renderer and Motion run in a related document. The fixture
// supplies native transport, viewport dimensions and resolution changes.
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

function readPixels(canvas: HTMLCanvasElement, height = canvas.height) {
  const copy = document.createElement("canvas");
  copy.width = canvas.width;
  copy.height = height;
  const context = copy.getContext("2d")!;
  context.drawImage(canvas, 0, 0);
  return context.getImageData(0, 0, copy.width, height);
}

// [LAW:behavior-not-structure] Measure the area still carrying each
// label's color. Fragments can tumble, cool and change brightness.
function paintArea(canvas: HTMLCanvasElement, rowCount?: number) {
  const pixels = readPixels(canvas).data;
  const area = { blue: 0, green: 0, amber: 0, red: 0 };
  const lastRow = rowCount ? pixels.length * (1 - 1 / rowCount) : pixels.length;
  let blueRight = 0;
  let blueHeight = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i]!,
      g = pixels[i + 1]!,
      b = pixels[i + 2]!;
    if (r > 3 * Math.max(g, b)) area.red++;
    if (b > 2 * Math.max(r, g)) {
      area.blue++;
      if (i >= lastRow) {
        blueRight = Math.max(blueRight, ((i / 4) % canvas.width) + 1);
        blueHeight ||= canvas.height - Math.floor(i / 4 / canvas.width);
      }
    }
    if (g > 2 * Math.max(r, b)) area.green++;
    if (r > g && g > 2 * b) area.amber++;
  }
  return { ...area, blueRight, blueHeight };
}

// [LAW:no-ambient-temporal-coupling] A view with no change due owns no clock,
// so each repaint in this probe is one it asked for.
function viewOf(
  current: readonly PanelRow[],
  destination: string,
  transitions: boolean,
): PanelView {
  const paint = { rows: current, nextChangeMs: Infinity };
  return {
    ...paint,
    sampledAt: performance.timeOrigin + performance.now(),
    menu: current.some((row) => row.role === "menu") ? destination : null,
    transitions,
    canvas: { kind: "sampled", sample: () => paint },
    commit() {},
    target: ({ at }) => {
      const run = current[at.row]?.runs[at.run];
      return run?.clickable ? run.action : undefined;
    },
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
  const twins = (text: string, binding: number, split = true): PanelRow => {
    const shared = { clickable: true, action: "shared", attrs: [] };
    return {
      runs: [
        ...(split
          ? [
              { ...shared, text: "A", binding: 1, fg: "#abcdef" },
              { ...shared, text: "B", binding: 1 },
            ]
          : [{ ...shared, text: "AB", binding: 1 }]),
        { ...shared, text, binding },
      ],
    };
  };
  rows[2] = twins("CD", 2);
  rows[3] = { runs: [{ text: "more", clickable: true, attrs: [] }] };
  // Holders, so the engine's callbacks fill them and narrowing does not hide that.
  const seen: { page?: RendererPage } = {};
  let preview: PanelView["preview"];
  let startupSeed: number | undefined;
  const startup = { reads: 0, presentations: 0, samples: 0 };
  let choice: PanelView["switchAnimation"] = "shatter";
  let transitions = true;
  const observed: Hover[] = [];
  let destination = "look";
  const engine: WindowEngine = {
    receive() {},
    paintFailed: (_, { line }) => warnings.push(line),
    height: () => rows.length,
    view: (_, pointer) => {
      observed.push(pointer);
      const view = {
        ...viewOf(rows, destination, transitions),
        preview,
        // A presentation consumes just the sampled request. A later
        // mouse-down repaint cannot issue that same preview again.
        commit() {
          if (preview === view.preview) preview = undefined;
        },
        startupSeed,
        switchAnimation: choice,
      };
      if (startupSeed === undefined) return view;
      startup.reads++;
      return {
        ...view,
        nextChangeMs: 0,
        commit() {
          startup.presentations++;
        },
        canvas: {
          kind: "sampled",
          sample() {
            startup.samples++;
            return { rows: view.rows, nextChangeMs: Infinity };
          },
        },
      };
    },
  };
  // [LAW:effects-at-boundaries] Loop the two owners' messages through the
  // production link, so viewport changes race the same asynchronous replies.
  const changes = changesTo(
    async (text) => window.receiveLink(text),
    console.warn,
  );
  const receive = serveViews(engine, changes.watch);
  const { changed } = changes;
  let heldView: ((answer: string) => Promise<string>) | undefined;
  let releasedView: number | undefined;
  function holdView() {
    const asked = Promise.withResolvers<number>();
    const reply = Promise.withResolvers<void>();
    heldView = async (answer) => {
      asked.resolve((JSON.parse(answer) as { id: number }).id);
      await reply.promise;
      return answer;
    };
    return { asked: asked.promise, deliver: reply.resolve };
  }
  Object.defineProperty(window, "webkit", {
    value: {
      messageHandlers: {
        toRenderer: {
          async postMessage(text: string) {
            const query = JSON.parse(text) as { kind: string; id?: number };
            const answer = receive(text);
            if (query.kind === "release") releasedView = query.id;
            if (query.kind === "view" && heldView) {
              const hold = heldView;
              heldView = undefined;
              return hold(answer);
            }
            return answer;
          },
        },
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

  // The probe inspects frames after the compositor has consumed them.
  // Retain WebGL pixels only in this child, for the duration of the test.
  const canvases = (child as Window & typeof globalThis).HTMLCanvasElement
    .prototype;
  const getContext = canvases.getContext;
  canvases.getContext = function (
    this: HTMLCanvasElement,
    type: string,
    options?: object,
  ) {
    return getContext.bind(this)(
      type,
      type === "webgl2" ? { ...options, preserveDrawingBuffer: true } : options,
    );
  } as typeof getContext;
  const requests: string[] = [];
  const proto = (child as Window & typeof globalThis).CanvasRenderingContext2D
    .prototype;
  const draw = proto.drawImage;
  const ink = proto.fillText;
  let inkPaints = 0;
  proto.fillText = function (...args: Parameters<typeof ink>) {
    inkPaints++;
    ink.apply(this, args);
  };
  proto.drawImage = function (
    this: CanvasRenderingContext2D,
    ...args: Parameters<typeof draw>
  ) {
    if (this.canvas.hasAttribute("data-motion-view")) requests.push("motion");
    draw.apply(this, args);
  } as typeof draw;
  const surface = () =>
    need(
      doc.querySelector<HTMLCanvasElement>("canvas[data-motion-view]"),
      "Motion view",
    );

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
  // Check the inputs the renderer actually drew, across the production link.
  const reports = () => observed.map((p) => p.hover);
  const drawn = (action: string | null, down = false) =>
    until(`the renderer to see ${action} with mouseDown ${down}`, () => {
      const pointer = observed.at(-1);
      return pointer?.hover === action && !!pointer.mouseDown === down;
    });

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
  await panel.ready();
  panel.update({
    ...source,
    kind: "panelState",
    state: "ready",
    reason: "on screen",
  });
  const ctx = surface().getContext("2d")!;
  if (
    !ctx
      .getImageData(0, 0, surface().width, CELL)
      .data.some((v, i) => i % 4 === 3 && v)
  )
    throw Error("Empty Motion image");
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
  const pointer = (
    type: string,
    point = pointed,
    buttons = type === "pointerdown" ? 1 : 0,
  ) =>
    bar.dispatchEvent(
      new PointerEvent(type, {
        ...point,
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
        buttons,
      }),
    );
  pointer("pointermove");
  await drawn("first");
  const hovered = reports();

  const cue = need(
    bar.querySelector<HTMLElement>("[data-pointer-feedback]"),
    "pointer feedback",
  );
  const cueState = () =>
    cue.getClientRects().length &&
    child.getComputedStyle(cue).visibility === "visible"
      ? cue.dataset.pointerFeedback
      : undefined;
  const expectCue = (state: "hover" | "pressed" | undefined, step: string) => {
    const actual = cueState();
    if (actual !== state)
      throw Error(
        `Expected ${state ?? "no"} pointer feedback ${step}, got ${actual ?? "none"}`,
      );
  };
  expectCue("hover", "over a control");
  const { left, right, top, bottom } = cue.getBoundingClientRect();
  if (
    pointed.clientX < left ||
    pointed.clientX >= right ||
    pointed.clientY < top ||
    pointed.clientY >= bottom ||
    doc.elementFromPoint(pointed.clientX, pointed.clientY) === cue
  )
    throw Error("The hover cue should cover the control without taking input");
  const cuePaint = () => {
    return ["::before", "::after"].map(
      (layer) => child.getComputedStyle(cue, layer).opacity,
    );
  };
  const hoverPaint = cuePaint();

  pointer("pointerdown");
  expectCue("pressed", "on pointer-down");
  if (
    cuePaint().some(
      (opacity, index) => Number(opacity) <= Number(hoverPaint[index]),
    )
  )
    throw Error("A held press should strengthen the hover paint");
  await until("the held control to activate", () =>
    told.some(
      (event) => event.kind === "panelActivate" && event.target === "first",
    ),
  );
  await drawn("first", true);
  pointer("pointerup");
  expectCue("hover", "after releasing over the control");
  await drawn("first");
  pointer("pointerdown");
  expectCue("pressed", "on the next press");
  pointer("pointercancel");
  expectCue(undefined, "after cancellation");
  await drawn(null);
  pointer("pointermove", pointAt(rowRun(1)));
  expectCue(undefined, "over plain text");

  // Two focusable bindings with the same name, three colour runs.
  // Paint follows the binding. A held press cannot cross to its neighbour.
  const first = pointAt(rowRun(2));
  const second = pointAt(need(rowRun(2).nextElementSibling, "adjacent binding"));
  pointer("pointerdown", first);
  await drawn("shared", true);
  const leftCue = cue.getBoundingClientRect();
  if (
    leftCue.left >= first.clientX ||
    leftCue.right <= first.clientX ||
    leftCue.right >= second.clientX
  )
    throw Error(
      "The first link should own both of its colours and none of its neighbour",
    );
  pointer("pointermove", second, 1);
  expectCue("hover", "over an adjacent control with the same name");
  await drawn("shared");
  const rightCue = cue.getBoundingClientRect();
  if (
    rightCue.left <= first.clientX ||
    rightCue.left >= second.clientX ||
    rightCue.right <= second.clientX
  )
    throw Error("Hover should move between adjacent links sharing an action");
  pointer("pointerup", second);
  pointer("pointerdown", second);
  await drawn("shared", true);
  rows = rows.map((row, i) => (i === 2 ? twins("XY", 2) : row));
  changed(SESSION);
  await until(
    "the held action to change its label",
    () => rowRun(2).parentElement?.textContent === "ABXY",
  );
  await nextFrame();
  expectCue("pressed", "after changing just the label");
  // The first link loses a colour boundary. The second is still held
  // even though its original run index has changed from 2 to 1.
  rows = rows.map((row, i) => (i === 2 ? twins("UV", 2, false) : row));
  changed(SESSION);
  await until(
    "the neighbour to repaint",
    () => rowRun(2).parentElement?.textContent === "ABUV",
  );
  await nextFrame();
  expectCue("pressed", "after adjacent colour runs combine");
  rows = rows.map((row, i) => (i === 2 ? twins("UV", 3, false) : row));
  changed(SESSION);
  await drawn("shared");
  expectCue("hover", "after changing just the command");
  pointer("pointerup", second);
  const unnamed = pointAt(rowRun(3));
  pointer("pointerdown", unnamed);
  expectCue("pressed", "over an unnamed link");
  await drawn(null, true);
  pointer("pointerup", unnamed);
  expectCue("hover", "after releasing an unnamed link");
  pointer("pointermove");
  await drawn("first");

  // [LAW:one-source-of-truth] A switch's copy is measured from the viewport and
  // must stand where the bar shows, so both are read from the same origin here.
  const placed = (): Placement => {
    const copy = surface().getBoundingClientRect();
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
  await drawn("second");
  const scroll = {
    requests: [requestsBeforeScroll, requests.length],
    reported: reports(),
  };
  // Scrolled, the bar's top lies above the viewport's origin.
  const scrolledPlacement = placed();

  // [LAW:behavior-not-structure] Native can fully cover an ordered-in bar.
  // Hold one already-drawn reply across the cover, then hold the current
  // reply across uncovering to test what the old pixels can still activate.
  // Chrome's scroll anchoring can move to the next row as the hover cue
  // disappears. This check isolates the panel's own scroll lifetime.
  body.style.setProperty("overflow-anchor", "none");
  const mounted = surface();
  const offset = body.scrollTop;
  const originalRows = rows;
  const existing = rowRun(SCROLLED_ROW).textContent;
  const exposedControl = pointAt(rowRun(SCROLLED_ROW));
  const exposure = (exposed: boolean) =>
    panel.update({ ...source, kind: "panelExposure", exposed });
  const fitWidth = (width: number) =>
    panel.update({
      ...source,
      kind: "panelMetrics",
      metrics: { height: CELL, width },
    });
  const paintControl = (action: string, bg: string) => {
    rows = rows.map((row, i) =>
      i === SCROLLED_ROW
        ? { ...row, runs: row.runs.map((run) => ({ ...run, action, bg })) }
        : row,
    );
    changed(SESSION);
  };
  const obsolete = holdView();
  paintControl("obsolete", "#fe0010");
  const obsoleteId = await obsolete.asked;
  await exposure(false);
  const coveredReads = observed.length;
  const coveredPaints = requests.length;
  const coveredInk = inkPaints;
  paintControl("returning", "#fe0010");
  await fitWidth(CELL_WIDTH + 1);
  obsolete.deliver();
  await until(
    "the covered reply to be released",
    () => releasedView === obsoleteId,
  );
  await nextFrame();
  if (
    observed.length !== coveredReads ||
    requests.length !== coveredPaints ||
    inkPaints !== coveredInk ||
    rowRun(SCROLLED_ROW).textContent !== existing
  )
    throw Error("The covered panel drew or resampled a view");
  // Compare scroll at the same cell dimensions on return. The covered
  // metrics change above ensures the suspended panel cannot rasterize it.
  await fitWidth(CELL_WIDTH);

  const current = holdView();
  const revealing = exposure(true);
  await current.asked;
  const duringReveal = told.length;
  pointer("pointerdown", exposedControl);
  pointer("pointerup", exposedControl);
  await nextFrame();
  if (
    requests.length !== coveredPaints ||
    told.slice(duringReveal).some((event) => event.kind === "panelActivate")
  )
    throw Error("An uncovered panel redrew or activated the old picture");

  // Let the renderer revise the returning picture after its layout is
  // received, while its paint still waits for the child's next frame.
  const paintClock = handClock(child.performance.now());
  const requestFrame = child.requestAnimationFrame;
  const cancelFrame = child.cancelAnimationFrame;
  child.requestAnimationFrame = (paint) =>
    paintClock.clock.requestAnimationFrame(() => paint(paintClock.now()));
  child.cancelAnimationFrame = paintClock.clock.cancelAnimationFrame;
  current.deliver();
  await until(
    "the returning fit to queue a paint",
    () =>
      rowRun(SCROLLED_ROW).getAttribute("data-action") === "returning" &&
      paintClock.pending() > 0,
  );
  const newest = holdView();
  paintControl("exposed", "#00c040");
  await newest.asked;
  paintClock.turn(16);
  if (!paintArea(surface()).red)
    throw Error("The intermediate picture never reached the presentation");
  pointer("pointerdown", exposedControl);
  pointer("pointerup", exposedControl);
  await nextFrame();
  if (told.slice(duringReveal).some((event) => event.kind === "panelActivate"))
    throw Error("The intermediate paint enabled an action during reveal");
  newest.deliver();
  await until(
    "the newest fit to queue a paint",
    () =>
      rowRun(SCROLLED_ROW).getAttribute("data-action") === "exposed" &&
      paintClock.pending() > 0,
  );
  paintClock.turn(16);
  child.requestAnimationFrame = requestFrame;
  child.cancelAnimationFrame = cancelFrame;
  await revealing;
  await until(
    "the uncovered panel's newest paint",
    () => paintArea(surface()).green > 0,
  );
  if (surface() !== mounted || child.document !== doc)
    throw Error("Covering the panel replaced its canvas or document");
  if (body.scrollTop !== offset)
    throw Error(
      `Covering the panel moved its scroll from ${offset} to ${body.scrollTop}`,
    );
  pointer("pointerdown", exposedControl);
  await until("the uncovered panel's newest action", () =>
    told
      .slice(duringReveal)
      .some(
        (event) => event.kind === "panelActivate" && event.target === "exposed",
      ),
  );
  pointer("pointerup", exposedControl);
  rows = originalRows;
  changed(SESSION);
  await drawn("second");
  await nextFrame();
  body.style.removeProperty("overflow-anchor");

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
  const scrolledControl = pointAt(rowRun(SCROLLED_ROW));
  pointer("pointermove", scrolledControl);
  pointer("pointerdown", scrolledControl);
  expectCue("pressed", "before the control is replaced");
  rows = rows.map((row, index) =>
    index === CHANGED_ROW
      ? line(`row ${index} changed`)
      : index === SCROLLED_ROW
        ? line(`row ${index}`, "replaced")
        : row,
  );
  const requestsBeforeContent = requests.length;
  changed(SESSION);
  await until(
    "the bar to repaint its changed row",
    () => requests.length > requestsBeforeContent,
  );
  await until(
    "the replacement control under the held pointer",
    () => reports().at(-1) === "replaced",
  );
  expectCue("hover", "over a replacement that never received the press");
  pointer("pointerup", scrolledControl);
  pointer("pointerdown", scrolledControl);
  expectCue("pressed", "before leaving the surface");
  doc.documentElement.dispatchEvent(new PointerEvent("pointerleave"));
  expectCue(undefined, "after leaving the surface");
  const content = {
    requests: [requestsBeforeContent, requests.length],
    text: need(doc.querySelector(`[data-row="${CHANGED_ROW}"]`), "changed row")
      .textContent,
  };

  // Recoloring a visible meter reaches the presented pixels.
  for (const [color, bg] of [
    ["green", "#00c040"],
    ["red", "#fe0010"],
  ] as const) {
    const before = requests.length;
    rows = rows.map((row, index) =>
      index === CHANGED_ROW
        ? { ...row, runs: row.runs.map((run) => ({ ...run, bg })) }
        : row,
    );
    changed(SESSION);
    await until(`the row to turn ${color}`, () => requests.length > before);
    if (!paintArea(surface())[color]) throw Error(`Missing ${color} fill`);
  }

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
    const canvas = surface();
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
  const resting = doc.querySelector("[data-action]");
  const rest = pointAt(need(resting, "a control the page shows"));
  bar.dispatchEvent(new PointerEvent("pointermove", rest));
  await drawn("first");
  const hoverBefore = reports().at(-1) ?? null;
  const underPointer = () =>
    Array.from(doc.querySelectorAll<HTMLElement>("[data-action]")).find(
      (node) => {
        const bounds = node.getBoundingClientRect();
        return bounds.top <= rest.clientY && bounds.bottom > rest.clientY;
      },
    )?.dataset.action ?? null;
  const beforeMetrics = requests.length;
  panel.update({
    ...source,
    kind: "panelMetrics",
    metrics: { height: CELL * 2, width: CELL_WIDTH },
  });
  await until(
    "the bar to take the doubled cell height",
    () => requests.length > beforeMetrics,
  );
  await drawn(underPointer());
  const hover = {
    before: hoverBefore,
    under: underPointer(),
    reported: reports().at(-1) ?? null,
  };

  // A pointer in the spare rows comes to rest over a control when the
  // menu grows. Replace the pending layout while it crosses the link.
  const point = { ...rest, clientY: CELL };
  body.dispatchEvent(new PointerEvent("pointermove", point));
  await drawn(null);
  const spare = reports().at(-1) ?? null;
  const state = (state: "covered" | "ready") =>
    panel.update({ ...source, kind: "panelState", state, reason: "return" });
  await state("covered");
  changed(SESSION);
  const showing = state("ready");
  // A fitted label can have several runs and an adjacent control.
  const status: PanelRow = {
    role: "bar",
    runs: [
      ...["Web", "Kit"].map((text, i) => ({
        text,
        clickable: true,
        attrs: [],
        action: "web",
        fg: i ? "#ffff80" : "#ffffff",
        bg: "#2048f0",
        [partKey]: { kind: "body" as const, key: "web" },
      })),
      {
        text: " 42%",
        clickable: true,
        attrs: [],
        action: "cpu",
        bg: "#8747b2",
        [partKey]: { kind: "body", key: "cpu" },
      },
    ],
  };
  rows = [line("returned", "replacement"), ...rows, status];
  changed(SESSION);
  await showing;
  await until("return presentation", () => reports().at(-1) === "replacement");
  const returned = {
    spare,
    hover: reports().at(-1) ?? null,
    text: rowRun(0).textContent,
  };

  // Control the child's simulation inputs even when a software-rendered
  // frame takes longer than the entire break. Chrome still drives paints.
  let time = child.performance.now();
  child.performance.now = () => time;
  let turn = child.requestAnimationFrame(advance);
  function advance() {
    time += 40;
    turn = child.requestAnimationFrame(advance);
  }
  const shatter = () =>
    bar.querySelector<HTMLCanvasElement>(":scope > canvas[data-shatter]");
  function checkShatterBounds(canvas: HTMLCanvasElement) {
    const expected = bar.getBoundingClientRect();
    const actual = canvas.getBoundingClientRect();
    if (
      child.innerHeight !== TALL ||
      doc.body.getBoundingClientRect().height !== TALL ||
      actual.x !== expected.x ||
      actual.y !== expected.y ||
      actual.width !== expected.width ||
      actual.height !== expected.height
    )
      throw Error(
        "Shatter must stay inside the fitted bar without moving the viewport",
      );
  }
  async function switchFrames(seed: number, from: "blue" | "red") {
    const to = from === "blue" ? "green" : "blue";
    const frames: Array<ReturnType<typeof paintArea>> = [];
    const finished = () =>
      told.flatMap((e) =>
        e.kind === "handoffEnded" && e.seed === seed ? [e.reason] : [],
      );
    await until(`Shatter from ${from} to ${to}`, () => {
      if (warnings.length) throw Error(warnings.join(" "));
      if (finished().length) return true;
      const canvas = shatter();
      if (canvas) {
        checkShatterBounds(canvas);
        frames.push(paintArea(canvas));
      }
      return false;
    });
    if (shatter() || finished().join() !== "complete")
      throw Error("Shatter did not finish cleanly");
    const start = need(frames[0], "departing Shatter image")[from];
    const end = paintArea(surface())[to];
    // Newly detached pieces glow amber and can completely hide their ink.
    if (!frames.some((frame) => frame.amber > 0 && frame[from] < start / 2))
      throw Error(`No visible breakup of ${from} label`);
    if (!frames.some((frame) => frame[to] > 0 && frame[to] < end / 2))
      throw Error(`No visible assembly of ${to} label`);
  }

  const terminalRow = (text: string, bg: string): PanelRow => ({
    runs: [
      {
        ...line(text, "terminal").runs[0]!,
        body: "terminal",
        bg,
      },
    ],
  });
  const terminal = {
    kind: "frame" as const,
    revision: 33,
    rows: [terminalRow("Terminal", "#ae1020")],
  };
  const updated = {
    ...terminal,
    revision: 34,
    rows: [terminalRow("Updated", "#10d836")],
  };
  await panel.update({
    ...source,
    kind: "panelHandoff",
    handoff: { direction: "hold", seed: 7 },
  });
  await panel.update({
    ...source,
    kind: "panelHandoff",
    handoff: { direction: "juiced", seed: 7, frame: terminal },
  });
  await until(
    "first accepted terminal image",
    () =>
      told.some((e) => e.kind === "presented" && e.revision === 33) ||
      warnings.length > 0,
  );
  bar.dispatchEvent(new PointerEvent("pointerdown", pointAt(rowRun(0))));
  if (told.some((e) => e.kind === "press" && e.revision === 33))
    throw Error("Departing pixels activated a hidden terminal button");
  await panel.update({
    ...source,
    kind: "panelHandoff",
    handoff: {
      direction: "juiced",
      seed: 7,
      frame: updated,
    },
  });
  await switchFrames(7, "blue");
  if (!told.some((e) => e.kind === "presented" && e.revision === 33))
    throw Error("Missing accepted terminal revision");
  bar.dispatchEvent(
    new PointerEvent("pointerdown", {
      ...pointAt(rowRun(0)),
      ctrlKey: true,
      button: 2,
    }),
  );
  if (
    !told.some(
      (e) =>
        e.kind === "press" && e.revision === 34 && e.ctrl && e.button === 2,
    )
  )
    throw Error("Missing terminal chord");
  await state("covered");
  const heading = (suffix: string): PanelRow => ({
    role: "bar",
    runs: ["Li", suffix].map((text, i) => ({
      ...line(text).runs[0]!,
      fg: i ? "#eeeeee" : "#ffffff",
      [partKey]: { kind: "body" as const, key: "title" },
    })),
  });
  const title = heading("ve");
  rows = [title, status];
  changed(SESSION);
  // The visible panel is already ready. Its old green revision and the
  // new red terminal snapshot must not be interchangeable.
  await state("ready");
  await panel.update({
    ...source,
    kind: "panelHandoff",
    handoff: {
      direction: "web",
      seed: 10,
      frame: { ...terminal, revision: 35 },
    },
  });
  await switchFrames(10, "red");
  choice = DEFAULT_SWITCH;
  // Six normal cells fit the viewport. A closing menu must retain the
  // four departing rows while the two live rows stay put at the bottom.
  await panel.update({
    ...source,
    kind: "panelMetrics",
    metrics: { height: CELL, width: CELL_WIDTH },
  });
  const menuRows = (label = "Menu"): PanelRow[] =>
    Array.from({ length: 4 }, (_, index) => ({
      role: "menu",
      runs: [
        {
          ...line(index ? "Option " + index : label, "menu").runs[0]!,
          bg: "#00c040",
          [partKey]: { kind: "body", key: destination + "/" + index },
        },
      ],
    }));
  const reserved = () =>
    told.findLast((event) => event.kind === "contentHeight")?.rows;
  const webButton = rowRun(1);
  const webBox = webButton.getBoundingClientRect();
  if (webButton.textContent !== "WebKit")
    throw Error("The color change split the fitted WebKit control");
  const checkRows = (count: number) => {
    if (reserved() !== count || bar.clientHeight !== count * CELL)
      throw Error("Expected " + count + " full-size rows in the bar and host");
    const box = webButton.getBoundingClientRect();
    if (box.y !== webBox.y || box.width !== webBox.width || box.height !== CELL)
      throw Error("The fixed WebKit control moved during a menu change");
  };
  for (const open of [true, false]) {
    rows = open ? [...menuRows(), title, status] : [title, status];
    changed(SESSION);
    await until(
      "a local menu transition",
      () => !!shatter() || !!warnings.length,
    );
    if (warnings.length) throw Error(warnings.join(" "));
    const overlay = need(shatter(), "menu change");
    checkShatterBounds(overlay);
    if (!open && !paintArea(need(shatter(), "departing menu")).green)
      throw Error("The closing row disappeared before it could shatter");
    if (rowRun(open ? 5 : 1) !== webButton)
      throw Error("Menu change replaced the existing status button");
    if (open) {
      // A fresh reading for the same meter must survive the reveal.
      const meter = { ...status.runs[2]!, text: " 99%", bg: "#ff0000" };
      rows = [
        ...menuRows(),
        title,
        { ...status, runs: [...status.runs.slice(0, 2), meter] },
      ];
      changed(SESSION);
    }
    // A pass can erase letters or sweep a band across the label
    // without throwing any hot fragments. Require intermediate images.
    const coverage = new Set<number>();
    await until("menu assembly", () => {
      const layer = shatter();
      if (!layer) return true;
      if (layer !== overlay)
        throw Error("Menu repaint replaced the Shatter canvas");
      checkRows(6);
      const colors = paintArea(layer, 6);
      const ratio = layer.width / layer.clientWidth;
      if (
        colors.blueRight < Math.floor(webBox.right * ratio) - 1 ||
        colors.blueHeight < CELL * ratio - 1
      )
        throw Error("The stationary WebKit label shrank or disappeared");
      coverage.add(colors.green);
      return false;
    });
    if (coverage.size < 3)
      throw Error("No visible motion on the green menu labels");
    checkRows(open ? 6 : 2);
    if (open) {
      await until(
        "the latest meter on reveal",
        () => paintArea(surface()).red > 0,
      );
      rows = [...menuRows("Live"), title, status];
      changed(SESSION);
      await until(
        "new value in the same menu",
        () => rowRun(0).textContent === "Live",
      );
      if (shatter()) throw Error("Updating a menu label replayed Shatter");

      // A tab, a nested picker and Back can all keep the same row geometry.
      for (const target of ["config", "config/picker", "config", "look"]) {
        destination = target;
        rows = [...menuRows(), title, status];
        changed(SESSION);
        await until("menu navigation to " + target, () => !!shatter());
        bar.dispatchEvent(new PointerEvent("pointerdown", pointAt(rowRun(0))));
        await until("interrupt " + target, () => !shatter());
      }
    }
    changed(SESSION);
    await nextFrame();
    if (shatter()) throw Error("Unchanged menu replayed the effect");
    bar.dispatchEvent(new PointerEvent("pointerdown", pointAt(webButton)));
    await until(
      "moved status button activation",
      () =>
        told.filter(
          (event) => event.kind === "panelActivate" && event.target === "web",
        ).length === (open ? 1 : 2),
    );
  }
  // A press cancels the transition. The host must recover the borrowed
  // rows even if the statusline has no later change to drive a redraw.
  const retained = rowRun(0);
  choice = "off";
  for (const open of [true, false]) {
    // Opening the menu changes a retained multicolor label in the same
    // fit that adds new buttons. Motion can remeasure before the reveal.
    rows = open ? [...menuRows(), heading("ve now"), status] : [title, status];
    changed(SESSION);
    await until("interruptible menu", () => !!shatter() || !!warnings.length);
    if (warnings.length) throw Error(warnings.join(" "));
    if (
      rowRun(open ? 4 : 0) !== retained ||
      retained.textContent !== (open ? "Live now" : "Live")
    )
      throw Error("A menu replaced the fitted label or lost its update");
    checkRows(6);
    bar.dispatchEvent(new PointerEvent("pointerdown", pointAt(webButton)));
    await until("interrupted menu", () => !shatter());
    checkRows(open ? 6 : 2);
  }
  // A template picker drops below its trigger and shares its placement.
  // The blue bar moves up a row, then stays there until the drop is gone.
  choice = "shatter";
  const drop: PanelRow = {
    role: "menu",
    runs: [
      {
        ...line("Pick", "pick").runs[0]!,
        bg: "#00c040",
        [partKey]: { kind: "body", key: "web" },
      },
    ],
  };
  rows = [status, title];
  changed(SESSION);
  await until("inline trigger", () => rowRun(0).textContent === "WebKit");
  for (const open of [true, false]) {
    rows = open ? [status, drop, title] : [status, title];
    changed(SESSION);
    await until("inline menu transition", () => !!shatter());
    const coverage = new Set<number>();
    await until("only the drop animates", () => {
      const layer = shatter();
      if (!layer) return true;
      const top = readPixels(layer, layer.height / 3);
      let blue = 0;
      for (let i = 0; i < top.data.length; i += 4) {
        if (top.data[i + 2]! > 2 * Math.max(top.data[i]!, top.data[i + 1]!))
          blue++;
      }
      if (blue < top.height * top.height)
        throw Error("A menu drop destroyed the status segment above it");
      coverage.add(paintArea(layer).green);
      return false;
    });
    if (coverage.size < 3)
      throw Error("Picker sharing its trigger's key did not animate");
    if (reserved() !== rows.length)
      throw Error("Incorrect inline menu height on reveal");
  }
  // The settings door lifts out of a horizontal strip. Its neighbour
  // keeps the same control even though its run number changes twice.
  const strip: PanelRow = {
    role: "bar",
    runs: [...title.runs, ...status.runs],
  };
  rows = [strip];
  changed(SESSION);
  await until("settings door", () => rowRun(0).textContent === "Live");
  const neighbor = need(rowRun(0).nextElementSibling, "door neighbor");
  for (const open of [true, false]) {
    rows = open ? [{ ...title, role: "menu" }, status] : [strip];
    changed(SESSION);
    await until("lifted door transition", () => !!shatter());
    if ((open ? rowRun(1) : rowRun(0).nextElementSibling) !== neighbor)
      throw Error("Lifting the door rebound its neighbor");
    bar.dispatchEvent(new PointerEvent("pointerdown", pointAt(neighbor)));
    await until("interrupted door", () => !shatter());
    if (surface().height !== rows.length * CELL * ratio)
      throw Error("The revealed controls were fitted to the departing menu");
    const previousPress = told.length;
    const press = new PointerEvent("pointerdown", {
      ...pointAt(neighbor),
      cancelable: true,
    });
    if (bar.dispatchEvent(press))
      throw Error("The revealed neighbor missed the first press");
    await until(
      open ? "activation beside open door" : "activation beside closed door",
      () =>
        told
          .slice(previousPress)
          .some(
            (event) => event.kind === "panelActivate" && event.target === "web",
          ),
    );
  }
  await panel.update({
    ...source,
    kind: "panelMetrics",
    metrics: { height: CELL * 2, width: CELL_WIDTH },
  });
  await state("covered");
  choice = "letters";
  rows = [line("Lamp", "lamp")];
  Object.assign(rows[0]!.runs[0]!, {
    [partKey]: {
      kind: "body",
      key: "lamp",
      motion: { transitions: true, light: { kind: "fill", fraction: 0.5 } },
    },
  });
  changed(SESSION);
  await panel.update({
    ...source,
    kind: "panelHandoff",
    handoff: { direction: "web", seed: 8, frame: terminal },
  });
  await state("ready");
  await until(
    "letters return",
    () =>
      told.some((e) => e.kind === "handoffEnded" && e.seed === 8) ||
      warnings.length > 0,
  );
  if (warnings.length) throw Error(warnings.join(" "));
  if (rowRun(0).textContent !== "Lamp")
    throw Error("Web control did not return");
  transitions = false;
  rows = [{ ...line("Preview", "menu"), role: "menu" }, status];
  changed(SESSION);
  await until(
    "preview menu",
    () => reports().at(-1) === "menu" || rowRun(0).textContent === "Preview",
  );
  await nextFrame();
  if (shatter()) throw Error("Disabled WebKit transitions animated the menu");
  transitions = true;
  const beforePreview = requests.length;
  preview = {
    kind: "impact",
    sequence: 1,
    id: "backspaceOut",
    seed: 9,
    rate: 0.5,
    barRows: [1],
  };
  changed(SESSION);
  await until(
    "preview animation",
    () => requests.length >= beforePreview + 3 || warnings.length > 0,
  );
  if (warnings.length) throw Error(warnings.join(" "));
  bar.dispatchEvent(new PointerEvent("pointermove", pointAt(rowRun(0))));
  await drawn("menu");
  if (reports().at(-1) !== "menu") throw Error("Preview moved its own menu");
  const replay = {
    kind: "impact" as const,
    sequence: 2,
    id: "shatter",
    seed: 9,
    rate: 1,
    barRows: [1],
  };
  preview = replay;
  changed(SESSION);
  await until(
    "a different preview with the same session seed",
    () => !!shatter() || warnings.length > 0,
  );
  if (warnings.length) throw Error(warnings.join(" "));
  const layer = need(shatter(), "Shatter preview");
  checkShatterBounds(layer);
  const beforeBreak = paintArea(layer).blue;
  await until("preview breaking apart", () => {
    if (!layer.isConnected)
      throw Error("Shatter preview disappeared before breakup");
    return paintArea(layer).blue < beforeBreak / 2;
  });
  const menuPixels = readPixels(layer, CELL * 4);
  if (menuPixels.data.some((v, i) => i % 4 === 3 && v))
    throw Error("Shatter covered the preview menu");
  bar.dispatchEvent(new PointerEvent("pointermove", pointAt(rowRun(0))));
  await drawn("menu");
  if (reports().at(-1) !== "menu") throw Error("Shatter hid the preview menu");
  const statusRow = rows[1]!;
  rows = [
    rows[0]!,
    { ...statusRow, runs: [{ ...statusRow.runs[0]!, text: "Glyph preview" }] },
  ];
  // This replacement arrives through the renderer link. No panel press
  // or animation frame can end the running Shatter for it.
  const previewClock = handClock(child.performance.now());
  child.requestAnimationFrame = (paint) =>
    previewClock.clock.requestAnimationFrame(() => paint(previewClock.now()));
  child.cancelAnimationFrame = previewClock.clock.cancelAnimationFrame;
  if (!layer.isConnected) throw Error("Shatter ended before the glyph request");
  preview = { kind: "glyph", sequence: 3 };
  changed(SESSION);
  await until(
    "renderer-driven glyph preview",
    () => rowRun(1).textContent === "Glyph preview",
  );
  if (layer.isConnected) throw Error("Shatter outlived the glyph preview");
  previewClock.turn(16);
  child.requestAnimationFrame = requestFrame;
  child.cancelAnimationFrame = cancelFrame;
  rows = [rows[0]!, statusRow];
  preview = { ...replay, sequence: 4 };
  changed(SESSION);
  await until("replayed Shatter", () => !!shatter());
  bar.dispatchEvent(new PointerEvent("pointerdown", pointAt(rowRun(0))));
  await until("preview menu activation", () =>
    told.some(
      (event) => event.kind === "panelActivate" && event.target === "menu",
    ),
  );
  if (shatter()) throw Error("Press did not interrupt Shatter");
  preview = { ...replay, sequence: 5, seed: 11 };
  changed(SESSION);
  await until("preview before detach", () => !!shatter());
  // A failed draw ends the animation before the host detaches the panel.
  // Teardown must still release the underlying buttons and GPU resources.
  const gl = need(shatter()?.getContext("webgl2"), "preview WebGL");
  const clear = gl.clear;
  gl.clear = () => {
    gl.clear = clear;
    throw Error("failed preview draw");
  };
  await until("preview failure", () => warnings.length > 0);
  if (warnings.length !== 1 || !warnings[0]!.includes("failed preview draw"))
    throw Error(warnings.join(" "));
  warnings.pop();
  if (shatter()) throw Error("Failed preview retained the overlay");
  panel.dispose();
  if (shatter() || bar.querySelector("[data-motion-view]"))
    throw Error("Motion view leaked");

  // A new WebKit session has no departing surface. The host can issue
  // several paints before the first presentation reaches it.
  rows = [status];
  choice = DEFAULT_SWITCH;
  preview = undefined;
  startupSeed = 55;
  let targets = 0;
  const released: number[] = [];
  const displayFrame = {
    async postMessage(request: "next" | "stop") {
      if (request === "stop") {
        released.push(targets);
        return null;
      }
      // Six native intervals between rendered samples. The child's
      // unrelated meter clock advances by 40 ms each turn.
      const target = ++targets * 50;
      await nextFrame();
      return target;
    },
  };
  Object.defineProperty(child, "webkit", {
    value: { messageHandlers: { displayFrame } },
  });
  const fresh = page.attach(child, source, tell, () => ++sequence, 0);
  await fresh.update({
    ...source,
    kind: "panelState",
    state: "covered",
    reason: "preparing first picture",
  });
  await fresh.ready();
  const assembly = () =>
    doc.querySelector<HTMLCanvasElement>("canvas[data-shatter]");
  const prepared = need(assembly(), "covered startup");
  const firstBlue = paintArea(prepared).blue;
  // Advance the child past the entire effect while still covered.
  time += 10_000;
  await nextFrame();
  if (
    targets ||
    startup.presentations ||
    startup.samples ||
    assembly() !== prepared ||
    paintArea(prepared).blue !== firstBlue
  )
    throw Error("The covered startup ran before the host ordered in the panel");
  const ready = {
    ...source,
    kind: "panelState",
    state: "ready",
    reason: "on screen",
  } as const;
  // WindowServer can initially report the covered panel as occluded
  // while AppKit is ordering it in, before it becomes exposed.
  await fresh.update({ ...source, kind: "panelExposure", exposed: false });
  await fresh.update(ready);
  if (targets)
    throw Error("Startup spent display time before the first visible paint");
  if (assembly() !== prepared)
    throw Error("Replaced the prepared startup image");
  await fresh.update({ ...source, kind: "panelExposure", exposed: true });
  if (warnings.length) throw Error(warnings.join(" "));
  await until("startup resumes on exposure", () => targets > 0 || !assembly());
  if (!targets) throw Error("The first exposure discarded the prepared entrance");
  let built = false;
  await until("startup settles", () => {
    const layer = assembly();
    if (!layer) return true;
    if (!startup.presentations || startup.samples)
      throw Error(
        "Startup must acknowledge the bar without sampling covered meters",
      );
    built ||= paintArea(layer).blue > firstBlue;
    return false;
  });
  if (!built) throw Error("Startup did not assemble the live blue row");
  if (!targets || released.length !== 1 || released[0] !== targets)
    throw Error("Startup failed to retire the display link at rest");
  await until("resumed live meter after startup", () => startup.samples > 0);
  if (startup.reads < 2) throw Error("Startup revealed an expired reading");
  await fresh.update(ready);
  if (assembly()) throw Error("A second presentation replayed startup");
  fresh.dispose();

  // The window can accept an ordinary frame before the renderer delivers
  // its startup. Receiving the initial menu state must not spend that offer.
  startupSeed = undefined;
  const delayed = page.attach(child, source, tell, () => ++sequence, 0);
  await delayed.ready();
  await delayed.update(ready);
  if (assembly()) throw Error("Startup played before the renderer offered it");
  const beforeOffer = targets;
  startupSeed = 56;
  changed(SESSION);
  await until("startup offered after the first ordinary frame", () => {
    return assembly() !== null && targets > beforeOffer;
  });
  await until("late startup settles", () => !assembly());
  changed(SESSION);
  await nextFrame();
  if (assembly()) throw Error("A repeated startup offer replayed the animation");
  delayed.dispose();

  // A scheduler can fail before returning its cancellation function. The
  // host still needs its metrics update to settle after that paint fault.
  startupSeed = undefined;
  rows = [line("Frame failure", "first")];
  const faulted = page.attach(child, source, tell, () => ++sequence, 0);
  await faulted.ready();
  await faulted.update(ready);
  await nextFrame();
  const ordinaryWarnings = warnings.slice();
  const previousNotices = told.length;
  let refused = false;
  child.requestAnimationFrame = () => {
    refused = true;
    throw Error("Forced panel frame refusal");
  };
  try {
    await faulted.update({
      ...source,
      kind: "panelMetrics",
      metrics: { height: CELL + 1, width: CELL_WIDTH },
    });
  } finally {
    child.requestAnimationFrame = requestFrame;
    faulted.dispose();
  }
  if (
    !refused ||
    !told.slice(previousNotices).some((notice) => notice.kind === "panelLost")
  )
    throw Error("A refused resize frame did not settle with a panel fault");

  child.cancelAnimationFrame(turn);
  return JSON.stringify({
    initial,
    warnings: ordinaryWarnings,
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
