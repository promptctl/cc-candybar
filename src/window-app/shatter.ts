import { animatePanel } from "./animation-scheduler.js";
import { rowHeight, stageHeight } from "./shatter-layout.js";
import { fittedArt, type PanelArtwork } from "./shatter-art.js";
import { shatterMotion } from "./shatter-motion.js";
import { contour, type Surface } from "./shatter-art.js";
import { stage, type Viewport } from "./shatter-view.js";

type Fit = ReturnType<typeof fittedArt>;
function sameFit(a: Surface, b: Surface) {
  return (
    a.segments.length === b.segments.length &&
    a.segments.every(({ box, group, rows }, i) => {
      const next = b.segments[i]!;
      return (
        group === next.group &&
        box.x === next.box.x &&
        box.y === next.box.y &&
        box.w === next.box.w &&
        rows.every(
          (span, j) =>
            span.left === next.rows[j]!.left &&
            span.right === next.rows[j]!.right,
        )
      );
    })
  );
}

// One WebGL context for the panel lifetime. Each pass releases its own
// atlases and instance buffers when it finishes or is interrupted.
export function shatterDisplay(bar: HTMLElement) {
  const doc = bar.ownerDocument;
  const bridge = doc.defaultView!.webkit?.messageHandlers?.stageMargins;
  const grid = contour(doc);
  const display = stage(doc.createElement("canvas"));
  const overlay = doc.createElement("canvas");
  const ctx = overlay.getContext("2d")!;
  overlay.dataset.shatter = "";
  overlay.setAttribute("aria-hidden", "true");
  overlay.style.cssText = "left:0;top:0;width:100%;pointer-events:none";
  overlay.style.position = bridge ? "fixed" : "absolute";
  let above = 0,
    below = 0;
  function extend(top: number, bottom: number) {
    if (!bridge || (above === top && below === bottom)) return;
    above = top;
    below = bottom;
    const style = doc.documentElement.style;
    style.paddingTop = above ? `${above}px` : "";
    style.paddingBottom = below ? `${below}px` : "";
    bridge.postMessage({ above, below });
  }
  function resize(extent: number, viewport: Viewport) {
    const { height, top, scale } = viewport;
    if (bridge) {
      const center = (rowHeight - top) * scale;
      const half = (stageHeight * scale) / 2;
      extend(
        Math.max(0, Math.round(half - center)),
        Math.max(0, Math.round(half + center - height)),
      );
    }
    const full = height + above + below;
    overlay.style.height = `${full}px`;
    display.resize(extent, {
      ...viewport,
      height: full,
      top: top - above / scale,
      margins: { above, below },
    });
  }

  function play(
    previous: PanelArtwork,
    effect: { seed: number; barRows?: readonly number[] },
    now: () => number,
    complete: () => void,
    failed: (error: Error) => void,
  ) {
    const fit = (view: PanelArtwork) =>
      fittedArt(bar, view, effect.barRows, effect.seed, grid);
    const captured = fit(previous);
    if (!captured.surface) return;
    let before = captured.surface;

    let art: Fit;
    let motion: ReturnType<typeof shatterMotion> | undefined;
    let start: number;
    let cancel: (() => void) | undefined;

    function dispose() {
      cancel?.();
      overlay.remove();
      extend(0, 0);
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
      const ratio = height / (art.viewport.height + above + below);
      if (bridge) {
        overlay.style.top = `${bar.getBoundingClientRect().top - above}px`;
        ctx.rect(0, 0, width, above * ratio);
        ctx.rect(0, height - below * ratio, width, below * ratio);
      }
      for (const [row, active] of art.active.entries()) {
        if (active)
          ctx.rect(
            0,
            (above + row * art.line) * ratio,
            width,
            art.line * ratio,
          );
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
        const next = fit(view);
        if (next.surface) {
          if (!art?.surface || !sameFit(art.surface, next.surface)) {
            // Both hosts share a left edge and a baseline, even when the
            // new statusline has a different width or number of rows.
            before = captured.project(next.origin).surface!;
            motion?.dispose();
            motion = shatterMotion(
              before.segments,
              next.surface.segments,
              effect.seed,
            );
          }
          resize(Math.max(before.extent, next.surface.extent), next.viewport);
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
