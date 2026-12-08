import {
  observeWindowSession,
  panelLayout,
  type WindowSession,
  type Observation,
} from "./window-session";
declare global {
  interface Window {
    replayException?: string;
  }
}
// This file is loaded only by the test page staged around the production assets.
export async function playWindowSession(recording: WindowSession) {
  let step = 0,
    clock = 0,
    presented = 0,
    windows = 0;
  let panel: Window & typeof globalThis, frame: HTMLIFrameElement | undefined;
  const channels: { port: MessagePort; pending: number }[] = [],
    callbacks = new Map<number, (...args: number[]) => void>(),
    activations: string[] = [];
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
  function size(viewport?: [number, number]) {
    if (!viewport || !frame) return;
    frame.style.width = viewport[0] + "px";
    frame.style.height = viewport[1] + "px";
    void frame.clientWidth;
  }
  window.open = () => {
    frame = document.createElement("iframe");
    frame.title = "Recorded Candybar window";
    Object.assign(frame.style, {
      position: "fixed",
      top: "0",
      left: "0",
      border: "0",
    });
    size(recording.windows[windows++]);
    document.body.append(frame);
    panel = frame.contentWindow as Window & typeof globalThis;
    Object.assign(panel, { webkit: window.webkit });
    return panel;
  };
  const sink: Observation = {
    opened(child) {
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
    activation() {},
    press() {},
    command() {},
    present(actual) {
      const expected = recording.frames[presented++];
      if (!expected) fail("unexpected accepted presentation");
      same(
        JSON.parse(JSON.stringify({ step, ...actual })),
        expected,
        "frame " + presented,
      );
    },
  };
  window.webkit.messageHandlers.renderer.postMessage = (event) => {
    if (event.kind === "panelActivate") activations.push(event.target);
  };
  observeWindowSession(window, sink);
  await new Promise((resolve) =>
    window.addEventListener("DOMContentLoaded", resolve, { once: true }),
  );
  const checkpoints: string[] = [];
  for (const event of recording.events) {
    step++;
    size(event.viewport);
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
        const cb = callbacks.get(event.id);
        if (!cb) fail("missing scheduled callback " + event.id);
        callbacks.delete(event.id);
        cb(...event.values);
        break;
      }
      case "resize":
        panel!.dispatchEvent(new Event("resize"));
        break;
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
        same(panelLayout(panel!), event.layout, "checkpoint " + event.label);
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
  same(presented, recording.frames.length, "total presentations");
  same(clock, recording.clock.length, "clock readings");
  same(windows, recording.windows.length, "attachments");
  same(activations, recording.activations, "actions sent to the host");
  return { presented, checkpoints, activations };
}
