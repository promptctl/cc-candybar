import { loadBarFonts } from "./fonts.js";
import {
  switchName,
  type SwitchAnimation,
} from "../config/animation-settings.js";
import type { PanelHandoff } from "../bar-window/panel-protocol.js";
import { panelPointer } from "./pointer.js";
import {
  controls,
  device,
  layoutShatter,
  menuShatter,
  type Control,
  type Effect,
} from "./controls.js";
import { panelHeight, type PanelPaint } from "../bar-window/page-engine.js";
import type { PanelPresence } from "../bar-window/panel-protocol.js";
import { animatePanel } from "./animation-scheduler.js";
import { panelRefresh } from "./panel-refresh.js";
import {
  listeners,
  receiveChanges,
  remoteViews,
  type DisplayView,
} from "./renderer-link.js";
import type { RendererBridge, RendererPage } from "./renderer-bridge.js";
import { panelPhase, type PanelFreeze } from "./panel-phase.js";
import { sizeBar, type CellSize } from "./terminal.js";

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

// [LAW:types-are-the-program] A covered panel holds its painters. When it
// returns, the newest view releases those painters before input comes back.
type Exposure =
  | { kind: "exposed" }
  | { kind: "occluded" | "refreshing"; resume: () => void }
  | { kind: "painting" };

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
  const engine = remoteViews((text) => toRenderer.postMessage(text), now, warn);
  const { listen, changed } = listeners((sessions) => {
    engine
      .watch(sessions)
      .catch((error) => warn(`Panel watch failed: ${String(error)}`));
  });
  window.receiveLink = receiveChanges(changed);
  bridge.bind(panelPage({ engine, listen, now, warn }));
}

