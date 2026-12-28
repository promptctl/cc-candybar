import { animatePanel } from "./animation-scheduler.js";
import {
  contour,
  measureArt,
  type PanelArtwork,
  type Surface,
} from "./shatter-art.js";
import { shatterMotion, type ShatterStyle } from "./shatter-motion.js";
import { stage } from "./shatter-view.js";

type Fit = ReturnType<ReturnType<typeof measureArt>>;

// One WebGL context for the panel lifetime. Each pass releases its own
// atlases and instance buffers when it finishes or is interrupted.
export function shatterDisplay(bar: HTMLElement) {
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
      barRows?: readonly number[];
      layout?: "startup" | "menu";
      style?: ShatterStyle;
    },
    now: () => number,
    complete: () => void,
    failed: (error: Error) => void,
    playback: "prepare" | "play",
  ) {
    const measure = (view: PanelArtwork) =>
      measureArt(bar, view, effect.barRows, effect.seed, grid, !!effect.layout);
    const captured =
      effect.layout === "startup" ? undefined : measure(previous);
    let before: Surface | undefined;

    let art: Fit;
    let motion: ReturnType<typeof shatterMotion> | undefined;
    let start: number;
    let cancel: (() => void) | undefined;
    let holding = false;

    function dispose() {
      cancel?.();
      overlay.remove();
      motion?.dispose();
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
    function animate() {
      try {
        if (draw((now() - start) / 1000)) return 0;
      } catch (error) {
        dispose();
        failed(error instanceof Error ? error : Error(String(error)));
        return;
      }
      // A full layout owns the whole image. Keep its last frame until
      // the interactive controls have actually produced a replacement.
      if (effect.layout) holding = true;
      else dispose();
      complete();
      return undefined;
    }

    function begin() {
      if (cancel) return false;
      start = now();
      cancel = animatePanel(doc.defaultView!, now, start, animate);
      return true;
    }

    return {
      dispose,
      begin,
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
          const { viewport } = art;
          art.viewport = {
            ...viewport,
            width,
            height,
            top: viewport.top + (viewport.height - height) / viewport.scale,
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
          motion?.dispose();
          motion = shatterMotion(
            before?.segments ?? [],
            next.surface.segments,
            effect.seed,
            effect.style,
          );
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
