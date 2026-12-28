import { animatePanel } from "./animation-scheduler.js";
import {
  contour,
  fittedArt,
  type PanelArtwork,
  type Surface,
} from "./shatter-art.js";
import { shatterMotion } from "./shatter-motion.js";
import { stage } from "./shatter-view.js";

type Fit = ReturnType<typeof fittedArt>;

// One WebGL context for the panel lifetime. Each pass releases its own
// atlases and instance buffers when it finishes or is interrupted.
export function shatterDisplay(bar: HTMLElement) {
  const doc = bar.ownerDocument;
  const grid = contour(doc);
  const display = stage(doc.createElement("canvas"));
  const overlay = doc.createElement("canvas");
  const ctx = overlay.getContext("2d")!;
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
    },
    now: () => number,
    complete: () => void,
    failed: (error: Error) => void,
  ) {
    const fit = (view: PanelArtwork, prior?: Surface) =>
      fittedArt(
        bar,
        view,
        effect.barRows,
        effect.seed,
        grid,
        prior,
        !!effect.layout,
      );
    const captured = effect.layout === "startup" ? undefined : fit(previous);
    if (captured && !captured.surface) return;
    let before = captured?.surface;

    let art: Fit;
    let motion: ReturnType<typeof shatterMotion> | undefined;
    let start: number;
    let cancel: (() => void) | undefined;

    function dispose() {
      cancel?.();
      overlay.remove();
      motion?.dispose();
      display.clear();
    }

    function draw() {
      if (!motion || !art.surface) return false;
      const frame = motion.sample((now() - start) / 1000);
      if (frame.idle) return false;
      display.paint(frame, before, art.surface);
      // Only transfer the WebGL result. A preview menu can occupy rows
      // above or between the animated rows and stays fully interactive.
      const { width, height } = display.canvas;
      if (overlay.width !== width) overlay.width = width;
      if (overlay.height !== height) overlay.height = height;
      ctx.clearRect(0, 0, width, height);
      ctx.save();
      ctx.beginPath();
      const ratio = height / art.viewport.height;
      for (const [row, active] of art.active.entries()) {
        if (active)
          ctx.rect(0, row * art.line * ratio, width, art.line * ratio);
      }
      ctx.clip();
      ctx.drawImage(display.canvas, 0, 0);
      ctx.restore();
      return true;
    }
    function animate() {
      try {
        if (draw()) return 0;
      } catch (error) {
        dispose();
        failed(error instanceof Error ? error : Error(String(error)));
        return;
      }
      dispose();
      complete();
      return undefined;
    }

    return {
      dispose,
      covers: (row: number) => art?.active[row],
      present(view: PanelArtwork) {
        const next = fit(view, art?.surface);
        if (next.surface) {
          if (art?.surface?.segments !== next.surface.segments) {
            // Both hosts share a left edge and a baseline, even when the
            // new statusline has a different width or number of rows.
            if (captured)
              before =
                captured.origin.x === next.origin.x &&
                captured.origin.bottom === next.origin.bottom
                  ? captured.surface
                  : captured.project(next.origin).surface;
            motion?.dispose();
            motion = shatterMotion(
              before?.segments ?? [],
              next.surface.segments,
              effect.seed,
            );
          }
          display.resize(next.viewport);
        }
        art = next;
        if (!cancel) {
          start = now();
          bar.append(overlay);
          cancel = animatePanel(doc.defaultView!, now, start, animate);
        }
        draw();
      },
    };
  }
  return { play, dispose: display.dispose };
}
