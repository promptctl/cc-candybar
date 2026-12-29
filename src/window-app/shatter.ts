import {
  scheduleAnimation,
  type DisplayClock,
} from "../render/animation-scheduler.js";
import { playFrames } from "./animation-scheduler.js";
import { metalCanvas } from "./metal-canvas.js";
import {
  contour,
  measureArt,
  type PanelArtwork,
  type Surface,
} from "./shatter-art.js";
import { rowHeight } from "./shatter-layout.js";
import { shatterMotion, type ShatterStyle } from "./shatter-motion.js";
import { menuMotion } from "./shatter-menu.js";
import { stage } from "./shatter-view.js";

type Fit = ReturnType<ReturnType<typeof measureArt>>;

// One WebGL context for the panel lifetime. Each pass releases its own
// atlases and instance buffers when it finishes or is interrupted.
export function shatterDisplay(bar: HTMLElement, clock: DisplayClock) {
  const doc = bar.ownerDocument;
  const grid = contour(doc);
  const display = stage(doc.createElement("canvas"));
  const overlay = display.canvas;
  overlay.dataset.shatter = "";
  overlay.setAttribute("aria-hidden", "true");
  overlay.style.cssText =
    "position:absolute;inset:0;width:100%;height:100%;pointer-events:none";

  function play(
    previous: PanelArtwork,
    effect: {
      seed: number;
      rate?: number;
      barRows?: readonly number[];
      layout?: "startup" | "menu";
      style?: ShatterStyle;
    },
    complete: () => void,
    failed: (error: Error) => void,
    playback: "prepare" | "play",
    reservedRows: number,
  ) {
    const measure = (view: PanelArtwork) =>
      measureArt(bar, view, effect.barRows, effect.seed, grid, !!effect.layout);
    const captured =
      effect.layout === "startup" ? undefined : measure(previous);
    if (reservedRows) bar.style.minHeight = reservedRows + "lh";
    let before: Surface | undefined;

    let art: Fit;
    let motion: ReturnType<typeof menuMotion> | undefined;
    let cancel: (() => void) | undefined;
    let presenter: ReturnType<typeof metalCanvas> | undefined;
    let holding = false;

    function retire() {
      const active = motion;
      motion = undefined;
      active?.dispose();
    }

    function dispose() {
      cancel?.();
      presenter?.dispose();
      overlay.remove();
      if (reservedRows) bar.style.minHeight = "";
      retire();
      display.clear();
    }

    function draw(elapsed: number) {
      if (!motion || !art.surface) return false;
      const frame = motion.sample(elapsed);
      if (frame.idle && !effect.layout) return false;
      display.paint(frame, before, art.surface);
      // Preview controls occupy real rows and remain interactive.
      art.active.forEach((active, row) => {
        if (!active) display.clearRow(row, art.line / art.viewport.height);
      });
      return !frame.idle;
    }
    function fail(error: unknown) {
      dispose();
      failed(error instanceof Error ? error : Error(String(error)));
    }
    function animate(elapsedMs: number) {
      try {
        if (draw((elapsedMs * (effect.rate ?? 1)) / 1000)) return;
      } catch (error) {
        return fail(error);
      }
      finish();
    }

    function finish() {
      if (holding) return;
      // A full layout owns the whole image. Keep its last frame until
      // the interactive controls have actually produced a replacement.
      if (effect.layout) {
        cancel?.();
        holding = true;
      } else dispose();
      complete();
    }

    function begin() {
      if (cancel) return false;
      const child = doc.defaultView!;
      const start = () => {
        const host = child.webkit?.messageHandlers;
        if (
          effect.layout &&
          art.active.every(Boolean) &&
          host?.displayFrame &&
          host.metalFrame
        )
          presenter = metalCanvas(child, host.metalFrame, display);
        cancel = playFrames(
          clock,
          host?.displayFrame,
          animate,
          fail,
          presenter?.submit,
        );
      };
      // AppKit can order in the covered startup before WebKit is ready
      // to paint it. Let the page take that first turn at time zero.
      if (playback === "prepare") cancel = scheduleAnimation(clock, 0, start);
      else start();
      return true;
    }

    return {
      dispose,
      begin,
      finish,
      reservedRows,
      get holding() {
        return holding;
      },
      covers: (row: number) => art?.active[row],
      present(view: PanelArtwork) {
        // A full transition owns the fitted pieces until the newest bar
        // is revealed. A changed label must not trigger a replay from t=0.
        if (art && effect.layout) {
          // Keep the bar baseline fixed when the terminal itself resizes.
          const { width, height } = bar.getBoundingClientRect();
          const scale =
            parseFloat(doc.defaultView!.getComputedStyle(bar).lineHeight) /
            rowHeight;
          art.viewport = {
            ...art.viewport,
            width,
            height,
            scale,
            top: art.origin.bottom - height / scale,
          };
          display.resize(art.viewport);
          if (!cancel) draw(0);
          return true;
        }
        const next = measure(view)(art?.surface);
        if (!next.surface) return false;
        if (art?.surface?.segments !== next.surface.segments) {
          // Both sides share a baseline. Cut the old labels only once,
          // after the new row count and width have fixed the origin.
          if (captured) {
            before = captured(next.surface, next.origin).surface;
            if (!before) return false;
          }
          retire();
          motion =
            effect.layout === "menu"
              ? menuMotion(
                  before?.labels ?? [],
                  next.surface.labels,
                  effect.seed,
                  effect.style,
                )
              : shatterMotion(
                  before?.segments ?? [],
                  next.surface.segments,
                  effect.seed,
                  effect.style,
                );
          if (!motion) return false;
        }
        display.resize(next.viewport);
        art = next;
        if (!cancel) {
          bar.append(overlay);
          // Compile and draw before starting the clock. The host can
          // also request this picture before it orders the window in.
          draw(0);
          if (playback === "play") begin();
        }
        return true;
      },
    };
  }
  return { play, dispose: display.dispose };
}