// The host supplies a document, cell metrics and access to fitted views.
// Both the related WebKit window and the guide embed this entire page.
export function panelPage({
  engine,
  listen,
  now,
  warn,
  terminalInset,
  switchRate,
}: {
  engine: Pick<
    ReturnType<typeof remoteViews>,
    "height" | "view" | "paintFailed"
  >;
  listen: ReturnType<typeof listeners>["listen"];
  now(): number;
  warn(reason: string): void;
  terminalInset?: number;
  switchRate?: { get(): number; subscribe(changed: () => void): () => void };
}): RendererPage {
  return {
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

      let metrics: CellSize = { width: 8, height: 16 };
      sizeBar(bar, metrics);
      const sample = async (previous: Sample, at: number): Promise<Sample> => {
        const revision = previous.revision + 1;
        try {
          const view = await engine.view(source.session, pointer.read());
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
      let current: Sample = {
        revision: 0,
        at: -1,
        until: Infinity,
        height: 0,
        view: undefined,
        error: "",
      };
      let presence: PanelPresence = "hidden";
      let exposure: Exposure = { kind: "exposed" };
      let freezing: PanelFreeze | undefined;
      const phase = () =>
        panelPhase(
          presence,
          current.revision ? freezing : undefined,
          current.height,
          exposure.kind === "occluded",
        );
      let panel: ReturnType<typeof controls> | undefined;
      let paint: PanelPaint | undefined;
      let command: PanelHandoff | undefined;
      let terminal: PanelHandoff["frame"];
      let playing: Effect | undefined;
      let erasing = false;
      const stopRate = switchRate?.subscribe(() => {
        if (playing || (erasing && command)) panel?.playback(switchRate.get());
      });
      let finished: number | undefined;
      let handledPreview: number | undefined;
      let previewing: Effect | undefined;
      let startedEntrance = false;
      let menu: DisplayView["menu"] | undefined;
      let menuChanges = 0;
      let stopAnimation = () => {};
      let live: DisplayView | undefined;
      let presented = false;
      let completion = Promise.withResolvers<void>();
      let acceptedOnce = false;
      const reduced = child.matchMedia("(prefers-reduced-motion: reduce)");
      function failed(error: Error) {
        if (!acceptedOnce) completion.reject(error);
        else completion.resolve();
        tell({ ...source, kind: "panelLost", reason: String(error) });
        engine
          .paintFailed(source.session, { why: "refused", line: String(error) })
          .catch((error) => warn(String(error)));
      }
      function accepted() {
        // [LAW:no-ambient-temporal-coupling] A newer invalidation can arrive
        // after a reveal sample and before its pixels reach the display.
        if (exposure.kind === "painting" && (!refresh.owed() || freezing))
          exposure = { kind: "exposed" };
        completion.resolve();
        if (erasing) {
          if (panel?.idle()) {
            erasing = false;
            terminal = undefined;
            show();
          }
          pointer.recheck();
          return;
        }
        if (previewing && panel?.idle()) {
          const layout = previewing.layout;
          previewing = undefined;
          queueMicrotask(() => {
            if (events.signal.aborted || playing || previewing) return;
            // The hidden status clock was stopped for the whole transition.
            // Read one current view instead of replaying expired samples.
            if (layout && phase().clock && now() >= current.until) redraw();
            else present();
          });
        }
        if (!presented) {
          presented = true;
          if (terminal && command?.direction === "juiced")
            tell({ kind: "presented", revision: terminal.revision });
          else if (
            terminal &&
            command?.direction === "web" &&
            presence === "ready"
          ) {
            // The terminal snapshot reached a panel that was already
            // visible. Resume the switch now that its source is on screen.
            const pending = command;
            queueMicrotask(() => {
              if (!events.signal.aborted && command === pending && !playing)
                show();
            });
          } else if (
            !terminal &&
            phase().clock &&
            current.view &&
            live !== current.view
          ) {
            if (previewing?.layout) current.view.commit("covered");
            else {
              live = current.view;
              live.commit("presentation");
              stopAnimation = animate(current.until);
            }
          }
        }
        if (playing !== undefined && panel?.idle()) {
          const { seed } = playing;
          playing = undefined;
          finished = seed;
          command = undefined;
          tell({ ...source, kind: "handoffEnded", seed, reason: "complete" });
          if (!terminal)
            queueMicrotask(() => {
              if (!events.signal.aborted && !command) present();
            });
        }
        pointer.recheck();
      }
      function endOccludedHandoff() {
        const pending = command;
        if (
          !pending?.frame ||
          (pending.direction !== "web" && pending.direction !== "juiced")
        )
          return;
        finished = pending.seed;
        command = undefined;
        playing = undefined;
        terminal = undefined;
        erasing = false;
        heldByHost = false;
        freezing = undefined;
        tell({
          ...source,
          kind: "handoffEnded",
          seed: pending.seed,
          reason: "panel is occluded",
        });
      }
      let reportedRows: number | undefined;
      function show() {
        if (
          exposure.kind === "exposed" &&
          phase().clock &&
          !terminal &&
          !command &&
          !playing &&
          !previewing &&
          panel?.deferShow(present)
        )
          return;
        present();
      }
      function present() {
        if (
          events.signal.aborted ||
          exposure.kind === "occluded" ||
          exposure.kind === "refreshing"
        )
          return false;
        displayPanel();
        if (!current.revision) return true;
        // Revealing the controls or interrupting a menu can return rows
        // to the terminal without sampling another view.
        const rows = Math.max(current.height, panel?.reservedRows() ?? 0);
        if (reportedRows !== rows) {
          reportedRows = rows;
          tell({ ...source, kind: "contentHeight", rows });
        }
        return true;
      }
      function displayPanel() {
        if (!panel || !current.revision) return;
        const view = current.view;
        const next = command;
        const preview =
          !next && phase().clock && view?.preview?.sequence !== handledPreview
            ? view?.preview
            : undefined;
        if (erasing && (!preview || !previewing)) return;
        let effect = playing;
        if (next?.frame && next.direction !== "hold" && playing === undefined) {
          const id = switchName(
            next.direction === "web" ? "webkit" : "ansi",
            freezing?.departure ?? view?.switchAnimation,
          );
          if (!view?.transitions || !id || reduced.matches) {
            finished = next.seed;
            command = undefined;
            tell({
              ...source,
              kind: "handoffEnded",
              seed: next.seed,
              reason: "motion disabled",
            });
          } else if (
            next.direction === "web" &&
            id === "shatter" &&
            (terminal !== next.frame || !presented)
          ) {
            // Capture the actual Juiced revision even when native visibility
            // arrives before the frame or a previous WebKit view is present.
            terminal = next.frame;
          } else if (presence === "ready") {
            if (id === "backspaceOut" && terminal) {
              erasing = true;
              panel.show(terminal.rows, terminal.rows, metrics.width, {
                id: "erase",
                seed: next.seed,
                rate: switchRate?.get(),
              });
              return;
            }
            terminal = next.direction === "juiced" ? next.frame : undefined;
            playing = effect = { id, seed: next.seed, rate: switchRate?.get() };
          } else if (next.direction === "web") terminal = next.frame;
        }
        if (preview) {
          handledPreview = preview.sequence;
          if (preview.kind === "impact" && !reduced.matches) {
            previewing = preview;
          } else if (!previewing?.layout) {
            // Glyph rows carry their own animation even when the click
            // came from a different surface.
            previewing = undefined;
          }
          erasing = previewing?.id === "backspaceOut";
        }
        // The native host asks for a first picture before ordering the
        // window in. Prepare the startup material under that cover.
        const startupSeed = startedEntrance ? undefined : view?.startupSeed;
        const shatterEnabled = view?.transitions && !reduced.matches;
        if (shatterEnabled && menu === undefined) panel.prepareShatter();
        if (
          view &&
          (phase().clock || (startupSeed !== undefined && !freezing)) &&
          view.rows.some((row) => row.role === "bar")
        ) {
          const navigated = menu !== undefined && view.menu !== menu;
          menu = view.menu;
          if (!shatterEnabled) {
            if (previewing?.layout) previewing = undefined;
          } else if (
            !next &&
            !terminal &&
            view.preview?.kind !== "impact" &&
            (startupSeed !== undefined || navigated)
          ) {
            if (startupSeed !== undefined) {
              startedEntrance = true;
              previewing = layoutShatter("startup", startupSeed);
            } else {
              previewing = menuShatter(source.session, menuChanges++);
            }
          }
        }
        if (!next && previewing) effect = previewing;
        const rows = terminal?.rows ??
          paint?.rows ?? [
            {
              runs: [
                {
                  text: current.view ? "" : current.error,
                  attrs: [],
                  clickable: false,
                },
              ],
            },
          ];
        // A covered revision still replaces the live view, but has no
        // visible controls to fit. accepted() draws the latest one on reveal.
        if (effect?.layout && panel.covers(effect, rows)) {
          if (phase().clock && panel.startPrepared()) view?.commit("covered");
          return;
        }
        if (presented && acceptedOnce)
          completion = Promise.withResolvers<void>();
        presented = false;
        panel.show(
          rows,
          terminal?.rows ?? view?.rows,
          terminal ? metrics.width : undefined,
          erasing && effect ? { ...effect, id: "erase" } : effect,
          effect?.layout === "startup" && !phase().clock ? "prepare" : "play",
          terminal ? undefined : view?.describe,
        );
        if (!rows.length) {
          if (exposure.kind === "painting") exposure = { kind: "exposed" };
          completion.resolve();
        }
      }
      // WebKit suspends animation frames in a hidden document. A posted
      // change still needs to reach a returning panel before its first press.
      const tasks = new MessageChannel();
      const refresh = panelRefresh({
        now,
        phase,
        sample,
        closed: () => events.signal.aborted,
        displayed: () => current,
        beforeFrame: (draw, discard) =>
          exposure.kind === "exposed" && !previewing && !command && live
            ? panel?.beforeRefit(draw, discard)
            : undefined,
        display(next) {
          const previous = current;
          stopAnimation();
          live = undefined;
          current = next;
          paint = current.view;
          resumeControls();
          bar.dataset.phase = phase().kind;
          show();
          previous.view?.release();
        },
        post: () => tasks.port2.postMessage(null),
      });
      function resumeControls() {
        if (exposure.kind !== "refreshing") return false;
        const { resume } = exposure;
        exposure = { kind: "painting" };
        sizeBar(bar, metrics);
        resume();
        return true;
      }
      function settle() {
        bar.dataset.phase = phase().kind;
        if (!phase().clock) {
          pointer.recheck();
          stopAnimation();
          live = undefined;
        }
        refresh.settle();
      }
      function expose(exposed: boolean) {
        if (!panel) return;
        if (!exposed) {
          if (exposure.kind === "occluded") return;
          const resume =
            exposure.kind === "refreshing" ? exposure.resume : panel.suspend();
          exposure = { kind: "occluded", resume };
          // [LAW:no-ambient-temporal-coupling] A reply already in flight
          // belongs to the covered visit even if it lands after uncover.
          refresh.changed();
          completion.resolve();
          endOccludedHandoff();
          settle();
          return;
        }
        if (exposure.kind !== "occluded") return;
        exposure = { kind: "refreshing", resume: exposure.resume };
        settle();
        if (!phase().samples) {
          // A renderer handoff already owns an explicit frozen picture.
          resumeControls();
          show();
        }
      }
      const redraw = () => {
        refresh.changed();
        settle();
      };
      tasks.port1.onmessage = () => {
        if (refresh.owed()) settle();
      };
      let heldByHost = false;
      function freeze(leaving?: SwitchAnimation) {
        freezing = { departure: freezing?.departure ?? leaving };
        settle();
        if (resumeControls()) show();
      }
      // [LAW:no-ambient-temporal-coupling] Only a live view owns a clock.
      // Its visibility listener and its one outstanding tick end together.
      function animate(until: number) {
        return animatePanel(child, now, until, () => {
          if (refresh.owed()) return;
          const canvas = live?.canvas;
          const frame =
            canvas?.kind === "sampled" ? canvas.sample() : undefined;
          if (!frame) {
            redraw();
            return;
          }
          paint = frame;
          if (playing === undefined && !terminal && panel) {
            const sample = () => phase().clock && paint === frame && present();
            if (!panel.deferShow(sample)) panel.sample(sample);
          }
          return frame.nextChangeMs;
        });
      }
      const on = { signal: events.signal };
      const pointer = panelPointer(
        bar,
        (x, y) =>
          exposure.kind === "exposed" && phase().clock && !terminal
            ? panel?.hit(x, y)
            : undefined,
        () => refresh.owe(),
        on,
      );
      reduced.addEventListener(
        "change",
        () => {
          if (reduced.matches) {
            playing = undefined;
            erasing = false;
            terminal = undefined;
            previewing = undefined;
          }
          show();
        },
        on,
      );
      const remeasure = () => {
        if (exposure.kind === "exposed" || exposure.kind === "painting")
          panel?.refit();
      };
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
      child
        .matchMedia("(prefers-color-scheme: dark)")
        .addEventListener("change", remeasure, on);
      let presses = Promise.resolve();
      // [LAW:single-enforcer] The spare rows above the bar lie outside it, so the
      // page suppresses its own menu everywhere, not only over the bar.
      suppressPageMenu(doc, on);
      // [LAW:single-enforcer] A press is one listener on the document. A frozen
      // picture's controls can stand above the bar's box, in the spare rows, where
      // a press lands on the page. A thawed press still reaches only the bar's rows.
      function press(
        event: MouseEvent,
        hit: Control | undefined,
        down?: PointerEvent,
      ) {
        if (presence !== "ready" || exposure.kind !== "exposed") return;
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
        if (previewing && !panel?.finishMenu()) {
          previewing = undefined;
          erasing = false;
          show();
        }
        event.stopPropagation();
        if (!hit?.clickable) return;
        if (terminal) {
          if (command?.direction === "juiced" || freezing)
            tell({
              kind: "press",
              revision: terminal.revision,
              at: hit.at,
              ...gesture,
            });
          return;
        }
        const { view, revision } = current;
        if (!view || freezing) return;
        event.preventDefault();
        if (hit.inspect) return hit.inspect.select();
        if (down) pointer.press(down, hit);
        const sequence = nextPress();
        const target = view.activate({
          kind: "press",
          revision,
          at: hit.at,
          ...gesture,
        });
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
      }
      doc.addEventListener(
        "pointerdown",
        (event) =>
          press(event, panel?.hit(event.clientX, event.clientY), event),
        { ...on, capture: true },
      );
      // Keyboard and assistive activation have no pointer-down. Resolve the
      // focused label against the same visible picture as a pointer press.
      bar.addEventListener(
        "click",
        (event) => {
          if (event.detail !== 0) return;
          const target = event.target as HTMLElement;
          if (!target.matches(".row button:enabled")) return;
          press(event, panel?.control(target));
        },
        on,
      );
      const stop = listen(source.session, (leaving) => {
        // A renderer departure can precede the host hold. Its replacement
        // cancels that early freeze, but cannot end an actual host handoff.
        if (leaving && presence === "ready" && current.view) {
          refresh.changed();
          freeze(leaving);
        } else {
          refresh.owe();
          if (!heldByHost && freezing) {
            freezing = undefined;
            settle();
          }
        }
      });
      return {
        async ready() {
          await styled;
          if (events.signal.aborted) return;
          await loadBarFonts(doc);
          if (events.signal.aborted) return;
          const gpu = await device();
          if (events.signal.aborted) return;
          panel = controls(bar, gpu, accepted, failed, child, terminalInset);
          if (current.revision) show();
          await refresh.current();
          await completion.promise;
          acceptedOnce = true;
        },
        update(event): void | Promise<void> {
          if (event.kind === "panelHandoff") {
            const next = event.handoff;
            if (
              next.seed === finished ||
              (next.direction === "cancel" && next.seed !== command?.seed)
            )
              return;
            if (
              exposure.kind !== "occluded" &&
              playing?.seed === next.seed &&
              next.direction === "juiced" &&
              next.frame
            ) {
              terminal = next.frame;
              command = next;
              show();
              return;
            }
            previewing = undefined;
            command = next.direction === "cancel" ? undefined : next;
            terminal = undefined;
            playing = undefined;
            erasing = false;
            heldByHost =
              next.direction === "hold" || next.direction === "juiced";
            if (heldByHost) freeze();
            else {
              freezing = undefined;
              settle();
            }
            if (exposure.kind === "occluded") endOccludedHandoff();
            show();
          } else if (event.kind === "panelExposure") {
            expose(event.exposed);
          } else if (event.kind === "panelMetrics") {
            metrics = event.metrics;
            if (exposure.kind === "occluded" || exposure.kind === "refreshing")
              return;
            // [LAW:one-source-of-truth] The terminal's cell sizes every row,
            // once per change of it. The viewport may still hold the rows of
            // an earlier frame and never sizes the type.
            if (terminal) {
              sizeBar(bar, metrics);
              show();
            } else if (panel) {
              return panel.refit(() => sizeBar(bar, metrics));
            } else sizeBar(bar, metrics);
          } else if (event.kind === "panelState") {
            const showState = () => {
              if (events.signal.aborted) return;
              presence = event.state;
              settle();
              if (presence === "ready") show();
            };
            if (event.state === "ready" && exposure.kind === "occluded") {
              showState();
              return;
            }
            if (event.state === "ready")
              return Promise.resolve(refresh.ready(showState)).then(
                () => completion.promise,
              );
            showState();
          }
        },
        dispose() {
          tasks.port1.close();
          stopRate?.();
          tasks.port2.close();
          completion.resolve();
          stopAnimation();
          events.abort();
          refresh.settle();
          stop();
          panel?.dispose();
          current.view?.release();
          sheet.remove();
          doc.body.replaceChildren();
        },
      };
    },
  };
}
