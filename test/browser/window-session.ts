import type { PanelInput } from "../../src/bar-window/panel-protocol";
import { BUTTONS, parseGesture } from "../../src/click/gesture";
import type {
  PanelPaint,
  WindowEngineFactory,
} from "../../src/bar-window/page-engine";

type Viewport = [number, number];
export interface DisplayState {
  hidden: boolean;
  reducedMotion: boolean;
}
const displayState = (child: Window): DisplayState => ({
  hidden: child.document.hidden,
  reducedMotion: child.matchMedia("(prefers-reduced-motion: reduce)").matches,
});
type Press = {
  row: number;
  run: number;
  button: number;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
};
type Layout = {
  rowBottoms: number[];
  trailPainted: boolean;
  viewportHeight: number;
  endRunX: number | null;
  rows: number;
  lineHeight: number;
  fontSize: number;
  text: string | null;
};
type RunDOM = {
  text: string | null;
  action: string | null;
  button: boolean;
  attrs: string;
  fg: string;
  bg: string;
  decoration: string;
};
type Presentation = {
  kind: "view" | "paint";
  session: string;
  rowHeights: number[];
  rows: PanelPaint["rows"];
  targets: (null | Record<string, string>)[][];
  dom: RunDOM[][];
  viewport?: Viewport;
  lineHeight: string;
  fontSize: string;
};
type PointerMotion = {
  name: "pointerenter" | "pointermove" | "pointerleave";
  x: number;
  y: number;
  time: number;
  insideBar: boolean;
  row?: number;
  run?: number;
};
type WindowEvent = { surface?: number; viewport?: Viewport } & (
  | {
      kind: "display";
      event: "visibilitychange" | "motionchange";
      state: DisplayState;
    }
  | { kind: "command"; command: unknown }
  | { kind: "resize" }
  | { kind: "refresh"; channel: number }
  | { kind: "callback"; id: number; values: number[] }
  | { kind: "press"; press: Press }
  | { kind: "pointer"; state: DisplayState; motion: PointerMotion }
  | { kind: "checkpoint"; label: string; frames: number; layout: Layout }
);
export interface WindowSession {
  end: {
    events: number;
    frames: number;
    clock: number;
    windows: number;
    activations: number;
  };
  events: WindowEvent[];
  clock: number[];
  windows: { viewport: Viewport; state: DisplayState }[];
  frames: (Presentation & { step: number })[];
  activations: {
    step: number;
    message: Extract<PanelInput, { kind: "panelActivate" }>;
  }[];
  heights: { step: number; rows: number }[];
}
type Browser = Window & typeof globalThis;
export interface Observation {
  opened(child: Window): void;
  clock(now: () => number): number;
  command(command: unknown, child?: Window): void;
  press(press: Press, child: Window): void;
  activation(message: Extract<PanelInput, { kind: "panelActivate" }>): void;
  height(rows: number): void;
  present(frame: Presentation, child: Window): void;
  watchTasks(owner: Browser, current: () => Window | undefined): void;
}
function trailVisible(doc: Document): boolean {
  const canvas = doc.querySelector<HTMLCanvasElement>("#prism-wake");
  if (!canvas?.width || !canvas.height) return false;
  const pixels = canvas
    .getContext("2d")!
    .getImageData(0, 0, canvas.width, canvas.height).data;
  return pixels.some((v, i) => i % 4 === 3 && v > 0);
}
export function panelLayout(panel: Window): Layout {
  const bar = panel.document.querySelector("main")!;
  const origin = bar.getBoundingClientRect();
  const end = Array.from(bar.querySelectorAll("[data-run]")).find(
    (el) => el.textContent?.trim() === "END",
  );
  return {
    // The rows Claude printed. The bar's rows are placed from its own top,
    // which a taller bar scrolls out of this.
    viewportHeight: panel.innerHeight,
    trailPainted: trailVisible(panel.document),
    rowBottoms: Array.from(
      bar.children,
      (row) => row.getBoundingClientRect().bottom - origin.top,
    ),
    endRunX: end
      ? end.getBoundingClientRect().left -
        end.parentElement!.getBoundingClientRect().left
      : null,
    rows: bar.children.length,
    lineHeight: parseFloat(bar.style.lineHeight),
    fontSize: parseFloat(bar.style.fontSize),
    text: bar.textContent,
  };
}

