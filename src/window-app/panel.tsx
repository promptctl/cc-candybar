import { useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { observable, runInAction } from "mobx";
import { observer } from "mobx-react-lite";
import {
  windowMessageOf,
  type PanelEvent,
  type PanelFrame,
} from "../bar-window/panel-protocol.js";
import { mountPrismWake } from "./prism-wake.js";
import { FrameRows } from "./rows.js";
import { bindWebKitEngine, suppressPageMenu } from "./engine.js";
import { sizeBar } from "./terminal.js";
import { RendererBridge } from "./renderer-bridge.js";

const legacyCanvas = document.querySelector<HTMLCanvasElement>("#prism-wake");
if (legacyCanvas && !window.webkit?.messageHandlers.renderer)
  mountPrismWake(window, legacyCanvas);
const bar = document.querySelector("main");
if (!bar) throw new Error("Missing main element in the bar window");

// [LAW:one-source-of-truth] The legacy frame is one atomic input until the
// host binds this surface directly to the renderer in the same page.
const frame = observable.box<PanelFrame | null>(null, { deep: false });
const tell = (message: PanelEvent) =>
  window.webkit.messageHandlers.panel.postMessage(message);
let revision = 0;
let pointer: { x: number; y: number } | null = null;
let lastHover: string | null = null;

function hit(element: EventTarget | null) {
  const item =
    element instanceof Element ? element.closest("[data-run]") : null;
  if (!(item instanceof HTMLElement) || !item.parentElement) return null;
  return {
    at: {
      row: Number(item.parentElement.dataset.row),
      run: Number(item.dataset.run),
    },
    action: item.dataset.action || null,
  };
}

function hover() {
  const target = pointer
    ? hit(document.elementFromPoint(pointer.x, pointer.y))
    : null;
  const action = target?.action ?? null;
  if (action !== lastHover) {
    lastHover = action;
    tell({ kind: "hover", revision, at: target?.at ?? null });
  }
}

const Bar = observer(function Bar() {
  const shown = frame.get();
  useLayoutEffect(() => {
    if (!shown) return;
    // [LAW:effects-at-boundaries] Native hit tests may use this revision
    // only once its row and run coordinates exist in the document.
    revision = shown.revision;
    tell({ kind: "presented", revision });
    hover();
  }, [shown]);
  return shown && <FrameRows rows={shown.rows} />;
});

const root = createRoot(bar);
flushSync(() => root.render(<Bar />));
window.present = (next) => flushSync(() => runInAction(() => frame.set(next)));
window.metrics = (height, width) => sizeBar(bar, { height, width });
const peer = new RendererBridge();
Object.defineProperty(window, "rendererIsBound", { get: () => peer.bound });
window.bindRenderer = (renderer) => peer.bind(renderer);
window.addEventListener(
  "DOMContentLoaded",
  () => {
    if (window.webkit?.messageHandlers.renderer && !peer.bound)
      bindWebKitEngine(peer);
  },
  { once: true },
);
window.receiveWindow = (value) => {
  const message = windowMessageOf(
    value,
    [
      "frame",
      "metrics",
      "rendererLine",
      "attachPanel",
      "detachPanel",
      "panelPointer",
      "panelMetrics",
      "panelHandoff",
      "panelState",
    ],
    "page command",
  );
  if (message.kind === "frame") window.present(message);
  else if (message.kind === "metrics")
    window.metrics(message.height, message.width);
  else return peer.receive(message);
};
// [LAW:one-source-of-truth] The pointer belongs to the viewport. The bar
// can move under a stationary pointer or leave spare rows above it.
document.body.addEventListener("scroll", hover);
window.addEventListener("resize", hover);
document.addEventListener("mousemove", (event) => {
  pointer = { x: event.clientX, y: event.clientY };
  hover();
});
document.documentElement.addEventListener("mouseleave", () => {
  pointer = null;
  hover();
});
// [LAW:single-enforcer] The spare rows above the bar are this page too.
suppressPageMenu(document);
bar.addEventListener("mousedown", (event) => {
  const target = hit(event.target);
  if (!target) return;
  event.preventDefault();
  tell({
    kind: "press",
    revision,
    at: target.at,
    button: event.button,
    ctrl: event.ctrlKey,
    alt: event.altKey,
    shift: event.shiftKey,
  });
});
