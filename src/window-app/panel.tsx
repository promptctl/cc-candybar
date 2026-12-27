import { controls, device } from "./controls.js";
import {
  windowMessageOf,
  type PanelEvent,
  type PanelFrame,
} from "../bar-window/panel-protocol.js";
import { bindWebKitEngine, suppressPageMenu } from "./engine.js";
import { sizeBar } from "./terminal.js";
import { RendererBridge } from "./renderer-bridge.js";

const bar = document.querySelector("main");
if (!bar) throw new Error("Missing main element in the bar window");

let panel: ReturnType<typeof controls> | undefined;
let shown: PanelFrame | undefined;
const tell = (message: PanelEvent) =>
  window.webkit.messageHandlers.panel.postMessage(message);
let revision = 0;
let pointer: { x: number; y: number } | null = null;
let lastHover: string | null = null;

function hover() {
  const target = pointer ? panel?.hit(pointer.x, pointer.y) : null;
  const action = target?.action ?? null;
  if (action !== lastHover) {
    lastHover = action;
    tell({ kind: "hover", revision, at: target?.at ?? null });
  }
}

function accepted() {
  if (!shown || revision === shown.revision) return;
  revision = shown.revision;
  bar!.dataset.presented = String(revision);
  tell({ kind: "presented", revision });
  hover();
}
sizeBar(bar, { width: 8, height: 16 });
window.present = (next) => {
  shown = next;
  if (panel) return panel.show(next.rows);
  void Promise.all([
    device(),
    document.fonts.load('12px "Candybar Powerline"', "\uE0B0"),
  ])
    .then(([gpu]) => {
      if (shown !== next) return;
      panel = controls(bar, gpu, accepted, console.error);
      panel.show(next.rows);
    })
    .catch(console.error);
};
window.addEventListener("pagehide", () => panel?.dispose(), { once: true });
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
bar.addEventListener(
  "pointerdown",
  (event) => {
    const target = panel?.hit(event.clientX, event.clientY);
    if (!target?.clickable) return;
    event.stopPropagation();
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
  },
  true,
);
