import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { Display, Guide } from "../../site/guide-api";
import { Bar } from "../../site/ui/bar";
import { pageBar } from "../../site/ui/controls";
import { Player } from "../../site/ui/player";
import { barHost, handClock, litPixels, motionLayerOf, nextFrame, within, type Box } from "./runner";

// [LAW:one-source-of-truth] The page's bar as a phase mounts it: a guide's
// frames, drawn by the page's Player on a clock the phase turns.
export function openStage(guide: Guide) {
  const host = barHost();
  const root = createRoot(host);
  // [LAW:no-silent-failure] The painter reports a failed frame from inside a
  // frame callback, where a throw would reach no one. Each step reads it.
  const failures: string[] = [];
  const reported = () => {
    if (failures.length) throw Error(failures.join("\n"));
  };
  const player = new Player(guide, () => {}, (message) => void failures.push(message));
  // [LAW:no-ambient-temporal-coupling] Motion is product time, so the phase
  // hands the bar a clock and turns it: each check reads the bar at the
  // moment it names. The guide renders on the page's own time.
  const hand = handClock();
  return {
    player,
    clock: hand.clock,
    reported,
    turn(ms: number) {
      hand.turn(ms);
      reported();
    },
    bar() {
      const bar = host.querySelector<HTMLElement>(".bar");
      if (!bar) throw Error("No bar is mounted");
      return bar;
    },
    // The layer measures a bar that reflowed at the page's next rendering
    // update, and draws it at the clock's present moment.
    async show(drawn: Display) {
      flushSync(() => root.render(<Bar surface={pageBar(drawn)} player={player} clock={hand.clock} />));
      await nextFrame();
      reported();
    },
    // The next bar mounted observes afresh.
    unmount() {
      flushSync(() => root.render(null));
    },
    close() {
      root.unmount();
      host.remove();
    },
  };
}

// Every motion reading on the bar, by its key, with its text and its spans'
// boxes in the light layer's CSS px. Measured apart from the layer's own
// boxes, so a mistake in how the layer finds them shows here.
export function readingsOf(bar: HTMLElement, layer: HTMLCanvasElement) {
  const area = layer.getBoundingClientRect();
  const byKey = Map.groupBy(bar.querySelectorAll<HTMLElement>("[data-motion]"), (span) => span.dataset.motion!);
  return Array.from(byKey, ([key, spans]) => ({
    key,
    text: spans.map((span) => span.textContent).join(""),
    spans,
    boxes: spans.map((span): Box => {
      const r = span.getBoundingClientRect();
      return { left: r.left - area.left, right: r.right - area.left, top: r.top - area.top, bottom: r.bottom - area.top };
    }),
  }));
}

// The light on the bar: what each reading's own boxes hold, and the light
// outside them all. A clip whose edge falls inside a pixel paints that
// pixel, so light is elsewhere only where its pixel touches no reading's
// box. The layer draws up to one of its pixels toward its corner from where
// Chrome shows its canvas (candybar-browser-motion-5qef.wyz), so a box
// reaches one pixel further that way.
export function lightOn(bar: HTMLElement) {
  const layer = motionLayerOf(bar);
  const { points, pixel } = litPixels(layer);
  const readings = readingsOf(bar, layer).map((reading) => ({
    ...reading,
    points: points.filter((p) => reading.boxes.some((box) => within(p, box))),
  }));
  const touches = (box: Box) => ({
    left: box.left - 1.5 * pixel.w,
    right: box.right + pixel.w / 2,
    top: box.top - 1.5 * pixel.h,
    bottom: box.bottom + pixel.h / 2,
  });
  const elsewhere = points.filter((p) => !readings.some(({ boxes }) => boxes.some((box) => within(p, touches(box)))));
  return { readings, elsewhere };
}
