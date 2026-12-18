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
  type PanelPaint,
  type PanelView,
} from "../bar-window/page-engine.js";
import type { PanelPresence } from "../bar-window/panel-protocol.js";
import { nextAnimationSchedule } from "./animation-scheduler.js";
import { mountPrismWake } from "./prism-wake.js";
import { preparePalette } from "./paint.js";
import { nothing } from "../utils/nothing.js";
import { FrameRows } from "./rows.js";
import type { RendererBridge } from "./renderer-bridge.js";
import {
  PANEL_DUTY,
  THAWED,
  panelPhase,
  type PanelFreeze,
} from "./panel-phase.js";

interface Painter {
  paintNext(): PanelPaint | undefined;
  presented(): PanelPaint;
  restore(): void;
}

// [LAW:types-are-the-program] A view is current for the changes counted when
// it was sampled, until the moment its frame says it next changes. A failed
// read shows its error on one row, which no time changes.
type Sample = { readonly at: number; readonly until: number } & (
  | { readonly view: PanelView; readonly error?: undefined }
  | { readonly view?: undefined; readonly error: string }
);
const rowsOf = (sample: Sample) => sample.view?.rows.length ?? 1;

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
      for (const changed of views.get(session) ?? []) changed(leaving);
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
      let toldRows: number | undefined;
      let hover: string | null = null;
      let reportedHover: string | null = null;
      let pointer: { x: number; y: number } | undefined;
      let metrics: { width: number; height: number } | undefined;
      let displayed: PanelView | undefined;
      let changes = 0;
      const now = () => window.performance.now();
      const sample = (): Sample => {
        const at = changes;
        const taken = now();
        try {
          const view = engine.view(source.session, {
            gestures: WINDOW_GESTURES,
            hover,
          });
          return { at, until: taken + view.nextChangeMs, view };
        } catch (error) {
          return { at, until: Infinity, error: String(error) };
        }
      };
      const result = observable.box(sample(), { deep: false });
      const presence = observable.box<PanelPresence>("hidden");
      const freezing = observable.box<PanelFreeze>(THAWED, { deep: false });
      // The page's MobX is the renderer's subset, which has no computed. A
      // reader inside an observer still tracks these three boxes.
      const phase = () =>
        panelPhase(presence.get(), freezing.get(), rowsOf(result.get()));
      const duty = () => PANEL_DUTY[phase()];
      // A change counted since the sample is owed a redraw by a posted task.
      // A view also goes stale on its own once its frame's next change is due.
      const owed = () => result.get().at !== changes;
      const stale = () => owed() || now() >= result.get().until;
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
        };
      }
      function installPalette(current?: PanelPaint) {
        paint?.restore();
        paint = displayed ? painterOf(displayed, current) : undefined;
      }
      // [LAW:single-enforcer] Every input to the phase lands here, and after
      // the first sample at attach only here is the view sampled. A frozen bar
      // samples nothing, so its palette and accepted text stay together until
      // the handoff thaws it.
      function settle(change: () => void = nothing) {
        flushSync(() =>
          runInAction(() => {
            change();
            if (!duty().samples || !stale()) return;
            paint?.restore();
            paint = undefined;
            result.set(sample());
          }),
        );
      }
      const redraw = () => {
        changes++;
        settle();
      };
      // One task per change; the first after a burst settles all of it. A
      // task, not a frame: WebKit suspends requestAnimationFrame in a hidden
      // child, and a covered page must still catch up.
      const tasks = new MessageChannel();
      tasks.port1.onmessage = () => settle();
      const owe = () => {
        changes++;
        tasks.port2.postMessage(null);
      };
      const freeze = (leaving?: SwitchAnimation) =>
        settle(() =>
          freezing.set({
            kind: "frozen",
            departure: freezing.get().departure ?? leaving,
          }),
        );
      // One tick is scheduled at a time, by a frame or by a timer.
      let cancelTick = nothing;
      function cancelAnimation() {
        cancelTick();
        cancelTick = nothing;
      }
      const handoff = installedHandoff(
        bar,
        () => ({
          // The handoff plays over a frozen bar, so it asks whether the
          // panel is on screen, which the page's phase does not say.
          ready: presence.get() === "ready",
          metrics,
          current: paint?.presented() ?? displayed,
          transitions: displayed?.transitions === true,
          switchAnimation:
            freezing.get().departure ?? displayed?.switchAnimation,
        }),
        (seed, reason) =>
          tell({ ...source, kind: "handoffEnded", seed, reason }),
      );
      function animate(delay: number) {
        cancelAnimation();
        const tick = () => {
          cancelTick = nothing;
          // A view with changes owed is redrawn by the task posted for them.
          // One that time has moved on is the clock's to paint or redraw.
          if (owed()) return;
          const frame = paint?.paintNext();
          if (frame) {
            frame.commit?.();
            handoff.present();
            animate(frame.nextChangeMs);
          } else redraw();
        };
        const onDisplay = () => {
          const frame = child.requestAnimationFrame(tick);
          cancelTick = () => child.cancelAnimationFrame(frame);
        };
        const schedule = nextAnimationSchedule(
          duty().clock,
          doc.visibilityState,
          delay,
        );
        if (schedule.kind === "stopped") return;
        if (schedule.kind === "frame") {
          onDisplay();
          return;
        }
        // [LAW:no-ambient-temporal-coupling] A hidden child cannot receive RAF
        // callbacks; its timer samples directly while the clock runs.
        const timer = child.setTimeout(
          schedule.afterDeadline === "sample" ? tick : onDisplay,
          schedule.delayMs,
        );
        cancelTick = () => child.clearTimeout(timer);
      }
      const fit = () => {
        if (!metrics || !toldRows || !bar.clientHeight) return;
        const scale = Math.min(
          1,
          bar.clientHeight / (toldRows * metrics.height),
        );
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
        const action =
          duty().display === "page" &&
          handoff.webControl(hit?.dataset.motion ?? null)
            ? (hit?.dataset.action ?? null)
            : null;
        if (action === reportedHover) return;
        reportedHover = action;
        tell({ ...source, kind: "panelPointer", action });
      };
      const events = new AbortController();
      const on = { signal: events.signal };
      const Bar = observer(function Bar() {
        const current = result.get();
        const now = phase();
        const { clock, samples } = PANEL_DUTY[now];
        useLayoutEffect(() => {
          bar.dataset.phase = now;
        }, [now]);
        useLayoutEffect(() => {
          displayed = current.view;
          revision++;
          const rows = rowsOf(current);
          if (rows !== toldRows) {
            toldRows = rows;
            tell({ ...source, kind: "contentHeight", rows });
            fit();
          }
          reportPointer();
        }, [current]);
        // [LAW:single-enforcer] A page that keeps its view current paints it
        // too, so a panel native orders back in shows its painted picture
        // before its clock starts. An idle page installs nothing until it is
        // asked to return, and a frozen bar keeps the palette the handoff took.
        useLayoutEffect(() => {
          if (samples) installPalette();
        }, [current, samples]);
        // [LAW:no-ambient-temporal-coupling] The clock runs exactly while this
        // effect stands, for one live view.
        useLayoutEffect(() => {
          if (!clock) return;
          displayed?.commit("presentation");
          handoff.present();
          animate(displayed?.nextChangeMs ?? Infinity);
          return cancelAnimation;
        }, [current, clock]);
        // Stopping the clock ends a preview in the same commit, restoring the
        // live bar before a switch captures its departing ink.
        useWindowPreview(
          clock ? events.signal : undefined,
          current.view?.preview,
          () => ({ bar, rows: current.view!.rows }),
        );
        return current.view ? (
          <>
            <FrameRows
              rows={current.view.rows}
              paintable={current.view.canvas.kind === "sampled"}
            />
            {clock && (
              <MotionLayer
                surface="panel"
                runs={current.view.rows.flatMap((row) => row.runs)}
              />
            )}
          </>
        ) : (
          <div role="alert">{current.error}</div>
        );
      });
      flushSync(() => root.render(<Bar />));
      const remeasure = () => {
        // [LAW:no-ambient-temporal-coupling] A collapsed viewport has no
        // geometry to install. Keep its last paint for the visible resize.
        if (!bar.clientWidth || !bar.clientHeight) return;
        fit();
        // [LAW:single-enforcer] Only a page that keeps its view current
        // refits its painter. An idle page paints afresh when it is asked to
        // return, and a frozen bar keeps the picture the handoff took.
        if (!duty().samples) return handoff.present();
        // Refit the accepted frame without advancing the clock.
        const previous = paint;
        installPalette(previous?.presented());
        // [LAW:no-ambient-temporal-coupling] If the canvas can no longer fit
        // the frame, draw synchronously before the browser can show the
        // older React text restored for measurement.
        if (previous && !paint) redraw();
        else handoff.present();
      };
      const resize = new ResizeObserver(remeasure);
      resize.observe(bar);
      doc.addEventListener(
        "visibilitychange",
        () => animate(displayed?.nextChangeMs ?? Infinity),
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
          const gesture = {
            button: event.button,
            ctrl: event.ctrlKey,
            shift: event.shiftKey,
            alt: event.altKey,
          };
          // [LAW:types-are-the-program] A frozen bar shows the handoff's
          // terminal drawing, so a press reaches its terminal controls. A
          // thawed one reaches the view on screen, which native shows only
          // once the page has drawn it.
          if (duty().display === "handoff") {
            const hit = handoff.terminalControl(event.clientX, event.clientY);
            if (hit) tell({ kind: "press", ...hit, ...gesture });
            return;
          }
          // Events belong to the child document. A parent's instanceof check
          // would reject every legitimate child element.
          const item = (event.target as Element | null)?.closest?.<HTMLElement>(
            "[data-run]",
          );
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
      // A bar whose clock runs leaves with its switch animation, frozen on its
      // last picture. The change it left for waits until the handoff thaws it.
      const changed = (leaving?: SwitchAnimation) => {
        owe();
        if (leaving && displayed && duty().clock) freeze(leaving);
      };
      const sessionViews =
        views.get(source.session) ??
        new Set<(leaving?: SwitchAnimation) => void>();
      sessionViews.add(changed);
      views.set(source.session, sessionViews);
      return {
        update(event) {
          if (event.kind === "panelHandoff") {
            const { direction } = event.handoff;
            if (direction === "hold" || direction === "juiced") freeze();
            else settle(() => freezing.set(THAWED));
            handoff.update(event.handoff);
            if (direction === "juiced" && event.handoff.frame)
              tell({
                kind: "presented",
                revision: event.handoff.frame.revision,
              });
          } else if (event.kind === "panelMetrics") {
            metrics = event.metrics;
            remeasure();
          } else if (event.kind === "panelState") {
            // Native orders a returning panel in once this returns, so the
            // page has drawn its latest view before anyone can see it.
            settle(() => presence.set(event.state));
            handoff.present();
          } else if (event.action !== hover) {
            hover = event.action;
            owe();
          }
        },
        dispose() {
          tasks.port1.close();
          tasks.port2.close();
          handoff.close();
          stopWake();
          events.abort();
          resize.disconnect();
          sessionViews.delete(changed);
          if (!sessionViews.size) views.delete(source.session);
          paint = undefined;
          root.unmount();
        },
      };
    },
  });
}
