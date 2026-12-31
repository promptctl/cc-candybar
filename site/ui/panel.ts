import { panelPage } from "../../src/window-app/engine";
import { listeners, type DisplayView, type DescribeControl } from "../../src/window-app/renderer-link";
import type { PanelHandoff, PanelEvent } from "../../src/bar-window/panel-protocol";
import type { Hover } from "../../src/click/gesture";
import type { Cell, Display, InspectionFrame } from "../guide-api";
import type { BarSurface } from "./controls";
import type { Selection } from "./inspect";
import type { Player } from "./player";
import { terminalLink } from "./terminal-link";
import { terminalTheme } from "./grid";
import { snapshot } from "./snapshot";

type PickReading = ((selection: Selection) => void) | null;
type Web = NonNullable<Display["window"]>;
type Press = Extract<PanelEvent, { kind: "press" }>;

function atRun<T extends Pick<Cell, "runs">>(rows: readonly (readonly T[])[], at: Press["at"]) {
  let index = at.run;
  for (const part of rows[at.row] ?? []) {
    if (index < part.runs.length) return part;
    index -= part.runs.length;
  }
  return undefined;
}

// The guide runs the renderer in this process. The panel borrows the fit
// directly, including the precise readings Inspect can explain.
function localView(web: Web, pointer: Hover, pick: PickReading, presented: (frame: InspectionFrame) => void): DisplayView {
  const fit = web.view(pointer);
  const describe: DescribeControl = pick
    ? at => {
        const reading = atRun(fit.fragments, at)?.reading;
        if (!reading) return null;
        const { key, name, id, value } = reading;
        return { kind: "inspect", name, label: "Inspect " + name + " · " + id + " · " + value.trim(),
          select: () => pick({ key, name, id }) };
      }
    : at => {
        const link = atRun(fit.lines, at)?.link;
        return link ? { kind: "action", label: link.label || link.description, title: link.description } : null;
      };
  let committed = false;
  return {
    ...fit, describe,
    commit() {
      if (committed) return;
      committed = true;
      fit.commit();
      presented(fit);
    },
    async activate(press) {
      fit.commit("press");
      return fit.target(press);
    },
    release() {},
  };
}

const now = () => performance.timeOrigin + performance.now();

