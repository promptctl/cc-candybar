import { Oklch } from "@promptctl/rich-js";
import { motionContext, ramp } from "./paint.js";

const strands = [
  new Oklch(0.86, 0.18, 205),
  new Oklch(0.76, 0.25, 338),
  new Oklch(0.87, 0.17, 81),
].map((color) =>
  ramp(
    [0, new Oklch(0.995, 0, 0)],
    [0.08, color],
    [0.55, new Oklch(color.l, color.c, color.h, 0.75)],
    [1, new Oklch(color.l, color.c, color.h, 0)],
  ),
);

// [LAW:locality-or-seam] The panel owns pixel motion. Its transparent canvas
// survives frame replacement while the runs underneath own every click.
export function mountPrismWake(
  window: Window,
  canvas: HTMLCanvasElement,
  scope?: HTMLElement,
) {
  const document = canvas.ownerDocument;
  const ink = motionContext(canvas);
  if (!ink) return () => {};
  const context = ink;
  const lifetimeEvents = new AbortController();
  const on = { signal: lifetimeEvents.signal };
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const wake = prism();
  let frame = 0;

  function clear() {
    window.cancelAnimationFrame(frame);
    frame = 0;
    wake.clear();
    context.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
  }

  // [LAW:no-ambient-temporal-coupling] Sample age drives both the braid and
  // its expiry. The last repaint clears the glass and releases the clock.
  function paint(now: number) {
    frame = 0;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const scale = window.devicePixelRatio;
    if (
      canvas.width !== Math.round(width * scale) ||
      canvas.height !== Math.round(height * scale)
    ) {
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
    }
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.clearRect(0, 0, width, height);
    if (wake.paint(context, height, now))
      frame = window.requestAnimationFrame(paint);
  }

  (scope ?? document.documentElement).addEventListener(
    "pointerenter",
    clear,
    on,
  );
  document.addEventListener("visibilitychange", clear, on);
  motion.addEventListener("change", clear, on);
  (scope ?? document.documentElement).addEventListener(
    "pointermove",
    (event) => {
      if (motion.matches || document.hidden) return;
      const box = scope && canvas.getBoundingClientRect();
      const x = event.clientX - (box?.left ?? 0);
      const y = event.clientY - (box?.top ?? 0);
      if (wake.move(x, y, event.timeStamp) && !frame)
        frame = window.requestAnimationFrame(paint);
    },
    on,
  );
  return () => {
    lifetimeEvents.abort();
    clear();
  };
}

export function prism() {
  const lifetime = 580;

  const trail: Array<{ x: number; y: number; time: number; distance: number }> =
    [];
  return {
    clear() {
      trail.length = 0;
    },
    get active() {
      return trail.length > 1;
    },
    move(x: number, y: number, now: number) {
      const last = trail[trail.length - 1];
      if (!last || now - last.time >= lifetime) {
        trail.length = 0;
        trail.push({ x, y, time: now, distance: 0 });
        return;
      }
      const dx = x - last.x;
      const dy = y - last.y;
      const distance = Math.hypot(dx, dy);
      if (distance < 2) return;
      // Interpolate a fast sweep so the strands still curve between OS events.
      const steps = Math.ceil(distance / 6);
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        trail.push({
          x: last.x + dx * t,
          y: last.y + dy * t,
          time: last.time + (now - last.time) * t,
          distance: last.distance + distance * t,
        });
      }
      return true;
    },
    paint(context: CanvasRenderingContext2D, height: number, now: number) {
      while (trail[0] && now - trail[0].time >= lifetime) trail.shift();
      const tip = trail[trail.length - 1];
      const tail = trail[0];
      if (!tip || !tail || tip === tail) return;
      const fade = 1 - Math.max(0, now - tip.time) / lifetime;
      context.lineCap = "round";
      context.lineJoin = "round";
      strands.forEach((paintStrand, strand) => {
        context.beginPath();
        trail.forEach((point, i) => {
          const before = trail[i - 1] ?? point;
          const after = trail[i + 1] ?? point;
          const dx = after.x - before.x;
          const dy = after.y - before.y;
          const length = Math.hypot(dx, dy) || 1;
          const behind = tip.distance - point.distance;
          const spread = Math.min(8, height * 0.28, behind * 0.18);
          const wave =
            spread *
            Math.sin(
              behind / 23 -
                (now - point.time) / 120 +
                (strand * 2 * Math.PI) / 3,
            );
          const x = point.x - (wave * dy) / length;
          const y = point.y + (wave * dx) / length;
          if (i === 0) context.moveTo(x, y);
          else context.lineTo(x, y);
        });
        const light = context.createRadialGradient(
          tip.x,
          tip.y,
          0,
          tip.x,
          tip.y,
          tip.distance - tail.distance,
        );
        context.strokeStyle = paintStrand(light);
        context.lineWidth = 4;
        context.globalAlpha = 0.17 * fade;
        context.stroke();
        context.lineWidth = 1.25;
        context.globalAlpha = 0.95 * fade;
        context.stroke();
      });
      context.globalAlpha = 1;
      return true;
    },
  };
}
