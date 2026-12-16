import {
  observeWindowSession,
  panelLayout,
  type WindowSession,
  type Observation,
  type DisplayState,
} from "./window-session";
declare global {
  interface Window {
    replayException?: string;
  }
}
// The packaged WebKit painter asks its document for two named canvas images.
// Chrome supplies ordinary 2D canvases and publishes their pixels into the
// two CSS backgrounds after each paint. All measuring and drawing stays in
// the production page. This adapter lives only in the offline test player.
function namedCanvases(doc: Document) {
  const canvases = new Map<string, HTMLCanvasElement>();
  const publish = () => {
    for (const [name, canvas] of canvases)
      doc.documentElement.style.setProperty(
        "--recorded-" + name.replace("candybar-", ""),
        'url("' + canvas.toDataURL() + '")',
      );
  };
  let queued = false;
  Object.assign(doc, {
    getCSSCanvasContext(
      type: "2d",
      name: string,
      width: number,
      height: number,
    ) {
      let canvas = canvases.get(name);
      if (!canvas) {
        canvas = doc.createElement("canvas");
        canvases.set(name, canvas);
      }
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      // Reinstalling the fitted palette (resize, font or stylesheet change)
      // paints both canvases synchronously, even without a new engine view.
      if (!queued) {
        queued = true;
        queueMicrotask(() => {
          queued = false;
          publish();
        });
      }
      return canvas.getContext(type);
    },
  });
  const sheet = doc.createElement("style");
  sheet.textContent =
    ".painted [data-run]{ background-image:var(--recorded-paper) } .painted .paint-ink{background-image:var(--recorded-ink)}";
  doc.head.append(sheet);
  return {
    publish,
    current() {
      if (!doc.querySelector("main.painted")) return true;
      return (
        canvases.size === 2 &&
        [...canvases].every(
          ([name, canvas]) =>
            doc.documentElement.style.getPropertyValue(
              "--recorded-" + name.replace("candybar-", ""),
            ) ===
            'url("' + canvas.toDataURL() + '")',
        )
      );
    },
  };
}
// This file is loaded only by the test page staged around the production assets.
export async function playWindowSession(recording: WindowSession) {
  let step = 0,
    clock = 0,
    presented = 0,
    windows = 0,
    heights = 0;
  type ReplayPanel = {
    frame: HTMLIFrameElement;
    panel: Window & typeof globalThis;
    display: DisplayState;
    motion: MediaQueryList;
    palette: ReturnType<typeof namedCanvases>;
    callbacks: Map<number, (...args: number[]) => void>;
  };
  const surfaces: ReplayPanel[] = [];
  const byWindow = new WeakMap<Window, ReplayPanel>();
  const channels: { port: MessagePort; pending: number }[] = [],
    activations: WindowSession["activations"] = [];
  function fail(message: string): never {
    window.replayException = "recording event " + step + ": " + message;
    throw new Error("recording event " + step + ": " + message);
  }
  function same(actual: unknown, expected: unknown, path: string): void {
    if (actual === expected) return;
    // Each engine quantizes a CSS row edge to its own layout grid.
    if (
      /\.rowHeights\.\d+$/.test(path) &&
      typeof actual === "number" &&
      typeof expected === "number" &&
      Math.abs(actual - expected) <= 1 / 32
    )
      return;
    // WebKit and Chrome serialize fractional CSS pixels with different
    // precision. Compare those two CSS lengths within 0.001 CSS pixels.
    if (
      /\.(fontSize|lineHeight)$/.test(path) &&
      typeof actual === typeof expected &&
      Math.abs(parseFloat(String(actual)) - parseFloat(String(expected))) <
        0.001
    )
      return;
    if (
      actual === null ||
      expected === null ||
      typeof actual !== "object" ||
      typeof expected !== "object"
    )
      fail(
        path +
          " expected " +
          JSON.stringify(expected) +
          ", received " +
          JSON.stringify(actual),
      );
    const keys = Object.keys(expected);
    if (Object.keys(actual).length !== keys.length)
      fail(path + " has different fields");
    for (const key of keys) {
      if (!Object.hasOwn(actual, key)) fail(path + " is missing " + key);
      same(
        Reflect.get(actual, key),
        Reflect.get(expected, key),
        path + "." + key,
      );
    }
  }
  function size(
    frame: HTMLIFrameElement | undefined,
    viewport?: [number, number],
  ) {
    if (!viewport || !frame) return;
    frame.style.width = viewport[0] + "px";
    frame.style.height = viewport[1] + "px";
    void frame.clientWidth;
  }
  window.open = () => {
    const frame = document.createElement("iframe");
    frame.title = "Recorded Candybar window";
    Object.assign(frame.style, {
      position: "fixed",
      top: "0",
      left: "0",
      border: "0",
    });
    const attachment = recording.windows[windows++];
    if (!attachment) fail("unexpected window attachment");
    size(frame, attachment.viewport);
    document.body.append(frame);
    const panel = frame.contentWindow as Window & typeof globalThis;
    Object.assign(panel, {
      webkit: {
        messageHandlers: {
          ...window.webkit.messageHandlers,
          renderer: {
            postMessage:
              window.webkit.messageHandlers.renderer.postMessage.bind(
                window.webkit.messageHandlers.renderer,
              ),
          },
        },
      },
    });
    const match = panel.matchMedia.bind(panel);
    const query = "(prefers-reduced-motion: reduce)";
    const motion = match(query);
    const surface: ReplayPanel = {
      panel,
      frame,
      display: attachment.state,
      motion,
      palette: namedCanvases(panel.document),
      callbacks: new Map(),
    };
    surfaces.push(surface);
    byWindow.set(panel, surface);
    panel.close = () => frame.remove();
    Object.defineProperty(panel.document, "hidden", {
      get: () => surface.display.hidden,
    });
    Object.defineProperty(panel.document, "visibilityState", {
      get: () => (surface.display.hidden ? "hidden" : "visible"),
    });
    Object.defineProperty(motion, "matches", {
      get: () => surface.display.reducedMotion,
    });
    panel.matchMedia = (text) => (text === query ? motion : match(text));
    return panel;
  };
  const sink: Observation = {
    opened(child) {
      const callbacks = byWindow.get(child)!.callbacks;
      let next = 0;
      const schedule = (callback: (...values: number[]) => void) => {
        const id = ++next;
        callbacks.set(id, callback);
        return id;
      };
      child.requestAnimationFrame = (callback) => schedule((t) => callback(t));
      child.setTimeout = (callback, _delay, ...args) => {
        if (typeof callback !== "function") fail("invalid window timer");
        return schedule(() => callback(...args));
      };
      child.cancelAnimationFrame = child.clearTimeout = (id) => {
        if (id !== undefined) callbacks.delete(id);
      };
    },
    watchTasks(owner) {
      const Channel = owner.MessageChannel;
      owner.MessageChannel = class extends Channel {
        constructor() {
          super();
          const slot = { port: this.port1, pending: 0 };
          channels.push(slot);
          this.port2.postMessage = () => {
            slot.pending++;
          };
        }
      };
    },
    clock() {
      if (clock >= recording.clock.length)
        fail("missing renderer clock reading");
      return recording.clock[clock++]!;
    },
    height(rows) {
      same(
        { step, rows },
        recording.heights[heights++],
        "outgoing height " + heights,
      );
    },
    activation(message) {
      activations.push({ step, message });
    },
    press() {},
    command() {},
    present(actual, child) {
      byWindow.get(child)!.palette.publish();
      const expected = recording.frames[presented++];
      if (!expected) fail("unexpected accepted presentation");
      same(
        JSON.parse(JSON.stringify({ step, ...actual })),
        expected,
        "frame " + presented,
      );
    },
  };
  observeWindowSession(window, sink);
  await new Promise((resolve) =>
    window.addEventListener("DOMContentLoaded", resolve, { once: true }),
  );
  const checkpoints: string[] = [];
  let readyX: number | null = null;
  for (const event of recording.events) {
    step++;
    const surface =
      event.surface === undefined ? surfaces.at(-1) : surfaces[event.surface];
    if (event.surface !== undefined && !surface)
      fail("missing recorded panel " + event.surface);
    const panel = surface?.panel;
    size(surface?.frame, event.viewport);
    switch (event.kind) {
      case "command":
        window.receiveWindow(event.command);
        break;
      case "refresh": {
        const slot = channels[event.channel];
        if (!slot?.pending) fail("unrequested semantic refresh");
        slot.pending--;
        slot.port.dispatchEvent(new MessageEvent("message", { data: null }));
        break;
      }
      case "callback": {
        const cb = surface?.callbacks.get(event.id);
        // [LAW:nothing-unseen] Include outstanding IDs in replay drift failures.
        if (!cb)
          fail(
            "missing scheduled callback " +
              event.id +
              " (pending " +
              [...(surface?.callbacks.keys() ?? [])].join(",") +
              ")",
          );
        surface!.callbacks.delete(event.id);
        cb(...event.values);
        break;
      }
      case "resize":
        panel!.dispatchEvent(new Event("resize"));
        break;
      case "display": {
        surface!.display = event.state;
        if (event.event === "visibilitychange")
          panel!.document.dispatchEvent(new Event("visibilitychange"));
        else surface!.motion.dispatchEvent(new Event("change"));
        break;
      }
      case "pointer": {
        surface!.display = event.state;
        const { name, x, y, time, row, run } = event.motion;
        const doc = panel!.document;
        const target =
          name === "pointerenter"
            ? doc.documentElement
            : name === "pointerleave"
              ? doc.querySelector("main")
              : row === undefined
                ? event.motion.insideBar
                  ? doc.querySelector("main")
                  : doc
                : doc.querySelector(
                    '[data-row="' + row + '"] [data-run="' + run + '"]',
                  );
        if (!target) fail("missing pointer motion target");
        const motion = new panel!.PointerEvent(name, {
          bubbles: name === "pointermove",
          clientX: x,
          clientY: y,
        });
        Object.defineProperty(motion, "timeStamp", { value: time });
        target.dispatchEvent(motion);
        break;
      }
      case "press": {
        const press = event.press;
        const el = panel!.document.querySelector(
          '[data-row="' + press.row + '"] [data-run="' + press.run + '"]',
        );
        if (!el) fail("missing pointer target");
        el.dispatchEvent(
          new panel!.PointerEvent("pointerdown", { bubbles: true, ...press }),
        );
        break;
      }
      case "checkpoint": {
        same(presented, event.frames, "accepted presentation count");
        const layout = panelLayout(panel!);
        if (event.label === "narrow-ready") {
          if (layout.endRunX === null) fail("Chrome did not render END");
          readyX = layout.endRunX;
        }
        if (
          event.label === "narrow-pending" &&
          (readyX === null ||
            layout.endRunX === null ||
            Math.abs(layout.endRunX - readyX) > 1 / 32)
        )
          fail("The pending value moved END");
        if (
          event.label === "fitted-menu" &&
          Math.abs((layout.rowBottoms.at(-1) ?? 0) - layout.viewportHeight) > 1
        )
          fail("The final menu rows do not fit the viewport");
        // Compare the pending width in each browser's own fonts. Record the
        // absolute position as well; emoji font advances differ by platform.
        if (!surface?.palette.current())
          fail("The displayed palette differs from the fitted canvas");
        const edges = ({
          endRunX: _end,
          rowBottoms,
          ...rest
        }: typeof layout) => ({
          ...rest,
          rowHeights: rowBottoms.map(
            (bottom, i) => bottom - (rowBottoms[i - 1] ?? 0),
          ),
        });
        const geometry = edges(layout),
          expected = edges(event.layout);
        same(geometry, expected, "checkpoint " + event.label);
        // [LAW:behavior-not-structure] Refit what Chrome actually shows.
        // In particular the fitted-menu spinner may already have advanced
        // beyond its React view. Resize must preserve it without a new tick.
        const reads = clock;
        const bar = panel!.document.querySelector("main")!;
        const oldWidth = bar.style.width;
        bar.style.width = "0";
        panel!.dispatchEvent(new Event("resize"));
        same(presented, event.frames, "collapsed presentation count");
        same(clock, reads, "collapsed clock readings");
        bar.style.width = oldWidth;
        panel!.dispatchEvent(new Event("resize"));
        await Promise.resolve();
        same(panelLayout(panel!), layout, "resize " + event.label);
        same(presented, event.frames, "resize presentation count");
        same(clock, reads, "resize clock readings");
        if (!surface.palette.current())
          fail("Resize did not publish the fitted palette");
        checkpoints.push(event.label);
        break;
      }
      default:
        fail(
          "unknown recording event " + JSON.stringify(event satisfies never),
        );
    }
    // A host turn is asynchronous. Let it publish the next semantic task,
    // which only the corresponding recorded refresh can deliver.
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (window.replayException) throw Error(window.replayException);
  }
  same(
    {
      events: step,
      frames: presented,
      clock,
      windows,
      activations: activations.length,
    },
    recording.end,
    "end",
  );
  same(heights, recording.heights.length, "outgoing height count");
  same(presented, recording.frames.length, "total presentations");
  same(clock, recording.clock.length, "clock readings");
  same(windows, recording.windows.length, "attachments");
  same(activations, recording.activations, "actions sent to the host");
  return { presented, checkpoints, activations };
}