// [LAW:behavior-not-structure] What is wrong with an open menu as a person
// meets it, if anything: every row is one terminal cell tall whatever the
// viewport holds of them, and a viewport shorter than the menu scrolls to
// its last row. Script can scroll a box a person cannot, so whether a person
// can is read from the box's computed overflow, the browser's own answer.
// [LAW:single-enforcer] Asked of the checkpoints a menu is open at, by the
// recording and by its replay alike.
export function menuFault(
  label: string,
  panel: Window,
  layout: Layout,
): string | undefined {
  if (!label.endsWith("-menu")) return undefined;
  const { body } = panel.document;
  const { rowBottoms, lineHeight } = layout;
  if (layout.rows < 2) return "The menu shows no row beside the bar's";
  if (
    rowBottoms.some(
      (bottom, i) =>
        i > 0 && Math.abs(bottom - rowBottoms[i - 1]! - lineHeight) > 1 / 32,
    )
  )
    return "A menu row is not one terminal cell tall";
  const bottom = rowBottoms.at(-1)!;
  if (
    bottom > layout.viewportHeight + 1 &&
    (panel.getComputedStyle(body).overflowY !== "auto" ||
      body.scrollHeight + 1 < bottom)
  )
    return "The final menu rows are clipped";
  return undefined;
}

