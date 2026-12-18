import type { SwitchAnimation } from "../config/animation-settings.js";
import { installedHandoff } from "./handoff.js";
import { MotionLayer } from "./motion.js";
import { useWindowPreview } from "./preview.js";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { observable, runInAction } from "mobx";
import { observer } from "mobx-react-lite";
import { useLayoutEffect } from "react";
import {
  WINDOW_GESTURES,
  panelHeight,
  type PanelPaint,
  type PanelView,
} from "../bar-window/page-engine.js";
import { nextAnimationSchedule } from "./animation-scheduler.js";
import { mountPrismWake } from "./prism-wake.js";
import { preparePalette } from "./paint.js";
import { nothing } from "../utils/nothing.js";
import { FrameRows } from "./rows.js";
import type { RendererBridge } from "./renderer-bridge.js";

interface Painter {
  paintNext(): PanelPaint | undefined;
  presented(): PanelPaint;
  restore(): void;
  fits(scale: number): boolean;
}

export function bindWebKitEngine(bridge: RendererBridge): void {
  // The page's one warning path, the engine's port and the painter's alike.
  const warn = (reason: string): void => console.warn(reason);
  const views = new Map<string, Set<(leaving?: SwitchAnimation) => void>>();
  const engine = window.CandybarRenderer.windowEngineOf({
    send: (line) => send(line),
    monotonic: () => window.performance.now(),
    warn,
    ended: (reason) => {
      throw new Error(reason);
    },
    changed: (session, leaving) => {
      for (const schedule of views.get(session) ?? []) schedule(leaving);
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
      let height = 0;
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
      // [LAW:types-are-the-program] With no measured painter, React owns
      // the display and the next animation tick draws a fitted view.
      let paint: Painter | undefined;
      // [LAW:no-silent-failure] Each lasting reason the canvas cannot paint is
      // warned of once, so a bar drawn through React for good is visible.
      const warned = new Set<string>();
      function painterOf(
        view: PanelView,
        current?: PanelPaint,
      ): Painter | undefined {
        const { canvas } = view;
        if (canvas.kind === "still") return undefined;
        const palette = preparePalette(
          bar,
          view,
          child.devicePixelRatio,
          current,
        );
        if (palette.kind === "passing") return undefined;
        if (palette.kind === "lasting") {
          if (!warned.has(palette.why))
            warn(`the window bar cannot paint on its canvas: ${palette.why}`);
          warned.add(palette.why);
          return undefined;
        }
        return {
          presented: palette.presented,
          paintNext: () => {
            const frame = canvas.sample();
            return frame && palette.paint(frame) ? frame : undefined;
          },
          restore: palette.restore,
          fits: palette.fits,
        };
      }
      function installPalette(current?: PanelPaint) {
        paint?.restore();
        paint =
          panelReady && displayed ? painterOf(displayed, current) : undefined;
      }
      // One tick is scheduled at a time, by a frame or by a timer.
      let cancelTick = nothing;
      function cancelAnimation() {
        cancelTick();
        cancelTick = nothing;
      }
      let frozen = false;
      let departure: SwitchAnimation | undefined;
      let lifetime = new AbortController();
      // [LAW:single-enforcer] A sampled bar uses document-wide named CSS
      // canvases. Keep that palette and its accepted text together until
      // the panel leaves, even after the owner has retired the session.
      function freeze() {
        lifetime.abort();
        frozen = true;
        cancelAnimation();
      }
      const handoff = installedHandoff(
        bar,
        () => ({
          ready: panelReady,
          metrics,
          current: paint?.presented() ?? displayed,
          transitions: displayed?.transitions === true,
          switchAnimation: departure ?? displayed?.switchAnimation,
        }),
        (seed, reason) =>
          tell({ ...source, kind: "handoffEnded", seed, reason }),
      );
      function refresh() {
        if (frozen) return;
        paint?.restore();
        paint = undefined;
        const next = sample();
        flushSync(() => runInAction(() => model.set(next)));
      }
      function animate(delay: number) {
        if (frozen) return;
        cancelAnimation();
        const tick = () => {
          cancelTick = nothing;
          if (pending) return;
          const frame = paint?.paintNext();
          if (frame) {
            frame.commit?.();
            handoff.present();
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
      const reportPointer = () => {
        const hit =
          pointer &&
          doc
            .elementFromPoint(pointer.x, pointer.y)
            ?.closest<HTMLElement>("[data-run]");
        const action =
          !frozen && handoff.webControl(hit?.dataset.motion ?? null)
            ? (hit?.dataset.action ?? null)
            : null;
        if (action === reportedHover) return;
        reportedHover = action;
        tell({ ...source, kind: "panelPointer", action });
      };
      const Bar = observer(function Bar() {
        const result = model.get();
        useLayoutEffect(() => {
          displayed = result.view;
          revision++;
          const rows = displayed ? panelHeight(displayed.rows, height) : 1;
          if (rows !== height) {
            height = rows;
            tell({ ...source, kind: "contentHeight", rows });
          }
          installPalette();
          reportPointer();
          if (panelReady && displayed) {
            displayed.commit("presentation");
            handoff.present();
            animate(displayed.nextChangeMs);
          }
        }, [result]);
        useWindowPreview(
          panelReady ? lifetime.signal : undefined,
          result.view?.preview,
          () => ({
            bar,
            rows: result.view!.rows,
          }),
        );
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
        // [LAW:no-ambient-temporal-coupling] A collapsed viewport leaves the
        // bar no width to fit. Keep its last paint for the visible resize.
        if (!bar.clientWidth || !bar.clientHeight) return;
        if (frozen) return handoff.present();
        // Refit the accepted frame without advancing the clock.
        const previous = paint;
        installPalette(previous?.presented());
        // [LAW:no-ambient-temporal-coupling] If the canvas can no longer fit
        // the frame, draw synchronously before the browser can show the
        // older React text restored for measurement.
        if (previous && !paint) refresh();
        else handoff.present();
      };
      // [LAW:one-source-of-truth] A resize is the viewport's or the bar's,
      // and only the bar's own box moves what is painted in it. A viewport
      // catching up with the rows Claude prints repaints nothing; the
      // handoff, which plays in the viewport, still hears of it.
      const resized = () =>
        paint?.fits(child.devicePixelRatio) ? handoff.present() : remeasure();
      const resize = new ResizeObserver(resized);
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
      child.addEventListener("resize", resized, on);
      // [LAW:one-source-of-truth] Scrolling moves the viewport over the bar,
      // whose paint and motion stay where they are. What lies under the
      // pointer changes, and so does where a switch playing in the viewport
      // finds the bar, which re-measures nothing unless one is playing.
      doc.body.addEventListener(
        "scroll",
        () => {
          reportPointer();
          handoff.present();
        },
        on,
      );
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
          const gesture = {
            button: event.button,
            ctrl: event.ctrlKey,
            shift: event.shiftKey,
            alt: event.altKey,
          };
          if (frozen) {
            const hit = handoff.terminalControl(event.clientX, event.clientY);
            if (hit) tell({ kind: "press", ...hit, ...gesture });
            return;
          }
          if (
            !item?.parentElement ||
            !displayed ||
            !handoff.webControl(item.dataset.motion ?? null)
          )
            return;
          event.preventDefault();
          displayed.commit("press");
          const target = displayed.target({
            kind: "press",
            revision,
            at: {
              row: Number(item.parentElement.dataset.row),
              run: Number(item.dataset.run),
            },
            ...gesture,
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
      const schedule = (leaving?: SwitchAnimation) => {
        if (leaving && displayed && panelReady) {
          departure ??= leaving;
          return freeze();
        }
        if (frozen || pending) return;
        pending = true;
        tasks.port2.postMessage(null);
      };
      const sessionViews =
        views.get(source.session) ??
        new Set<(leaving?: SwitchAnimation) => void>();
      sessionViews.add(schedule);
      views.set(source.session, sessionViews);
      return {
        update(event) {
          if (event.kind === "panelHandoff") {
            const { direction } = event.handoff;
            if (direction === "hold" || direction === "juiced") freeze();
            else if (frozen) {
              lifetime = new AbortController();
              departure = undefined;
              frozen = false;
              schedule();
            }
            handoff.update(event.handoff);
            if (direction === "juiced" && event.handoff.frame)
              tell({
                kind: "presented",
                revision: event.handoff.frame.revision,
              });
          } else if (event.kind === "panelMetrics") {
            metrics = event.metrics;
            // [LAW:one-source-of-truth] The terminal's cell sizes every row,
            // once per change of it. The viewport may still hold the rows of
            // an earlier frame and never sizes the type.
            bar.style.lineHeight = metrics.height + "px";
            bar.style.fontSize = metrics.width / 0.60205 + "px";
            remeasure();
          } else if (event.kind === "panelState") {
            const ready = event.state === "ready";
            if (panelReady === ready) return;
            panelReady = ready;
            if (!panelReady) cancelAnimation();
            else if (frozen) handoff.present();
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
          handoff.close();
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
