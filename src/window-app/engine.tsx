import { MotionLayer } from "./motion.js";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { observable, runInAction } from "mobx";
import { observer } from "mobx-react-lite";
import { useLayoutEffect } from "react";
import {
  WINDOW_GESTURES,
  type PanelPaint,
  type PanelView,
} from "../bar-window/page-engine.js";
import { nextAnimationSchedule } from "./animation-scheduler.js";
import { mountPrismWake } from "./prism-wake.js";
import { preparePalette } from "./paint.js";
import { nothing } from "../utils/nothing.js";
import { FrameRows } from "./rows.js";
import type { RendererBridge } from "./renderer-bridge.js";

// [LAW:no-defensive-null-guards] What paints the displayed view's next frame
// on the canvas. A bar the canvas cannot paint paints none: React draws it.
const UNPAINTED = {
  paintNext: (): PanelPaint | undefined => undefined,
  current: (): PanelPaint | undefined => undefined,
  restore: nothing,
};
type Painter = typeof UNPAINTED;

export function bindWebKitEngine(bridge: RendererBridge): void {
  // The page's one warning path, the engine's port and the painter's alike.
  const warn = (reason: string): void => console.warn(reason);
  const views = new Map<string, Set<() => void>>();
  const engine = window.CandybarRenderer.windowEngineOf({
    send: (line) => send(line),
    monotonic: () => window.performance.now(),
    warn,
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
      const read = () =>
        engine.view(source.session, { gestures: WINDOW_GESTURES, hover });
      const sample = () => {
        try {
          return { view: read() };
        } catch (error) {
          return { error: String(error) };
        }
      };
      const model = observable.box(sample(), { deep: false });
      let panelReady = false;
      let pending = false;
      let paint = UNPAINTED;
      // [LAW:no-silent-failure] Each lasting reason the canvas cannot paint is
      // warned of once, so a bar drawn through React for good is visible.
      const warned = new Set<string>();
      function painterOf(view: PanelView, initial?: PanelPaint): Painter {
        const { canvas } = view;
        if (canvas.kind === "still") return UNPAINTED;
        const palette = preparePalette(
          bar,
          view,
          child.devicePixelRatio,
          initial,
        );
        if (palette.kind === "passing") return UNPAINTED;
        if (palette.kind === "lasting") {
          if (!warned.has(palette.why))
            warn(`the window bar cannot paint on its canvas: ${palette.why}`);
          warned.add(palette.why);
          return UNPAINTED;
        }
        return {
          current: palette.current,
          paintNext: () => {
            const frame = canvas.sample();
            return frame && palette.paint(frame) ? frame : undefined;
          },
          restore: palette.restore,
        };
      }
      function installPalette(initial?: PanelPaint) {
        paint.restore();
        paint = UNPAINTED;
        if (panelReady && displayed) paint = painterOf(displayed, initial);
      }
      // One tick is scheduled at a time, by a frame or by a timer.
      let cancelTick = nothing;
      function cancelAnimation() {
        cancelTick();
        cancelTick = nothing;
      }
      function refresh() {
        paint.restore();
        paint = UNPAINTED;
        const next = sample();
        flushSync(() => runInAction(() => model.set(next)));
      }
      function animate(delay: number) {
        cancelAnimation();
        const tick = () => {
          cancelTick = nothing;
          if (pending) return;
          const frame = paint.paintNext();
          if (frame) {
            frame.commit?.();
            animate(frame.nextChangeMs);
          } else refresh();
        };
        const onDisplay = () => {
          const frame = child.requestAnimationFrame(tick);
          cancelTick = () => child.cancelAnimationFrame(frame);
        };
        const schedule = nextAnimationSchedule(
          panelReady,
          doc.visibilityState,
          delay,
        );
        if (schedule.kind === "stopped") return;
        if (schedule.kind === "frame") {
          onDisplay();
          return;
        }
        // [LAW:no-ambient-temporal-coupling] A hidden child cannot receive RAF
        // callbacks; its timer samples directly while the native panel is ready.
        const timer = child.setTimeout(
          schedule.afterDeadline === "sample" ? tick : onDisplay,
          schedule.delayMs,
        );
        cancelTick = () => child.clearTimeout(timer);
      }
      const fit = () => {
        if (!metrics || height < 1 || !bar.clientHeight) return;
        const scale = Math.min(1, bar.clientHeight / (height * metrics.height));
        bar.style.lineHeight = metrics.height * scale + "px";
        bar.style.setProperty("--panel-row-height", bar.style.lineHeight);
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
          if (panelReady && displayed) {
            displayed.commit("presentation");
            animate(displayed.nextChangeMs);
          }
        }, [result]);
        return result.view ? (
          <>
            <FrameRows
              rows={result.view.rows}
              paintable={result.view.canvas.kind === "sampled"}
            />
            {panelReady && (
              <MotionLayer
                surface="panel"
                runs={result.view.rows.flatMap((row) => row.runs)}
              />
            )}
          </>
        ) : (
          <div role="alert">{result.error}</div>
        );
      });
      flushSync(() => root.render(<Bar />));
      const remeasure = () => {
        // [LAW:effects-at-boundaries] While collapsed there is no new
        // geometry. Keep the accepted palette until ResizeObserver gets
        // a drawable size instead of treating the empty panel as a refusal.
        if (!bar.clientWidth || !bar.clientHeight) return;
        fit();
        // [LAW:one-source-of-truth] Refit the last accepted paint. Resizing
        // neither moves the clock nor acknowledges another presentation.
        const applied = paint.current();
        installPalette(applied);
        if (panelReady && applied && !paint.current()) refresh();
      };
      const resize = new ResizeObserver(remeasure);
      resize.observe(bar);
      const events = new AbortController();
      const on = { signal: events.signal };
      doc.addEventListener(
        "visibilitychange",
        () => {
          if (panelReady && displayed) animate(displayed.nextChangeMs);
        },
        on,
      );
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
          displayed.commit("press");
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
      tasks.port1.onmessage = () => {
        pending = false;
        refresh();
      };
      const schedule = () => {
        if (pending) return;
        pending = true;
        tasks.port2.postMessage(null);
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
            if (panelReady === ready) return;
            panelReady = ready;
            if (!panelReady) cancelAnimation();
            schedule();
          } else if (event.action !== hover) {
            hover = event.action;
            schedule();
          }
        },
        dispose() {
          panelReady = false;
          cancelAnimation();
          tasks.port1.close();
          tasks.port2.close();
          stopWake();
          events.abort();
          resize.disconnect();
          sessionViews.delete(schedule);
          if (!sessionViews.size) views.delete(source.session);
          paint = UNPAINTED;
          root.unmount();
        },
      };
    },
  });
}
