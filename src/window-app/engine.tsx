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
import type { PanelPresence } from "../bar-window/panel-protocol.js";
import { scheduleAnimation } from "./animation-scheduler.js";
import { mountPrismWake } from "./prism-wake.js";
import { preparePalette } from "./paint.js";
import { nothing } from "../utils/nothing.js";
import { FrameRows } from "./rows.js";
import type { RendererBridge } from "./renderer-bridge.js";
import { panelPhase, type PanelFreeze } from "./panel-phase.js";
import { sizeBar, type CellSize } from "./terminal.js";

interface Painter {
  paintNext(): PanelPaint | undefined;
  presented(): PanelPaint;
  restore(): void;
}

// [LAW:types-are-the-program] A view is current for the changes counted when
// it was sampled, until the moment its frame says it next changes. A failed
// read shows its error on one row, which no time changes.
type Sample = {
  readonly revision: number;
  readonly at: number;
  readonly until: number;
} & (
  | { readonly view: PanelView; readonly height: number }
  | { readonly view: undefined; readonly height: 1; readonly error: string }
);

// [LAW:single-enforcer] The page's menu is suppressed once for each document the
// page owns. A press on the spare rows above the bar is a press on the document,
// so the bar cannot be the scope of the listener.
export function suppressPageMenu(
  doc: Document,
  options?: AddEventListenerOptions,
): void {
  doc.addEventListener(
    "contextmenu",
    (event) => event.preventDefault(),
    options,
  );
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
      let sequence = 0;
      let hover: string | null = null;
      let reportedHover: string | null = null;
      let pointer: { x: number; y: number } | undefined;
      let metrics: CellSize | undefined;
      let changes = 0;
      const now = () => window.performance.now();
      const sample = (previous?: Sample): Sample => {
        const revision = (previous?.revision ?? 0) + 1;
        const at = changes;
        const taken = now();
        try {
          const view = engine.view(source.session, {
            gestures: WINDOW_GESTURES,
            hover,
          });
          const height = panelHeight(view.rows, previous?.height ?? 0);
          return {
            revision,
            at,
            until: taken + view.nextChangeMs,
            view,
            height,
          };
        } catch (error) {
          return {
            revision,
            at,
            until: Infinity,
            view: undefined,
            height: 1,
            error: String(error),
          };
        }
      };
      const result = observable.box(sample(), { deep: false });
      const presence = observable.box<PanelPresence>("hidden");
      const freezing = observable.box<PanelFreeze | undefined>(undefined, {
        deep: false,
      });
      // The page's MobX is the renderer's subset, which has no computed. A
      // reader inside an observer still tracks these three boxes.
      const phase = () =>
        panelPhase(presence.get(), freezing.get(), result.get().height);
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
      function installPalette(view: PanelView, current?: PanelPaint) {
        paint?.restore();
        paint = painterOf(view, current);
      }
      // [LAW:single-enforcer] Every input to the phase lands here, and after
      // the first sample at attach only here is the view sampled. A frozen bar
      // samples nothing, so its palette and accepted text stay together until
      // the handoff thaws it.
      function settle(change: () => void = nothing) {
        flushSync(() =>
          runInAction(() => {
            change();
            if (!phase().samples || !stale()) return;
            paint?.restore();
            paint = undefined;
            result.set(sample(result.get()));
          }),
        );
      }
      const redraw = () => {
        changes++;
        settle();
      };
      // [LAW:no-ambient-temporal-coupling] A burst needs one task. An idle
      // panel settles the same debt on return. WebKit suspends animation
      // frames in a hidden document, even when the panel must stay current.
      const tasks = new MessageChannel();
      tasks.port1.onmessage = () => {
        if (owed()) settle();
      };
      const owe = (leaving?: SwitchAnimation) => {
        const pending = owed();
        changes++;
        const { samples } = phase();
        // A hold can arrive before the renderer commits its departure.
        if (leaving && presence.get() === "ready" && result.get().view)
          freeze(leaving);
        else if (samples && !pending) tasks.port2.postMessage(null);
      };
      const freeze = (leaving?: SwitchAnimation) =>
        settle(() =>
          freezing.set({
            departure: freezing.get()?.departure ?? leaving,
          }),
        );
      const handoff = installedHandoff(
        bar,
        () => {
          const { view } = result.get();
          return {
            // The handoff plays over a frozen bar, so it asks whether the
            // panel is on screen, which the page's phase does not say.
            ready: presence.get() === "ready",
            metrics,
            current: paint?.presented() ?? view,
            transitions: view?.transitions === true,
            switchAnimation: freezing.get()?.departure ?? view?.switchAnimation,
          };
        },
        (seed, reason) =>
          tell({ ...source, kind: "handoffEnded", seed, reason }),
      );
      // [LAW:no-ambient-temporal-coupling] Only a live view owns a clock.
      // Its visibility listener and its one outstanding tick end together.
      function animate(until: number) {
        // A return or a visibility change only owes the remaining hold.
        const start = () => scheduleAnimation(child, until - now(), tick);
        const tick = () => {
          if (owed()) return;
          const taken = now();
          const frame = paint?.paintNext();
          if (!frame) return redraw();
          until = taken + frame.nextChangeMs;
          frame.commit?.();
          handoff.present();
          cancel = start();
        };
        let cancel = start();
        const restart = () => {
          cancel();
          cancel = start();
        };
        doc.addEventListener("visibilitychange", restart);
        return () => {
          doc.removeEventListener("visibilitychange", restart);
          cancel();
        };
      }
      const reportPointer = () => {
        const hit =
          pointer &&
          doc
            .elementFromPoint(pointer.x, pointer.y)
            ?.closest<HTMLElement>("[data-run]");
        const action =
          phase().kind !== "frozen" &&
          handoff.webControl(hit?.dataset.motion ?? null)
            ? (hit?.dataset.action ?? null)
            : null;
        if (action === reportedHover) return;
        reportedHover = action;
        tell({ ...source, kind: "panelPointer", action });
      };
      const events = new AbortController();
      const on = { signal: events.signal };
      function Content({
        sample: { view, until },
        phase,
      }: {
        sample: Extract<Sample, { view: PanelView }>;
        phase: ReturnType<typeof panelPhase>;
      }) {
        const { samples, clock } = phase;
        // [LAW:single-enforcer] Native waits for a painted picture on return.
        // Keep an idle or frozen page on its last accepted frame.
        useLayoutEffect(() => {
          if (samples) installPalette(view);
        }, [view, samples]);
        useLayoutEffect(() => {
          if (!clock) return;
          view.commit("presentation");
          handoff.present();
          return animate(until);
        }, [view, clock, until]);
        useWindowPreview(
          clock ? events.signal : undefined,
          view.preview,
          () => ({ bar, rows: view.rows }),
        );
        return (
          <>
            <FrameRows
              rows={view.rows}
              paintable={view.canvas.kind === "sampled"}
            />
            {(clock || phase.kind === "frozen") && (
              <MotionLayer
                surface="panel"
                phase={phase.kind}
                runs={view.rows.flatMap((row) => row.runs)}
              />
            )}
          </>
        );
      }
      const Bar = observer(function Bar() {
        const current = result.get();
        const duty = phase();
        const rows = current.height;
        useLayoutEffect(() => {
          bar.dataset.phase = duty.kind;
        }, [duty]);
        useLayoutEffect(() => {
          tell({ ...source, kind: "contentHeight", rows });
        }, [rows]);
        useLayoutEffect(reportPointer, [current]);
        return current.view ? (
          <Content sample={current} phase={duty} />
        ) : (
          <div role="alert">{current.error}</div>
        );
      });
      flushSync(() => root.render(<Bar />));
      const refit = () => {
        // [LAW:dataflow-not-control-flow] exception: a bar with no width or no
        // rows has nothing to fit, so it keeps its last paint until it has both.
        if (!bar.clientWidth || !bar.clientHeight) return;
        const { view } = result.get();
        if (!phase().samples || !view) return handoff.present();
        // Refit the accepted frame without advancing the clock.
        const previous = paint;
        installPalette(view, previous?.presented());
        // [LAW:no-ambient-temporal-coupling] If the canvas can no longer fit
        // the frame, draw synchronously before the browser can show the
        // older React text restored for measurement.
        if (previous && !paint) redraw();
        else handoff.present();
      };
      // [LAW:single-enforcer] Every refit reports the hover again after it. The rows
      // under a pointer that has not moved change with the cell height, the bar's
      // rows, the fonts, the palette and the display's scale, and a refit can end a
      // switch, so the report comes after it.
      const remeasure = (): void => {
        refit();
        reportPointer();
      };
      // [LAW:one-source-of-truth] The bar's own box is its rows at the cell
      // height, so only its rows and its width move what is painted. The
      // ResizeObserver hears of those.
      const resize = new ResizeObserver(remeasure);
      resize.observe(bar);
      // [LAW:no-ambient-temporal-coupling] A viewport resize moves the bar, which sits
      // at the foot of the viewport, under a pointer that has not moved. The switch
      // is presented first, since presenting can end it, and the hover is reported
      // from the state it leaves.
      const viewportMoved = (): void => {
        handoff.present();
        reportPointer();
      };
      child.addEventListener("resize", viewportMoved, on);
      // [LAW:one-source-of-truth] The canvases are drawn at the display's
      // scale. A move to a display of another scale changes that and nothing
      // in the bar's box, so the scale has its own query, re-armed for the
      // next change.
      const watchScale = (): void => {
        child
          .matchMedia(`(resolution: ${child.devicePixelRatio}dppx)`)
          .addEventListener(
            "change",
            () => {
              // [LAW:no-ambient-temporal-coupling] The next change is armed before
              // the bar is measured, so a measure that throws leaves the scale watched.
              watchScale();
              remeasure();
            },
            { ...on, once: true },
          );
      };
      watchScale();
      doc.fonts.addEventListener("loadingdone", remeasure, on);
      sheet.addEventListener("load", remeasure, on);
      // [LAW:one-source-of-truth] Scrolling moves the viewport over the bar,
      // whose paint and motion stay where they are. What lies under the
      // pointer changes, and a switch in the viewport is presented again, placed
      // from the viewport's box.
      doc.body.addEventListener("scroll", viewportMoved, on);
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
      // [LAW:single-enforcer] The spare rows above the bar lie outside it, so the
      // page suppresses its own menu everywhere, not only over the bar.
      suppressPageMenu(doc, on);
      // [LAW:single-enforcer] A press is one listener on the document. A frozen
      // picture's controls can stand above the bar's box, in the spare rows, where
      // a press lands on the page. A thawed press still reaches only the bar's rows.
      doc.addEventListener(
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
          if (phase().kind === "frozen") {
            const hit = handoff.terminalControl(event.clientX, event.clientY);
            if (hit) tell({ kind: "press", ...hit, ...gesture });
            return;
          }
          // Events belong to the child document. A parent's instanceof check
          // would reject every legitimate child element.
          const { view, revision } = result.get();
          const item = (event.target as Element | null)?.closest?.<HTMLElement>(
            "[data-run]",
          );
          if (
            !item?.parentElement ||
            !view ||
            !handoff.webControl(item.dataset.motion ?? null)
          )
            return;
          event.preventDefault();
          view.commit("press");
          const target = view.target({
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
      const sessionViews =
        views.get(source.session) ??
        new Set<(leaving?: SwitchAnimation) => void>();
      sessionViews.add(owe);
      views.set(source.session, sessionViews);
      return {
        update(event) {
          if (event.kind === "panelHandoff") {
            const { direction } = event.handoff;
            if (direction === "hold" || direction === "juiced") freeze();
            else settle(() => freezing.set(undefined));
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
            sizeBar(bar, metrics);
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
          sessionViews.delete(owe);
          if (!sessionViews.size) views.delete(source.session);
          paint = undefined;
          root.unmount();
        },
      };
    },
  });
}