// A page owns one panel document. A renderer change borrows that document
// until the panel hands the terminal back. A replaced session retires it.
export function embedPanel(frame: HTMLIFrameElement, player: Player) {
  const pane = frame.closest<HTMLElement>(".agent-shell") ?? frame.parentElement!;
  let surface: BarSurface | null = null;
  let pick: PickReading = null;
  const speed = snapshot(1);
  let attached: ReturnType<typeof open> | undefined;
  let outgoing: Display | undefined;
  let turn = 0;
  let revision = 0;
  let rows: number | undefined;
  let watching: AbortSignal | undefined;

  function close() {
    attached?.panel.dispose();
    attached = undefined;
    rows = undefined;
    player.presented.show(undefined);
    frame.hidden = true;
    frame.style.removeProperty("visibility");
    pane.removeAttribute("data-switching");
    pane.style.removeProperty("--footer-height");
  }

  function clear() {
    outgoing = undefined;
    close();
  }

  function leaving() {
    const display = surface?.display;
    if (!display?.destination || !display.transitions || document.hidden || !surface?.visible) return clear();
    outgoing = display;
    pane.setAttribute("data-switching", "");
    if (display.window && attached) {
      attached.changes.changed(display.window.session, display.switchAnimation);
      attached.handoff({ direction: "hold", seed: ++turn });
    }
  }

  function terminalFrame(display: Display) {
    return { rows: display.rows, revision: ++revision };
  }

  function terminalPress(event: Press) {
    if (pick || !surface?.current() || event.revision !== revision) return;
    const cell = atRun(surface.display.lines, event.at);
    const link = cell?.link && terminalLink(cell.link, event);
    if (link) player.follow(surface, link);
  }

  function size() {
    if (!surface || !attached) return;
    const style = getComputedStyle(frame.parentElement!);
    const grid = "metrics" in surface ? surface : undefined;
    const metrics = grid?.metrics ?? {
      width: parseFloat(style.fontSize) * 0.6,
      height: parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5,
    };
    const height = surface.display.window ? rows ?? surface.visible : surface.visible;
    pane.style.setProperty("--footer-height", surface.visible * metrics.height + "px");
    frame.style.height = Math.ceil((grid ? Math.min(grid.room, height) : height) * metrics.height) + "px";
    if (attached.width !== metrics.width || attached.height !== metrics.height) {
      Object.assign(attached, metrics);
      attached.panel.update({ ...attached.source, kind: "panelMetrics", metrics });
    }
  }

  function open(web: Web, lifetime: AbortSignal) {
    const child = frame.contentWindow!;
    const doc = child.document;
    const changes = listeners(() => {});
    const source = { kind: "attachPanel", session: web.session, generation: "guide", attachment: "bar" } as const;
    const page = panelPage({
      now,
      listen: changes.listen,
      warn: reason => player.failed(reason),
      terminalInset: 0,
      switchRate: speed,
      engine: {
        async height() { return surface?.visible ?? 0; },
        async view(_, pointer) {
          lifetime.throwIfAborted();
          const display = surface!.display;
          return localView(display.window!, pointer, pick && (selection => pick?.(selection)), frame => {
            if (display.current()) player.presented.show({ display, frame });
          });
        },
        async paintFailed() {
          // The page also reports the failure directly through panelLost.
          return null;
        },
      },
    });
    frame.hidden = false;
    let sequence = 0;
    const panel = page.attach(child, source, event => {
      if (attached?.source !== source) return;
      switch (event.kind) {
        case "contentHeight":
          rows = event.rows;
          if (surface && "reserve" in surface && surface.display.window) surface.reserve?.(rows);
          size();
          break;
        case "panelActivate": {
          // Inspect takes over immediately, even if a hover refit is
          // waiting for the next display frame with the old controls.
          if (pick || !surface?.current() || lifetime.aborted) return;
          const link = web.link(event.target);
          const lines = player.presented.get()?.frame.lines ?? surface.display.lines;
          const match = lines.flat().find(cell => cell.link?.url === link.url);
          player.follow(surface, match?.link ?? link);
          break;
        }
        case "press":
          terminalPress(event);
          break;
        case "handoffEnded":
          // An instant switch can finish inside show(). Return the
          // document after the panel finishes using its layout.
          queueMicrotask(() => {
            if (attached?.source !== source || event.seed !== turn) return;
            pane.removeAttribute("data-switching");
            if (lifetime.aborted) close();
          });
          break;
        case "panelLost":
          player.failed(event.reason);
          break;
      }
    }, () => ++sequence, 0);
    function handoff(handoff: PanelHandoff) {
      panel.update({ ...source, kind: "panelHandoff", handoff });
    }
    async function reveal() {
      const state = { ...source, kind: "panelState", reason: "guide" } as const;
      await panel.update({ ...state, state: "covered" });
      await panel.ready();
      if (attached?.source === source) await panel.update({ ...state, state: "ready" });
    }
    return { doc, lifetime, changes, source, panel, handoff, reveal, width: 0, height: 0 };
  }

  function expose() {
    attached?.panel.update({ ...attached.source, kind: "panelExposure", exposed: !document.hidden && !frame.hidden });
  }
  function escape(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    const modal = frame.closest<HTMLDialogElement>("dialog:modal");
    if (modal) modal.requestClose();
    else window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  }
  const events = new AbortController();
  frame.contentWindow!.addEventListener("keydown", escape, { signal: events.signal });
  document.addEventListener("visibilitychange", expose, { signal: events.signal });
  player.failures.addEventListener("error", clear, { signal: events.signal });
  const observer = new ResizeObserver(size);
  observer.observe(frame.parentElement!);
  frame.hidden = true;
  return {
    present(next: BarSurface | null, picker: PickReading, rate: number) {
      speed.show(rate);
      const modeChanged = !!pick !== !!picker;
      pick = picker;
      if (!next?.current()) {
        // A partial terminal write withdraws input, but the panel still
        // needs its last viewport for any drawing already in flight.
        if (!outgoing && attached && !attached.lifetime.aborted) frame.style.visibility = "hidden";
        return;
      }
      frame.style.removeProperty("visibility");
      const { display } = next;
      const { window: web, lifetime } = display;
      const changed = surface?.display !== display || modeChanged;
      if (watching !== lifetime) {
        watching?.removeEventListener("abort", leaving);
        watching = lifetime;
        lifetime.addEventListener("abort", leaving, { once: true });
      }
      surface = next;
      const from = outgoing?.destination === lifetime && display.transitions ? outgoing : undefined;
      outgoing = undefined;
      if (!web) {
        if (attached && display.transitions && (from?.window || attached.lifetime.aborted)) {
          frame.hidden = !next.visible;
          expose();
          size();
          if (changed) attached.handoff({ direction: "juiced", frame: terminalFrame(display), seed: turn });
        } else clear();
        return;
      }
      const fresh = attached?.lifetime !== lifetime;
      if (fresh && !next.visible) return clear();
      if (!attached || attached.lifetime !== lifetime) {
        close();
        attached = open(web, lifetime);
      }
      const { doc, changes, handoff, reveal } = attached;
      frame.hidden = !next.visible;
      expose();
      const scheme = frame.closest(".light") ? "light" : "dark";
      if (doc.documentElement.style.colorScheme !== scheme) {
        const { foreground, background } = terminalTheme(scheme === "light");
        const root = doc.documentElement.style;
        root.colorScheme = scheme;
        root.setProperty("--panel-ink", foreground);
        root.setProperty("--panel-paper", background);
        attached.width = 0;
      }
      size();
      if (fresh) {
        if (from) {
          pane.setAttribute("data-switching", "");
          handoff({ direction: "web", frame: terminalFrame(from), seed: ++turn });
        }
        void reveal().catch(error => {
          if (attached?.lifetime === lifetime) player.failed(error);
        });
      } else if (changed) changes.changed(web.session);
    },
    dispose() {
      events.abort();
      observer.disconnect();
      watching?.removeEventListener("abort", leaving);
      clear();
    },
  };
}
