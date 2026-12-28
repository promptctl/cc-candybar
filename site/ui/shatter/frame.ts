import { principalAngle, step, tickAt } from "../../../src/render/shatter/matter";
import type { Item, Layer, Stage } from "./sequence";

export type Frame<T extends Item> = Pick<Stage<T>, "layers" | "current" | "time" | "idle">;

// Keep the drawing's layer identity (and its GPU resources) for the pass.
// Only the poses move between ticks. A pickup, a latch or the disappearance
// of a layer takes effect on its actual tick, even at very low speeds.
function drawing<T extends Item>(layer: Layer<T>) {
  const supports = layer.supports.map((source) => ({
    ...source, source, startY: source.y,
    chips: source.chips.map((target) => ({ ...target, target, start: { ...target } })),
  }));
  const view = { ...layer, supports };
  function capture() {
    for (const s of supports) {
      const { source } = s;
      s.startY = source.y;
      s.vy = source.vy;
      s.angle = source.angle;
      s.spin = source.spin;
      s.arrival = source.arrival && { ...source.arrival };
      s.rupture = source.rupture;
      for (const p of s.chips) {
        const { target, start } = p;
        p.state = target.state;
        if (p.state === "waiting" || p.state === "gone") continue;
        start.x = target.x;
        start.y = target.y;
        start.angle = target.angle;
        start.vx = target.vx;
        start.vy = target.vy;
        start.heat = target.heat;
      }
    }
  }
  function sample(fraction: number) {
    const mix = (a: number, b: number) => a + (b - a) * fraction;
    for (const s of supports) {
      s.y = mix(s.startY, s.source.y);
      for (const p of s.chips) {
        if (p.state === "waiting" || p.state === "gone") continue;
        const { start, target } = p;
        p.x = mix(start.x, target.x);
        p.y = mix(start.y, target.y);
        p.angle = start.angle + principalAngle(target.angle - start.angle) * fraction;
        p.vx = mix(start.vx, target.vx);
        p.vy = mix(start.vy, target.vy);
        p.heat = mix(start.heat, target.heat);
      }
    }
    return view;
  }
  return { capture, sample };
}

// [LAW:no-ambient-temporal-coupling] Bracket the requested time with
// adjacent simulation ticks, regardless of the previous display frame.
export function frames<T extends Item>(seek: (time: number) => Stage<T>) {
  const drawings = new WeakMap<Layer<T>, ReturnType<typeof drawing<T>>>();
  let start = -1;
  let visible: ReturnType<typeof drawing<T>>[] = [];
  return (time: number): Frame<T> => {
    const nearest = tickAt(time);
    const tick = nearest * step > time ? nearest - 1 : nearest;
    if (start !== tick) {
      const world = seek(tick * step);
      start = tick;
      visible = world.layers.map((layer) => {
        let image = drawings.get(layer);
        if (!image) {
          image = drawing(layer);
          drawings.set(layer, image);
        }
        image.capture();
        return image;
      });
    }
    const world = seek((tick + 1) * step);
    const fraction = (time - tick * step) / step;
    const layers = visible.map((image) => image.sample(fraction));
    const idle = world.idle && world.time <= time;
    return { layers, current: layers.at(-1), time: idle ? world.time : time, idle };
  };
}
