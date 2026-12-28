import { animatePanel } from "./animation-scheduler.js";
import {
  drawing,
  fittedArt,
  texture,
  type PanelArtwork,
} from "./shatter-art.js";
import { shatterMotion } from "./shatter-motion.js";

type Art = ReturnType<typeof fittedArt>;

function sameFit(a: Art, b: Art) {
  return (
    a.segments.length === b.segments.length &&
    a.segments.every(({ boxes }, i) => {
      const next = b.segments[i]!.boxes;
      return (
        boxes.length === next.length &&
        boxes.every(({ x, y, w, h }, j) => {
          const box = next[j]!;
          return x === box.x && y === box.y && w === box.w && h === box.h;
        })
      );
    })
  );
}

// [LAW:no-ambient-temporal-coupling] Capture before replacing the controls.
// The clock starts only when the destination has actually been painted.
export function playShatter(
  bar: HTMLElement,
  previous: PanelArtwork,
  effect: { seed: number; barRows?: readonly number[] },
  now: () => number,
  complete: () => void,
  failed: (error: Error) => void,
) {
  const doc = bar.ownerDocument;
  const surface = bar.querySelector<HTMLCanvasElement>(
    ":scope > canvas[data-motion-view]",
  );
  if (!surface) throw Error("The bar has no presentation surface");
  const image = surface;
  const fit = (view: PanelArtwork) =>
    fittedArt(bar, view, effect.barRows, effect.seed);
  const before = fit(previous);
  const frozen = texture(before, image);
  const ctx = drawing(doc);
  const overlay = ctx.canvas;
  overlay.dataset.shatter = "";
  overlay.setAttribute("aria-hidden", "true");
  overlay.style.cssText =
    "position:absolute;inset:0;width:100%;height:100%;pointer-events:none";

  const begin = (initial: Art) => {
    let art = initial;
    let motion = shatterMotion(before.segments, art.segments, effect.seed);
    let live = texture(art, image);
    const start = now();
    bar.append(overlay);
    function draw() {
      const frame = motion.sample((now() - start) / 1000);
      if (frame.done) return false;
      if (overlay.width !== image.width) overlay.width = image.width;
      if (overlay.height !== image.height) overlay.height = image.height;
      ctx.clearRect(0, 0, overlay.width, overlay.height);
      ctx.save();
      ctx.scale(overlay.width / art.width, overlay.height / art.height);
      // A menu is still live, even when fragments fly through its rows.
      ctx.beginPath();
      for (const [row, active] of art.active.entries()) {
        if (active) ctx.rect(0, row * art.line, art.width, art.line);
      }
      ctx.clip();
      ctx.fillStyle = art.background;
      ctx.fillRect(0, 0, art.width, art.height);
      ctx.translate(0, art.height);
      live.scramble(frame.incoming, frame.time);
      live.paint(ctx, frame.incoming);
      frozen.paint(ctx, frame.outgoing);
      ctx.restore();
      return true;
    }
    const cancel = animatePanel(doc.defaultView!, now, start, () => {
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
    });
    function dispose() {
      cancel();
      overlay.remove();
      motion.dispose();
    }
    draw();
    return {
      dispose,
      covers: (row: number) => art.active[row],
      refresh(next: Art) {
        // Refit an actual layout change at the current animation time.
        // Paint-only revisions keep their existing momentum.
        if (!sameFit(art, next)) {
          motion.dispose();
          motion = shatterMotion(before.segments, next.segments, effect.seed);
        }
        art = next;
        live = texture(art, image);
      },
    };
  };
  let running: ReturnType<typeof begin> | undefined;
  return {
    covers: (row: number) => running?.covers(row),
    present(view: PanelArtwork) {
      const art = fit(view);
      if (running) running.refresh(art);
      else running = begin(art);
    },
    dispose() {
      running?.dispose();
    },
  };
}
