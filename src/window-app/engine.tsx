import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { observable, runInAction } from "mobx";
import { observer } from "mobx-react-lite";
import { useLayoutEffect } from "react";
import { ALL_GESTURES, HOVER } from "../click/gesture.js";
import type { PanelView } from "../bar-window/page-engine.js";
import { mountPrismWake } from "./prism-wake.js";
import { preparePalette } from "./paint.js";
import { FrameRows } from "./rows.js";
import type { RendererBridge } from "./renderer-bridge.js";

export function bindWebKitEngine(bridge: RendererBridge): void {
  const views = new Map<string, Set<() => void>>();
  const engine = window.CandybarRenderer.windowEngineOf({
    send: (line) => send(line),
    monotonic: () => window.performance.now(),
    warn: (reason) => console.warn(reason),
    ended: (reason) => {
      throw new Error(reason);
    },
    changed: (session) => {
      for (const schedule of views.get(session) ?? []) schedule();
    },
  });
  const send = bridge.bind({
    line: engine.receive,
    attach(child, source, tell) {
      const doc = child.document;
      doc.title = "Claude Code statusline";
      const sheet = doc.createElement("link");
      sheet.rel = "stylesheet";
      sheet.href = new URL("panel.css", document.baseURI).href;
      doc.head.append(sheet);
      const bar = doc.createElement("main");
      const canvas = doc.createElement("canvas");
      canvas.id = "prism-wake";
      canvas.setAttribute("aria-hidden", "true");
      doc.body.append(bar, canvas);
      const stopWake = mountPrismWake(child, canvas);
      const root = createRoot(bar);
      let revision = 0;
      let sequence = 0;
      let height = -1;
      let hover: string | null = null;
      let reportedHover: string | null = null;
      let pointer: { x: number; y: number } | undefined;
      let metrics: { width: number; height: number } | undefined;
      let displayed: PanelView | undefined;
      const gestures = [...ALL_GESTURES, HOVER];
      const read = () => engine.view(source.session, { gestures, hover });
      const sample = () => {
        try {
          return { view: read() };
        } catch (error) {
          return { error: String(error) };
        }
      };
      const model = observable.box(sample(), { deep: false });
      let visible = false;
      let pending = false;
      let paint: ReturnType<typeof preparePalette>;
      function installPalette() {
        paint?.restore();
        paint = undefined;
        paint =
          visible && displayed?.sample
            ? preparePalette(bar, displayed, child.devicePixelRatio)
            : undefined;
      }
      let animation: number | undefined;
      let timer: number | undefined;
      function cancelAnimation() {
        if (animation !== undefined) child.cancelAnimationFrame(animation);
        if (timer !== undefined) child.clearTimeout(timer);
        animation = timer = undefined;
      }
      function refresh() {
        paint?.restore();
        paint = undefined;
        const next = sample();
        flushSync(() => runInAction(() => model.set(next)));
      }
      function animate(delay: number) {
        cancelAnimation();
        if (!visible || !Number.isFinite(delay)) return;
        const tick = () => {
          if (pending) return;
          const frame = paint && displayed?.sample?.();
          if (frame && paint?.paint(frame)) animate(frame.nextChangeMs);
          else refresh();
        };
        const onDisplay = () => {
          animation = child.requestAnimationFrame(tick);
        };
        if (delay <= 16) onDisplay();
        else timer = child.setTimeout(onDisplay, Math.min(delay, 2147483647));
      }
      const fit = () => {
        if (!metrics || height < 1 || !bar.clientHeight) return;
        const scale = Math.min(1, bar.clientHeight / (height * metrics.height));
        bar.style.lineHeight = metrics.height * scale + "px";
        bar.style.fontSize = (metrics.width / 0.60205) * scale + "px";
      };
      const reportPointer = () => {
        const hit =
          pointer &&
          doc
            .elementFromPoint(pointer.x, pointer.y)
            ?.closest<HTMLElement>("[data-run]");
        const action = hit?.dataset.action ?? null;
        if (action === reportedHover) return;
        reportedHover = action;
        tell({ ...source, kind: "panelPointer", action });
      };
      const Bar = observer(function Bar() {
        const result = model.get();
        useLayoutEffect(() => {
          displayed = result.view;
          revision++;
          const rows = displayed?.rows.length ?? 1;
          if (rows !== height) {
            height = rows;
            tell({ ...source, kind: "contentHeight", rows });
            fit();
          }
          installPalette();
          reportPointer();
          if (visible && displayed) {
            displayed.commit();
            animate(displayed.nextChangeMs);
          }
        }, [result]);
        return result.view ? (
          <FrameRows
            rows={result.view.rows}
            paintable={Boolean(result.view.sample)}
          />
        ) : (
          <div role="alert">{result.error}</div>
        );
      });
      flushSync(() => root.render(<Bar />));
      const remeasure = () => {
        fit();
        installPalette();
      };
      const resize = new ResizeObserver(remeasure);
      resize.observe(bar);
      const events = new AbortController();
      const on = { signal: events.signal };
      doc.fonts.addEventListener("loadingdone", remeasure, on);
      sheet.addEventListener("load", remeasure, on);
      child.addEventListener("resize", remeasure, on);
      child
        .matchMedia("(prefers-color-scheme: dark)")
        .addEventListener("change", remeasure, on);
      bar.addEventListener(
        "pointermove",
        (event) => {
          pointer = { x: event.clientX, y: event.clientY };
          reportPointer();
        },
        on,
      );
      bar.addEventListener(
        "pointerleave",
        () => {
          pointer = undefined;
          reportPointer();
        },
        on,
      );
      bar.addEventListener(
        "contextmenu",
        (event) => event.preventDefault(),
        on,
      );
      bar.addEventListener(
        "pointerdown",
        (event) => {
          // Events belong to the child document. A parent's instanceof check
          // would reject every legitimate child element.
          const item = (event.target as Element | null)?.closest?.<HTMLElement>(
            "[data-run]",
          );
          if (!item?.parentElement || !displayed) return;
          event.preventDefault();
          displayed.commit();
          const target = displayed.target({
            kind: "press",
            revision,
            at: {
              row: Number(item.parentElement.dataset.row),
              run: Number(item.dataset.run),
            },
            button: event.button,
            ctrl: event.ctrlKey,
            shift: event.shiftKey,
            alt: event.altKey,
          });
          if (target !== undefined)
            tell({
              ...source,
              kind: "panelActivate",
              revision,
              sequence: ++sequence,
              target,
            });
        },
        on,
      );
      // Semantic state must still update a hidden child's content height.
      // WebKit suspends requestAnimationFrame on a hidden child.
      const tasks = new MessageChannel();
      let semanticFrame: number | undefined;
      const present = () => {
        if (!pending) return;
        pending = false;
        refresh();
      };
      tasks.port1.onmessage = () => {
        if (!visible) present();
      };
      const schedule = () => {
        if (pending && (semanticFrame !== undefined || !visible)) return;
        pending = true;
        if (!visible) {
          tasks.port2.postMessage(null);
        } else if (semanticFrame === undefined) {
          // Context, world state and a terminal request can arrive together.
          // Fit the visible panel once for the display that will show them.
          semanticFrame = child.requestAnimationFrame(() => {
            semanticFrame = undefined;
            present();
          });
        }
      };
      const sessionViews = views.get(source.session) ?? new Set<() => void>();
      sessionViews.add(schedule);
      views.set(source.session, sessionViews);
      return {
        update(event) {
          if (event.kind === "panelMetrics") {
            metrics = event.metrics;
            remeasure();
          } else if (event.kind === "panelState") {
            const ready = event.state === "ready";
            if (visible === ready) return;
            visible = ready;
            if (visible) schedule();
            else {
              cancelAnimation();
              if (semanticFrame !== undefined)
                child.cancelAnimationFrame(semanticFrame);
              semanticFrame = undefined;
              if (pending) tasks.port2.postMessage(null);
            }
          } else if (event.action !== hover) {
            hover = event.action;
            schedule();
          }
        },
        dispose() {
          visible = false;
          cancelAnimation();
          if (semanticFrame !== undefined)
            child.cancelAnimationFrame(semanticFrame);
          tasks.port1.close();
          tasks.port2.close();
          stopWake();
          events.abort();
          resize.disconnect();
          sessionViews.delete(schedule);
          if (!sessionViews.size) views.delete(source.session);
          paint = undefined;
          root.unmount();
        },
      };
    },
  });
}