// Installed after the production page scripts and before DOMContentLoaded in
// the private native fixture. The replay feeds the same page entry points.
export function observeWindowSession(owner: Browser, sink: Observation) {
  let latest: Window | undefined;
  let opening: string | undefined;
  const panels = new Map<string, Window>();

  const open = owner.open.bind(owner);
  owner.open = (...args) => {
    const child = open(...args);
    if (!child) throw Error("Could not open the test panel");
    if (!opening) throw Error("Missing panel attachment session");
    panels.set(opening, child);
    latest = child;
    sink.opened(child);
    const port = child.webkit.messageHandlers.renderer;
    const post = port.postMessage.bind(port);
    port.postMessage = (event) => {
      if (event.kind === "contentHeight") sink.height(event.rows);
      if (event.kind === "panelActivate") sink.activation(event);
      post(event);
    };
    child.document.addEventListener(
      "pointerdown",
      (event) => {
        const element = (event.target as Element | null)?.closest<HTMLElement>(
          "[data-run]",
        );
        if (element)
          sink.press(
            {
              row: Number(element.parentElement!.dataset.row),
              run: Number(element.dataset.run),
              button: event.button,
              ctrlKey: event.ctrlKey,
              altKey: event.altKey,
              shiftKey: event.shiftKey,
            },
            child,
          );
      },
      true,
    );
    return child;
  };
  const receive = owner.receiveWindow;
  owner.receiveWindow = (command) => {
    const packet = command as { kind: string; session?: string };
    const previous = packet.session ? panels.get(packet.session) : latest;
    sink.command(command, previous);
    opening = packet.kind === "attachPanel" ? packet.session : undefined;
    try {
      return receive(command);
    } finally {
      opening = undefined;
      if (packet.kind === "detachPanel" && packet.session)
        panels.delete(packet.session);
    }
  };

  sink.watchTasks(owner, () => latest);
  const api = owner.CandybarRenderer;
  const factory: WindowEngineFactory = (ports) => {
    const engine = api.windowEngineOf({
      ...ports,
      monotonic: () => sink.clock(ports.monotonic),
    });
    return {
      ...engine,
      view(session, pointer) {
        const child = panels.get(session);
        if (!child) throw Error("Missing observed child for " + session);
        const panel = child;
        const view = engine.view(session, pointer);
        function present(accepted: PanelPaint, kind: Presentation["kind"]) {
          const bar = panel.document.querySelector("main")!;
          const targets = view.rows.map((row, y) =>
            row.runs.map((run, x) => {
              if (!run.clickable) return null;
              const targets: Record<string, string> = {};
              for (const gesture of pointer.gestures) {
                if (gesture === "hover") continue;
                const parsed = parseGesture(gesture);
                if (parsed.kind !== "ok")
                  throw Error("Unsupported panel gesture: " + gesture);
                const { button, modifiers } = parsed.value;
                const target = view.target({
                  kind: "press",
                  revision: 0,
                  at: { row: y, run: x },
                  button: BUTTONS.indexOf(button),
                  ctrl: modifiers.has("ctrl"),
                  alt: modifiers.has("alt"),
                  shift: modifiers.has("shift"),
                });
                if (target !== undefined) targets[gesture] = target;
              }
              return targets;
            }),
          );
          const dom = Array.from(bar.children, (row) =>
            Array.from(
              row.querySelectorAll<HTMLElement>(":scope > [data-run]"),
              (el) => ({
                text: el.textContent,
                action: el.dataset.action ?? null,
                button: el.getAttribute("role") === "button",
                attrs: el.className,
                fg: el.style.color,
                bg: el.style.backgroundColor,
                decoration: el.style.textDecorationLine,
              }),
            ),
          );
          sink.present(
            {
              session,
              rowHeights: Array.from(
                bar.children,
                (row) => row.getBoundingClientRect().height,
              ),
              rows: accepted.rows,
              kind,
              targets,
              dom,
              viewport: [panel.innerWidth, panel.innerHeight],
              lineHeight: bar.style.lineHeight,
              fontSize: bar.style.fontSize,
            },
            panel,
          );
        }
        const { canvas } = view;
        return {
          ...view,
          commit(reason) {
            view.commit(reason);
            if (reason !== "press") present(view, "view");
          },
          canvas:
            canvas.kind === "sampled"
              ? {
                  kind: "sampled",
                  sample: () => {
                    const sample = canvas.sample();
                    return (
                      sample && {
                        ...sample,
                        commit() {
                          sample.commit?.();
                          present(sample, "paint");
                        },
                      }
                    );
                  },
                }
              : canvas,
        };
      },
    };
  };
  Object.assign(owner, {
    CandybarRenderer: { ...api, windowEngineOf: factory },
  });
}

