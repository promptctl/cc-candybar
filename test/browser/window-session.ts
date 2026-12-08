import { BUTTONS, parseGesture } from "../../src/click/gesture";
import type {
  PanelPaint,
  WindowEngineFactory,
} from "../../src/bar-window/page-engine";

type Viewport = [number, number];
type Press = {
  row: number;
  run: number;
  button: number;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
};
type Layout = {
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
  session: string;
  rowHeights: number[];
  rows: PanelPaint["rows"];
  targets: (null | Record<string, string>)[][];
  dom: RunDOM[][];
  viewport?: Viewport;
  lineHeight: string;
  fontSize: string;
};
type WindowEvent = { viewport?: Viewport } & (
  | { kind: "command"; command: unknown }
  | { kind: "resize" }
  | { kind: "refresh"; channel: number }
  | { kind: "callback"; id: number; values: number[] }
  | { kind: "press"; press: Press }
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
  windows: Viewport[];
  frames: (Presentation & { step: number })[];
  activations: string[];
}
type Browser = Window & typeof globalThis;
export interface Observation {
  opened(child: Window): void;
  clock(now: () => number): number;
  command(command: unknown, viewport?: Viewport): void;
  press(press: Press, viewport?: Viewport): void;
  activation(target: string): void;
  present(frame: Presentation): void;
  watchTasks(owner: Browser, viewport: () => Viewport | undefined): void;
}
export function panelLayout(panel: Window): Layout {
  const bar = panel.document.querySelector("main")!;
  return {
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
        return {
          ...view,
          target(press) {
            const target = view.target(press);
            if (target !== undefined) sink.activation(target);
            return target;
          },
          commit() {
            view.commit();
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
              rows: view.rows,
              targets,
              dom,
              viewport: viewport(),
              lineHeight: bar.style.lineHeight,
              fontSize: bar.style.fontSize,
            });
          },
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
      let sequence = 0;
      const raf = child.requestAnimationFrame.bind(child),
        timer = child.setTimeout.bind(child);
      child.requestAnimationFrame = (callback) => {
        const id = ++sequence;
        return raf((time) => {
          write({ kind: "callback", id, values: [time], viewport: viewport() });
          callback(time);
        });
      };
      child.setTimeout = (callback, delay, ...args) => {
        if (typeof callback !== "function")
          throw Error("The window scheduled a non-function timer");
        const id = ++sequence;
        return timer(() => {
          write({ kind: "callback", id, values: [], viewport: viewport() });
          callback(...args);
        }, delay);
      };
      recording.windows.push(viewport());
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
    activation(target) {
      recording.activations.push(target);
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
      if (label)
        write({
          kind: "checkpoint",
          label,
          frames: recording.frames.length,
          viewport: [panel.innerWidth, panel.innerHeight],
          layout: panelLayout(panel),
        });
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
