import { useLayoutEffect, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { observable, runInAction } from "mobx";
import { observer } from "mobx-react-lite";
import {
  windowMessageOf,
  type PanelEvent,
  type PanelFrame,
} from "../bar-window/panel-protocol.js";
import "./prism-wake.js";
import { RendererBridge } from "./renderer-bridge.js";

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

type Run = PanelFrame["rows"][number]["runs"][number];

function styleOf(run: Run): CSSProperties {
  const attrs = run.attrs ?? [];
  const reverse = attrs.includes("reverse");
  const lines = [
    run.underline && "underline",
    attrs.includes("strike") && "line-through",
    attrs.includes("overline") && "overline",
  ].filter(Boolean);
  return {
    color: reverse ? run.bg || "Canvas" : run.fg || "CanvasText",
    backgroundColor: reverse ? run.fg || "CanvasText" : run.bg || "transparent",
    textDecorationLine: lines.join(" "),
    textDecorationStyle:
      run.underline === "single"
        ? "solid"
        : run.underline === "curly"
          ? "wavy"
          : run.underline,
    textDecorationColor: run.underline ? run.underlineColor : undefined,
  };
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
  return shown?.rows.map((row, y) => (
    <div className="row" data-row={y} key={y}>
      {row.runs.map((run, x) => (
        <span
          key={x}
          data-run={x}
          data-action={run.action}
          role={run.clickable ? "button" : undefined}
          className={run.attrs?.join(" ")}
          style={styleOf(run)}
        >
          {run.text}
        </span>
      ))}
    </div>
  ));
});

const root = createRoot(bar);
flushSync(() => root.render(<Bar />));
window.present = (next) => flushSync(() => runInAction(() => frame.set(next)));
window.metrics = (height, width) => {
  bar.style.lineHeight = height + "px";
  bar.style.fontSize = width / 0.60205 + "px";
};
const peer = new RendererBridge();
Object.defineProperty(window, "rendererIsBound", { get: () => peer.bound });
window.bindRenderer = (renderer) => peer.bind(renderer);
window.receiveWindow = (value) => {
  const message = windowMessageOf(
    value,
    ["frame", "metrics", "rendererLine", "attachPanel", "detachPanel"],
    "page command",
  );
  if (message.kind === "frame") window.present(message);
  else if (message.kind === "metrics")
    window.metrics(message.height, message.width);
  else peer.receive(message);
};
bar.addEventListener("mousemove", (event) => {
  pointer = { x: event.clientX, y: event.clientY };
  hover();
});
document.documentElement.addEventListener("mouseleave", () => {
  pointer = null;
  hover();
});
bar.addEventListener("contextmenu", (event) => event.preventDefault());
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