export function captureWindowSession() {
  const recording: Omit<WindowSession, "end"> = {
    events: [],
    clock: [],
    windows: [],
    frames: [],
    activations: [],
    heights: [],
  };
  const write = (event: WindowEvent) => recording.events.push(event);
  let latest: Window;
  const indices = new WeakMap<Window, number>();
  const location = (child?: Window) =>
    child
      ? {
          surface: indices.get(child),
          viewport: [child.innerWidth, child.innerHeight] as Viewport,
        }
      : {};
  const sink: Observation = {
    opened(child) {
      latest = child;
      indices.set(child, recording.windows.length);
      const writeChild = (event: WindowEvent) =>
        write({ ...event, ...location(child) });

      child.addEventListener("resize", () => writeChild({ kind: "resize" }));
      const doc = child.document;
      doc.addEventListener("visibilitychange", () =>
        writeChild({
          kind: "display",
          event: "visibilitychange",
          state: displayState(child),
        }),
      );
      child
        .matchMedia("(prefers-reduced-motion: reduce)")
        .addEventListener("change", () =>
          writeChild({
            kind: "display",
            event: "motionchange",
            state: displayState(child),
          }),
        );
      for (const name of [
        "pointerenter",
        "pointermove",
        "pointerleave",
      ] as const) {
        doc.addEventListener(
          name,
          (event) => {
            const target = event.target as Element | null;
            if (name === "pointerenter" && target !== doc.documentElement)
              return;
            if (name === "pointerleave" && target !== doc.querySelector("main"))
              return;
            const el = target?.closest?.<HTMLElement>("[data-run]");
            writeChild({
              kind: "pointer",
              state: displayState(child),
              motion: {
                name,
                insideBar: !!target?.closest?.("main"),
                x: event.clientX,
                y: event.clientY,
                time: event.timeStamp,
                ...(el
                  ? {
                      row: Number(el.parentElement!.dataset.row),
                      run: Number(el.dataset.run),
                    }
                  : {}),
              },
            });
          },
          true,
        );
      }
      let sequence = 0;
      const raf = child.requestAnimationFrame.bind(child),
        timer = child.setTimeout.bind(child);
      const pendingFrames = new Map<number, FrameRequestCallback>();
      const cancel = child.cancelAnimationFrame.bind(child);
      child.requestAnimationFrame = (callback) => {
        const id = ++sequence;
        const run = (time: number) => {
          pendingFrames.delete(handle);
          writeChild({ kind: "callback", id, values: [time] });
          callback(time);
        };
        const handle = raf(run);
        pendingFrames.set(handle, run);
        return handle;
      };
      child.cancelAnimationFrame = (handle) => {
        pendingFrames.delete(handle);
        cancel(handle);
      };
      // A locked display suspends native display callbacks. The recording
      // fixture can explicitly deliver one pending refresh at a known instant.
      Object.assign(child, {
        stepRecordedDisplay() {
          for (const [handle, run] of [...pendingFrames]) {
            if (!pendingFrames.has(handle)) continue;
            cancel(handle);
            run(child.performance.now());
          }
        },
      });
      child.setTimeout = (callback, delay, ...args) => {
        if (typeof callback !== "function")
          throw Error("The window scheduled a non-function timer");
        const id = ++sequence;
        return timer(() => {
          writeChild({ kind: "callback", id, values: [] });
          callback(...args);
        }, delay);
      };
      recording.windows.push({
        viewport: [child.innerWidth, child.innerHeight],
        state: displayState(child),
      });
    },
    clock(now) {
      const t = now();
      recording.clock.push(t);
      return t;
    },
    command(command, child) {
      write({ kind: "command", command, ...location(child) });
    },
    press(press, child) {
      write({ kind: "press", press, ...location(child) });
    },
    height(rows) {
      recording.heights.push({ step: recording.events.length, rows });
    },
    activation(message) {
      recording.activations.push({ step: recording.events.length, message });
    },
    present(frame) {
      recording.frames.push({ step: recording.events.length, ...frame });
    },
    watchTasks(owner, current) {
      const Channel = owner.MessageChannel;
      let sequence = 0;
      owner.MessageChannel = class extends Channel {
        constructor() {
          super();
          const channel = sequence++;
          const child = current();
          this.port1.addEventListener("message", () =>
            write({ kind: "refresh", channel, ...location(child) }),
          );
        }
      };
    },
  };
  observeWindowSession(window, sink);
  Object.assign(window, {
    recordedSession(label?: string, panel = latest) {
      if (label) {
        const layout = panelLayout(panel);
        const fault = menuFault(label, panel, layout);
        if (fault) throw Error(fault);
        if (label.startsWith("narrow-") && layout.endRunX === null)
          throw Error("The narrow END run is absent");
        write({
          kind: "checkpoint",
          label,
          frames: recording.frames.length,
          ...location(panel),
          layout,
        });
      }
      // [LAW:no-ambient-temporal-coupling] Native code serializes this value
      // after JavaScript returns. Later events may append to the live capture.
      return {
        events: recording.events.slice(),
        frames: recording.frames.slice(),
        clock: recording.clock.slice(),
        windows: recording.windows.slice(),
        activations: recording.activations.slice(),
        heights: recording.heights.slice(),
        end: {
          events: recording.events.length,
          frames: recording.frames.length,
          clock: recording.clock.length,
          windows: recording.windows.length,
          activations: recording.activations.length,
        },
      };
    },
  });
}
