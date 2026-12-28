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
import { land, nextFrame, until } from "./runner";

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
function paintArea(canvas: HTMLCanvasElement) {
  const pixels = readPixels(canvas).data;
  const area = { blue: 0, green: 0, amber: 0, red: 0 };
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i]!,
      g = pixels[i + 1]!,
      b = pixels[i + 2]!;
    if (r > 3 * Math.max(g, b)) area.red++;
    if (b > 2 * Math.max(r, g)) area.blue++;
    if (g > 2 * Math.max(r, b)) area.green++;
    if (r > g && g > 2 * b) area.amber++;
  }
  return area;
}

// [LAW:no-ambient-temporal-coupling] A view with no change due owns no clock,
// so each repaint in this probe is one it asked for.
function viewOf(current: readonly PanelRow[]): PanelView {
  const paint = { rows: current, nextChangeMs: Infinity };
  return {
    ...paint,
    sampledAt: performance.timeOrigin + performance.now(),
    transitions: true,
    switchAnimation: "shatter",
    canvas: { kind: "sampled", sample: () => paint },
    commit() {},
    target: ({ at }) => current[at.row]?.runs[at.run]?.action,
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
  let preview: PanelView["preview"];
  let startupSeed: number | undefined;
  const startup = { reads: 0, presentations: 0, samples: 0 };
  let choice: "letters" | "shatter" = "shatter";
  const engine: WindowEngine = {
    receive() {},
    paintFailed: (_, { line }) => warnings.push(line),
    height: () => rows.length,
    view() {
      const view = {
        ...viewOf(rows),
        preview,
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

  // The probe inspects frames after the compositor has consumed them.
  // Retain WebGL pixels only in this child, for the duration of the test.
  const canvases = (child as Window & typeof globalThis).HTMLCanvasElement
    .prototype;
  const getContext = canvases.getContext;
  const surfaces = new WeakSet<HTMLCanvasElement>();
  let allocated = 0;
  canvases.getContext = function (
    this: HTMLCanvasElement,
    type: string,
    options?: object,
  ) {
    if (type === "2d" && !surfaces.has(this)) {
      surfaces.add(this);
      allocated++;
    }
    return getContext.bind(this)(
      type,
      type === "webgl2" ? { ...options, preserveDrawingBuffer: true } : options,
    );
  } as typeof getContext;
  const requests: string[] = [];
  const proto = (child as Window & typeof globalThis).CanvasRenderingContext2D
    .prototype;
  const draw = proto.drawImage;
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
  bar.dispatchEvent(new PointerEvent("pointermove", pointed));
  const hovered = reports();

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

  // A moving meter changes color every tick. It should repaint the same
  // surface even while the previous picture can still be on screen.
  const beforeRecolor = allocated;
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
  if (allocated !== beforeRecolor)
    throw Error("A color-only repaint allocated a new canvas");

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
  rows = [line("Live"), status];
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
  const menuRow = {
    runs: [{ ...line("Menu", "menu").runs[0]!, bg: "#00c040" }],
    role: "menu" as const,
  };
  const webButton = rowRun(1);
  for (const open of [true, false]) {
    rows = open ? [menuRow, status] : [status];
    changed(SESSION);
    await until(
      "a local menu transition",
      () => !!shatter() || !!warnings.length,
    );
    if (warnings.length) throw Error(warnings.join(" "));
    checkShatterBounds(need(shatter(), "menu change"));
    if (!open && !paintArea(need(shatter(), "departing menu")).green)
      throw Error("The closing row disappeared before it could shatter");
    if (rowRun(open ? 1 : 0) !== webButton)
      throw Error("Menu change replaced the existing status button");
    if (open) {
      // Changing the width and color of the destination while covered
      // must not replace the flying material. The live bar should still
      // have the fresh reading when the menu has finished assembling.
      const meter = { ...status.runs[2]!, text: " 100%", bg: "#ff0000" };
      rows = [
        menuRow,
        { ...status, runs: [...status.runs.slice(0, 2), meter] },
      ];
      changed(SESSION);
    }
    // A pass can erase letters or sweep a band across the label
    // without throwing any hot fragments. Require intermediate images.
    const coverage = new Set<number>();
    let red = 0;
    await until("menu assembly", () => {
      const layer = shatter();
      if (!layer) return true;
      if (open && bar.textContent?.includes("100%"))
        throw Error("Refitted hidden controls while the menu was assembling");
      const colors = paintArea(layer);
      coverage.add(colors.blue);
      red = Math.max(red, colors.red);
      return false;
    });
    if (coverage.size < 3)
      throw Error("No visible motion on the blue status label");
    if (open) {
      await until(
        "the latest meter on reveal",
        () => paintArea(surface()).red > 0,
      );
      const latest = paintArea(surface()).red;
      if (!latest || red > latest / 2)
        throw Error("A status refresh replaced the flying pieces or was lost");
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
  rows = [{ ...line("Preview", "menu"), role: "menu" }, status];
  changed(SESSION);
  await until(
    "preview menu",
    () => reports().at(-1) === "menu" || rowRun(0).textContent === "Preview",
  );
  await nextFrame();
  const beforePreview = requests.length;
  preview = { id: "backspaceOut", seed: 9, rate: 0.5, barRows: [1] };
  changed(SESSION);
  await until(
    "preview animation",
    () => requests.length >= beforePreview + 3 || warnings.length > 0,
  );
  if (warnings.length) throw Error(warnings.join(" "));
  bar.dispatchEvent(new PointerEvent("pointermove", pointAt(rowRun(0))));
  if (reports().at(-1) !== "menu") throw Error("Preview moved its own menu");
  preview = { id: "shatter", seed: 9, rate: 1, barRows: [1] };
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
  if (reports().at(-1) !== "menu") throw Error("Shatter hid the preview menu");
  bar.dispatchEvent(new PointerEvent("pointerdown", pointAt(rowRun(0))));
  await until("preview menu activation", () =>
    told.some(
      (event) => event.kind === "panelActivate" && event.target === "menu",
    ),
  );
  if (shatter()) throw Error("Press did not interrupt Shatter");
  preview = { ...preview, seed: 11 };
  changed(SESSION);
  await until("preview before detach", () => !!shatter());
  panel.dispose();
  if (shatter() || bar.querySelector("[data-motion-view]"))
    throw Error("Motion view leaked");

  // A new WebKit session has no departing surface. The host can issue
  // several paints before the first presentation reaches it.
  rows = [status];
  choice = "shatter";
  preview = undefined;
  startupSeed = 55;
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
  await fresh.update(ready);
  if (assembly() !== prepared)
    throw Error("Replaced the prepared startup image");
  if (warnings.length) throw Error(warnings.join(" "));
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
  await until("resumed live meter after startup", () => startup.samples > 0);
  if (startup.reads < 2) throw Error("Startup revealed an expired reading");
  await fresh.update(ready);
  if (assembly()) throw Error("A second presentation replayed startup");
  child.cancelAnimationFrame(turn);
  fresh.dispose();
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
