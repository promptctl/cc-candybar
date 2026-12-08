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
type WindowEvent = { viewport?: Viewport } & (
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
  command(command: unknown, viewport?: Viewport): void;
  press(press: Press, viewport?: Viewport): void;
  activation(message: Extract<PanelInput, { kind: "panelActivate" }>): void;
  height(rows: number): void;
  present(frame: Presentation): void;
  watchTasks(owner: Browser, viewport: () => Viewport | undefined): void;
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
    viewportHeight: origin.height,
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

// Installed after the production page scripts and before DOMContentLoaded in
// the private native fixture. The replay feeds the same page entry points.
export function observeWindowSession(owner: Browser, sink: Observation) {
  let child: Window | null;
  const open = owner.open.bind(owner);
  owner.open = (...args) => {
    child = open(...args);
    if (!child) throw Error("Could not open the test panel");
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
            viewport(),
          );
      },
      true,
    );
    return child;
  };
  const viewport = (): Viewport | undefined =>
    child ? [child.innerWidth, child.innerHeight] : undefined;
  const receive = owner.receiveWindow;
  owner.receiveWindow = (command) => {
    sink.command(command, viewport());
    return receive(command);
  };

  // The engine posts a MessageChannel task when semantic input first changes.
  // Capture the browser's coalescing decision as a source event.
  sink.watchTasks(owner, viewport);
  const api = owner.CandybarRenderer;
  const factory: WindowEngineFactory = (ports) => {
    const engine = api.windowEngineOf({
      ...ports,
      monotonic: () => sink.clock(ports.monotonic),
    });
    return {
      ...engine,
      view(session, pointer) {
        const view = engine.view(session, pointer);
        function present(accepted: PanelPaint, kind: Presentation["kind"]) {
          const bar = child!.document.querySelector("main")!;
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
          sink.present({
            session,
            rowHeights: Array.from(
              bar.children,
              (row) => row.getBoundingClientRect().height,
            ),
            rows: accepted.rows,
            kind,
            targets,
            dom,
            viewport: viewport(),
            lineHeight: bar.style.lineHeight,
            fontSize: bar.style.fontSize,
          });
        }
        return {
          ...view,
          commit(reason) {
            view.commit(reason);
            if (reason !== "press") present(view, "view");
          },
          sample:
            view.sample &&
            (() => {
              const sample = view.sample!();
              return (
                sample && {
                  ...sample,
                  commit() {
                    sample.commit?.();
                    present(sample, "paint");
                  },
                }
              );
            }),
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
  let panel: Window;
  const sink: Observation = {
    opened(child) {
      panel = child;
      const viewport = (): Viewport => [child.innerWidth, child.innerHeight];
      child.addEventListener("resize", () =>
        write({ kind: "resize", viewport: viewport() }),
      );
      const doc = child.document;
      doc.addEventListener("visibilitychange", () =>
        write({
          kind: "display",
          event: "visibilitychange",
          viewport: viewport(),
          state: displayState(child),
        }),
      );
      child
        .matchMedia("(prefers-reduced-motion: reduce)")
        .addEventListener("change", () =>
          write({
            kind: "display",
            event: "motionchange",
            viewport: viewport(),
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
            write({
              kind: "pointer",
              state: displayState(child),
              viewport: viewport(),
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
          write({ kind: "callback", id, values: [time], viewport: viewport() });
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
          write({ kind: "callback", id, values: [], viewport: viewport() });
          callback(...args);
        }, delay);
      };
      recording.windows.push({
        viewport: viewport(),
        state: displayState(child),
      });
    },
    clock(now) {
      const t = now();
      recording.clock.push(t);
      return t;
    },
    command(command, viewport) {
      write({ kind: "command", command, viewport });
    },
    press(press, viewport) {
      write({ kind: "press", press, viewport });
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
    watchTasks(owner, viewport) {
      const Channel = owner.MessageChannel;
      let sequence = 0;
      owner.MessageChannel = class extends Channel {
        constructor() {
          super();
          const channel = sequence++;
          this.port1.addEventListener("message", () =>
            write({ kind: "refresh", channel, viewport: viewport() }),
          );
        }
      };
    },
  };
  observeWindowSession(window, sink);
  Object.assign(window, {
    recordedSession(label?: string) {
      if (label) {
        const layout = panelLayout(panel);
        if (
          label === "fitted-menu" &&
          (Math.abs((layout.rowBottoms.at(-1) ?? 0) - layout.viewportHeight) >
            1 ||
            layout.rows < 2)
        )
          throw Error("The final menu rows do not fit the viewport");
        if (label.startsWith("narrow-") && layout.endRunX === null)
          throw Error("The narrow END run is absent");
        write({
          kind: "checkpoint",
          label,
          frames: recording.frames.length,
          viewport: [panel.innerWidth, panel.innerHeight],
          layout,
        });
      }
      return {
        ...recording,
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
