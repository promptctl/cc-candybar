import {
  windowMessageOf,
  type PanelFrame,
  type PanelEvent,
} from "../bar-window/panel-protocol.js";
import { bindWebKitEngine, suppressPageMenu } from "./engine.js";
import { RendererBridge } from "./renderer-bridge.js";
import { panelDevice, motionPanel } from "./motion-panel.js";
import { partKey } from "../render/part.js";
import { placement } from "./placement.js";

// The standalone native fixture receives whole frames instead of an attachment.
function standalone(bar: HTMLElement) {
  const device = panelDevice(window);
  let panel: ReturnType<typeof motionPanel> | undefined;
  let cell = { width: 8, height: 16 };
  let latest: PanelFrame | undefined;
  let pointer: { x: number; y: number } | undefined;
  let lastHover: string | undefined;
  const tell = (message: PanelEvent) =>
    window.webkit.messageHandlers.panel.postMessage(message);
  const hover = () => {
    const hit = pointer && panel?.hit(pointer.x, pointer.y);
    bar.style.cursor = hit?.activate ? "pointer" : "";
    if (latest && hit?.action !== lastHover) {
      lastHover = hit?.action;
      tell({ kind: "hover", revision: latest.revision, at: hit?.at ?? null });
    }
  };
  window.present = async (frame) => {
    latest = frame;
    const [gpu] = await Promise.all([
      device(),
      document.fonts.load('12px "Candybar Powerline"', "\uE0B0"),
    ]);
    if (latest !== frame) return;
    panel ??= motionPanel(bar, gpu);
    const rows = frame.rows.map((row) => ({
      ...row,
      runs: row.runs.map((run) => ({ ...run, [partKey]: placement(run) })),
    }));
    panel.present({
      view: {
        rows,
        transitions: false,
        async activate(press) {
          tell(press);
          return undefined;
        },
      },
      selection: "standalone",
      revision: frame.revision,
      cell,
    });
    await panel.settled();
    if (latest === frame) {
      tell({ kind: "presented", revision: frame.revision });
      hover();
    }
  };
  window.metrics = (height, width) => {
    cell = { height, width };
    if (latest) return window.present(latest);
    return undefined;
  };
  suppressPageMenu(document);
  document.body.addEventListener("scroll", hover);
  window.addEventListener("resize", () => {
    panel?.refresh();
  });
  document.addEventListener("pointermove", (event) => {
    pointer = { x: event.clientX, y: event.clientY };
    hover();
  });
  document.documentElement.addEventListener("pointerleave", () => {
    pointer = undefined;
    hover();
  });
  document.addEventListener("pointerdown", (event) => {
    const hit = panel?.hit(event.clientX, event.clientY);
    if (!hit?.activate) return;
    event.preventDefault();
    hit
      .activate({
        button: event.button,
        ctrl: event.ctrlKey,
        shift: event.shiftKey,
        alt: event.altKey,
      })
      .catch((error) => console.warn(String(error)));
  });
  window.addEventListener(
    "pagehide",
    () => {
      latest = undefined;
      panel?.dispose();
    },
    { once: true },
  );
}
if (!window.webkit?.messageHandlers.renderer) {
  const bar = document.querySelector("main");
  if (!bar) throw Error("Missing panel root");
  standalone(bar);
}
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
  if (message.kind === "frame") return window.present(message);
  else if (message.kind === "metrics")
    return window.metrics(message.height, message.width);
  else return peer.receive(message);
};
