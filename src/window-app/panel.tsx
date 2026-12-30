import { loadBarFonts } from "./fonts.js";
import { controls, device } from "./controls.js";
import { panelPointer } from "./pointer.js";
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
const pointer = panelPointer(
  bar,
  (x, y) => panel?.hit(x, y),
  (over, at) =>
    tell({ kind: "hover", revision, at, mouseDown: !!over.mouseDown }),
);

function accepted() {
  if (!shown || revision === shown.revision) return;
  revision = shown.revision;
  bar!.dataset.presented = String(revision);
  tell({ kind: "presented", revision });
  pointer.recheck();
}
sizeBar(bar, { width: 8, height: 16 });
window.present = (next) => {
  shown = next;
  if (panel) return panel.show(next.rows);
  void Promise.all([device(), loadBarFonts(document)])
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
      "panelMetrics",
      "panelHandoff",
      "panelExposure",
      "panelState",
    ],
    "page command",
  );
  if (message.kind === "frame") window.present(message);
  else if (message.kind === "metrics")
    window.metrics(message.height, message.width);
  else return peer.receive(message);
};
// [LAW:single-enforcer] The spare rows above the bar are this page too.
suppressPageMenu(document);
bar.addEventListener(
  "pointerdown",
  (event) => {
    const target = panel?.hit(event.clientX, event.clientY);
    if (!target?.clickable) return;
    event.stopPropagation();
    event.preventDefault();
    pointer.press(event, target);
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
