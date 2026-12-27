import { motionFailure } from "../render/paint-failure.js";
import type { SwitchAnimation } from "../config/animation-settings.js";
import { motionPanel, panelDevice, type Content } from "./motion-panel.js";
import { panelHeight, type PanelPaint } from "../bar-window/page-engine.js";
import type {
  PanelPresence,
  PanelHandoff,
} from "../bar-window/panel-protocol.js";
import { animatePanel } from "./animation-scheduler.js";
import { panelRefresh } from "./panel-refresh.js";
import type { CellSize } from "./cell.js";
import {
  listeners,
  receiveChanges,
  remoteViews,
  type DisplayView,
} from "./renderer-link.js";
import type { RendererBridge } from "./renderer-bridge.js";
import { panelPhase, type PanelFreeze } from "./panel-phase.js";
// [LAW:types-are-the-program] A view is current for the changes counted when
// it was sampled, until the moment its frame says it next changes. A failed
// read shows its error on one row, which no time changes.
type Sample = {
  readonly revision: number;
  readonly at: number;
  readonly until: number;
} & (
  | { readonly view: DisplayView; readonly height: number }
  | { readonly view: undefined; readonly height: 0 | 1; readonly error: string }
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
  // Transport failures can only be reported locally.
  const warn = (reason: string): void => console.warn(reason);
  const { toRenderer } = window.webkit.messageHandlers;
  const now = () => window.performance.timeOrigin + window.performance.now();
  const device = panelDevice(window);
  const engine = remoteViews((text) => toRenderer.postMessage(text), now, warn);
  const { listen, changed } = listeners((sessions) => {
    engine
      .watch(sessions)
      .catch((error) => warn(`Panel watch failed: ${String(error)}`));
  });
  window.receiveLink = receiveChanges(changed);
  bridge.bind({
    // [LAW:effects-at-boundaries] A follower needs the first nonempty
    // height before it can locate the bar. Measurement commits no picture.
    measure(source, tell) {
      let stopped = false;
      let busy = false;
      let dirty = false;
      const close = () => {
        stopped = true;
        stop();
      };
      const measure = async () => {
        dirty = true;
        if (busy) return;
        busy = true;
        while (dirty && !stopped) {
          dirty = false;
          let rows: number;
          try {
            rows = await engine.height(source.session);
          } catch (error) {
            warn(String(error));
            rows = 1;
          }
          if (stopped || dirty) continue;
          tell({ ...source, kind: "contentHeight", rows });
          if (rows) close();
        }
        busy = false;
      };
      const request = () => {
        measure().catch((error) => warn(String(error)));
      };
      const stop = listen(source.session, request);
      request();
      return close;
    },
    attach(child, source, tell, nextPress, previousRows) {
      const events = new AbortController();
      const doc = child.document;
      doc.title = "Claude Code statusline";
      const sheet = doc.createElement("link");
      sheet.rel = "stylesheet";
      sheet.href = new URL("panel.css", document.baseURI).href;
      // A returning child has no prior stylesheet. Wait for its first
      // layout before native orders the picture in.
      const styled = new Promise<void>((resolve, reject) => {
        events.signal.addEventListener("abort", () => resolve(), {
          once: true,
        });
        sheet.onload = () => resolve();
        sheet.onerror = () => reject(new Error("Could not load panel.css"));
      });
      doc.head.append(sheet);
      const bar = doc.createElement("main");
      doc.body.append(bar);
      let hover: string | null = null;
      let reportedHover: string | null = null;
      let pointer: { x: number; y: number } | undefined;
      let metrics: CellSize | undefined;
      const sample = async (previous: Sample, at: number): Promise<Sample> => {
        const revision = previous.revision + 1;
        try {
          const view = await engine.view(source.session, hover);
          const height = panelHeight(
            view.rows,
            previous.revision ? previous.height : previousRows,
          );
          return {
            revision,
            at,
            until: view.sampledAt + view.nextChangeMs,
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

      let result: Sample = {
        revision: 0,
        at: -1,
        until: Infinity,
        height: 0,
        view: undefined,
        error: "",
      };
      let presence: PanelPresence = "hidden";
      let freezing: PanelFreeze | undefined;
      let transfer: PanelHandoff | undefined;
      const phase = () => panelPhase(presence, freezing, result.height);
      let panel: ReturnType<typeof motionPanel> | undefined;
      let sampled: PanelPaint | undefined;
      let cancel = () => {};
      let failed = false;
      let opened = false;
      const fault = (error: unknown) => {
        if (failed || events.signal.aborted) return;
        failed = true;
        cancel();
        const warning = motionFailure(error);
        engine
          .paintFailed(source.session, warning)
          .catch((e) => warn(String(e)));
        if (opened)
          tell({ ...source, kind: "panelLost", reason: warning.line });
      };
      const on = { signal: events.signal };
      const tasks = new MessageChannel();
      const refresh = panelRefresh<Sample>({
        now,
        phase,
        sample,
        closed: () => events.signal.aborted || failed,
        displayed: () => result,
        display(next) {
          const previous = result;
          result = next;
          sampled = undefined;
          if (!previous.revision || next.height !== previous.height)
            tell({ ...source, kind: "contentHeight", rows: next.height });
          show();
          previous.view?.release();
        },
        post: () => tasks.port2.postMessage(null),
      });
      tasks.port1.onmessage = () => {
        if (refresh.owed()) refresh.settle();
      };
      let heldByHost = false;
      function freeze(leaving?: SwitchAnimation) {
        freezing = { departure: freezing?.departure ?? leaving };
        show();
      }
      const reportPointer = () => {
        const hit = pointer && panel?.hit(pointer.x, pointer.y);
        const action = phase().kind === "frozen" ? null : (hit?.action ?? null);
        bar.style.cursor = hit?.activate ? "pointer" : "";
        if (action === reportedHover) return;
        reportedHover = action;
        tell({ ...source, kind: "panelPointer", action });
      };
      function animate(view: DisplayView, until: number) {
        let pending: (() => void) | undefined;
        const stopClock = animatePanel(child, now, until, () => {
          if (refresh.owed() || !panel) return;
          if (view.canvas.kind === "sampled") {
            const next = view.canvas.sample();
            if (next) {
              pending?.();
              pending = panel.beforeFrame(() => {
                pending = undefined;
                if (result.view !== view || !phase().clock || refresh.owed())
                  return;
                sampled = next;
                submit(next.commit);
              });
              return next.nextChangeMs;
            }
          }
          refresh.changed();
          refresh.settle();
          return;
        });
        return () => {
          stopClock();
          pending?.();
        };
      }
      function submit(accepted?: () => void) {
        if (!panel || !result.revision || failed) return;
        const { view, revision } = result;
        const content: Content = view ?? {
          rows: [
            { runs: [{ text: result.error, attrs: [], clickable: false }] },
          ],
          transitions: false,
          activate: async () => undefined,
        };
        let acknowledged = false;
        try {
          panel.present({
            revision,
            selection: source.session,
            view: freezing?.departure
              ? { ...content, switchAnimation: freezing.departure }
              : content,
            sample: sampled?.rows,
            cell: metrics ?? defaultCell,
            ready: presence === "ready",
            frozen: !!freezing,
            accepted() {
              if (!acknowledged) {
                acknowledged = true;
                accepted?.();
              }
              reportPointer();
            },
          });
        } catch (error) {
          fault(error);
        }
      }
      // A direct, offscreen peer has no terminal metrics. Production
      // replaces this with the actual grid before ordering the panel in.
      const defaultCell = { width: 8, height: 16 };
      function show() {
        cancel();
        const duty = phase();
        bar.dataset.phase = duty.kind;
        const { view, until } = result;
        submit(() => {
          if (!view || !duty.clock || !phase().clock) return;
          view.commit("presentation");
          cancel = animate(view, until);
        });
      }
      function remeasure() {
        try {
          panel?.refresh();
        } catch (error) {
          fault(error);
        }
      }
      let width = bar.clientWidth;
      const resize = new ResizeObserver(() => {
        if (width === bar.clientWidth) return;
        width = bar.clientWidth;
        remeasure();
      });
      resize.observe(bar);
      const viewportMoved = () => {
        panel?.moved();
        reportPointer();
      };
      child.addEventListener("resize", viewportMoved, on);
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

      // [LAW:one-source-of-truth] Scrolling moves the viewport over the bar,
      // whose paint and motion stay where they are. What lies under the
      // pointer changes, and a switch in the viewport is presented again, placed
      // from the viewport's box.
      doc.body.addEventListener("scroll", viewportMoved, on);
      child
        .matchMedia("(prefers-color-scheme: dark)")
        .addEventListener("change", remeasure, on);
      // [LAW:one-source-of-truth] A menu can grow into spare rows under
      // a stationary pointer. Track its position across the viewport.
      doc.addEventListener(
        "pointermove",
        (event) => {
          pointer = { x: event.clientX, y: event.clientY };
          reportPointer();
        },
        on,
      );
      doc.documentElement.addEventListener(
        "pointerleave",
        () => {
          pointer = undefined;
          reportPointer();
        },
        on,
      );
      let presses = Promise.resolve();
      // [LAW:single-enforcer] The spare rows above the bar lie outside it, so the
      // page suppresses its own menu everywhere, not only over the bar.
      suppressPageMenu(doc, on);
      // [LAW:single-enforcer] A press is one listener on the document. A frozen
      // picture's controls can stand above the bar's box, in the spare rows, where
      // a press lands on the page. A thawed press still reaches only the bar's rows.
      doc.addEventListener(
        "pointerdown",
        (event) => {
          if (presence !== "ready") return;
          const gesture = {
            button: event.button,
            ctrl: event.ctrlKey,
            shift: event.shiftKey,
            alt: event.altKey,
          };
          const hit = panel?.hit(event.clientX, event.clientY);
          if (!hit?.activate) return;
          if (phase().kind === "frozen") {
            if (hit.terminal !== undefined)
              tell({
                kind: "press",
                revision: hit.terminal,
                at: hit.at,
                ...gesture,
              });
            return;
          }
          event.preventDefault();
          const { revision } = hit;
          const sequence = nextPress();
          const target = hit.activate(gesture);
          // [LAW:no-ambient-temporal-coupling] Capture the view at pointer-down. Deliver replies in press
          // order even when a replacement becomes current in between.
          presses = presses
            .then(async () => {
              const action = await target;
              if (action !== undefined && !events.signal.aborted)
                tell({
                  ...source,
                  kind: "panelActivate",
                  revision,
                  sequence,
                  target: action,
                });
            })
            .catch((error) => warn(String(error)));
        },
        on,
      );
      const stop = listen(source.session, (leaving) => {
        // A renderer departure can precede the host hold. Its replacement
        // cancels that early freeze, but cannot end an actual host handoff.
        if (leaving && presence === "ready" && result.view) {
          refresh.changed();
          freeze(leaving);
        } else {
          refresh.owe();
          if (!heldByHost && freezing) {
            freezing = undefined;
            refresh.settle();
            show();
          }
        }
      });

      async function accepted() {
        if (!failed && panel && result.revision) await panel.settled();
        if (failed) throw Error("Motion panel unavailable");
      }
      return {
        async ready() {
          try {
            await styled;
            if (events.signal.aborted) return;
            const [gpu] = await Promise.all([
              device(),
              doc.fonts.load('12px "Candybar Powerline"', "\uE0B0"),
              refresh.current(),
            ]);
            if (events.signal.aborted) return;
            panel = motionPanel(
              bar,
              gpu,
              (seed, reason) =>
                tell({ ...source, kind: "handoffEnded", seed, reason }),
              fault,
            );
            if (transfer) panel.handoff(transfer);
            show();
            await accepted();
            opened = true;
          } catch (error) {
            fault(error);
            throw error;
          }
        },
        async update(event) {
          if (event.kind === "panelHandoff") {
            transfer = event.handoff;
            const { direction, frame } = transfer;
            heldByHost = direction === "hold" || direction === "juiced";
            if (heldByHost) freezing ??= { departure: undefined };
            else freezing = undefined;
            panel?.handoff(transfer);
            show();
            refresh.settle();
            await accepted();
            if (direction === "juiced" && frame && !events.signal.aborted)
              tell({ kind: "presented", revision: frame.revision });
          } else if (event.kind === "panelMetrics") {
            metrics = event.metrics;
            show();
            await accepted();
          } else if (event.kind === "panelState") {
            const change = () => {
              if (events.signal.aborted) return;
              presence = event.state;
              show();
              refresh.settle();
            };
            if (event.state === "ready") await refresh.ready(change);
            else change();
            await accepted();
          } else if (event.action === reportedHover && event.action !== hover) {
            hover = event.action;
            refresh.owe();
          }
        },
        dispose() {
          events.abort();
          cancel();
          tasks.port1.close();
          tasks.port2.close();
          resize.disconnect();
          stop();
          panel?.dispose();
          result.view?.release();
          doc.body.replaceChildren();
        },
      };
    },
  });
}
