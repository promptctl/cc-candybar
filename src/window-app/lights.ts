import { Oklch } from "@promptctl/rich-js";
import { ramp } from "./paint.js";
import {
  observeTrace,
  observeSignal,
  type SignalChange,
  type FittedWebMotion,
} from "../bar-window/motion.js";
import { motionOf } from "../render/part.js";
import type { PanelRun, Rect } from "../render/picture.js";
const meter = ramp(
  [0, new Oklch(1, 0, 0, 0.02)],
  [1, new Oklch(0.66, 0.16, 236, 0.36)],
);
const highlight = ramp(
  [0, new Oklch(0.83, 0.18, 222, 0)],
  [0.34, new Oklch(0.86, 0.17, 211, 0.25)],
  [0.5, new Oklch(1, 0, 0, 0.52)],
  [1, new Oklch(1, 0, 0, 0)],
);
const wash = ramp(
  [0, new Oklch(1, 0, 0, 0)],
  [0.42, new Oklch(1, 0, 0, 0.25)],
  [0.5, new Oklch(1, 0, 0, 0.65)],
  [1, new Oklch(1, 0, 0, 0)],
);

export interface Track {
  reading: FittedWebMotion;
  background?: string;
  change?: SignalChange;
  boxes: Rect[];
  sent: number;
  fitted: number;
  from: number;
  start: number;
}

function fillAt(track: Track, now: number) {
  const light = track.reading.light;
  if (light?.kind !== "fill") return 0;
  const rest = Math.max(0, 1 - (now - track.start) / 210);
  return light.fraction + (track.from - light.fraction) * rest ** 3;
}

export function illuminate(
  ctx: CanvasRenderingContext2D,
  track: Track,
  now: number,
  reduce: boolean,
) {
  const light = track.reading.light;
  if (!light) return false;
  const flowing = light.kind === "flow";
  const fraction = reduce
    ? flowing
      ? 0.5
      : light.fraction
    : fillAt(track, now);
  const clock = track.reading.clock;
  const elapsed = clock
    ? clock.at * 1000 + (now - track.fitted) * clock.speed
    : now;
  const total = track.boxes.reduce((n, b) => n + b.w, 0);
  let left = 0;
  for (const { x, y, w, h } of track.boxes) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    const head =
      x -
      left +
      (flowing && !reduce
        ? ((elapsed / 8250) % 1) * (total + 2 * h) - h
        : fraction * total);
    const edge = Math.max(0, Math.min(head - x, w));
    if (!flowing) {
      ctx.fillStyle = meter(ctx.createLinearGradient(0, y, 0, y + h));
      ctx.fillRect(x, y, edge, h);
      ctx.fillStyle = "oklch(0.55 0.14 233)";
      ctx.fillRect(x, y + h - 3, edge, 3);
    }
    if (flowing || edge > 0) {
      ctx.globalAlpha =
        flowing && !reduce
          ? 0.5 + 0.5 * Math.max(0, 1 - (now - track.start) / 400)
          : 1;
      const size = h * (flowing ? 1.25 : 0.6);
      const glint = ctx.createLinearGradient(head - size, 0, head + size, 0);
      ctx.fillStyle = highlight(glint);
      ctx.fillRect(x, y, w, h);
      ctx.shadowBlur = 6;
      ctx.shadowColor = "oklch(0.87 0.17 208)";
      ctx.fillStyle = "oklch(0.99 0.016 190)";
      ctx.fillRect(head - 1, y + h * 0.72, 2, h * 0.28);
    }
    ctx.restore();
    left += w;
  }
  return !reduce && (flowing || fraction !== light.fraction);
}

// [LAW:one-source-of-truth] How long a changed reading's wash lasts, in ms
// of the layer's clock. The browser phases time the wash by this value.
export const WASH_MS = 780;

// Unchanged observations (including another probe with the same outcome)
// leave the transition clock alone. Start with the observed colour, never a
// placeholder, and let the new reading remain visible through the wash.
export function reveal(
  ctx: CanvasRenderingContext2D,
  track: Track,
  now: number,
) {
  const change = track.change;
  if (change?.kind !== "wash") return false;
  const phase = (now - change.at) / WASH_MS;
  if (phase >= 1) return false;
  for (const { x, y, w, h } of track.boxes) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    const seam = x + (w + 2 * h) * (1 - (1 - phase) ** 2) - h;
    if (change.from) {
      ctx.globalAlpha = 0.32 * (1 - phase);
      ctx.fillStyle = change.from;
      ctx.fillRect(seam, y, w + h, h);
    }
    ctx.globalAlpha = 1 - phase;
    const sweep = ctx.createLinearGradient(seam - h, y, seam + h, y + h);
    ctx.fillStyle = wash(sweep);
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = "oklch(1 0 0)";
    ctx.fillRect(x, y + h - 2, Math.max(0, seam - x), 2);
    ctx.restore();
  }
  return true;
}

export function readings() {
  const returned = new Map<string, string>();
  let observed = false;
  return (
    runs: readonly PanelRun[],
    tracks: Map<string, Track>,
    now: number,
  ) => {
    const next = new Map<string, Track>();
    for (const run of runs) {
      const signal = motionOf(run);
      if (!signal || next.has(signal.key)) continue;
      const prior = tracks.get(signal.key);
      const light = signal.light;
      const old = prior?.reading.light;
      const same =
        light?.kind === "fill"
          ? old?.kind === "fill" && old.fraction === light.fraction
          : light?.kind === "flow" &&
            old?.kind === "flow" &&
            old.beat === light.beat;
      const sent = observeTrace(
        signal,
        returned,
        prior?.sent ?? -Infinity,
        now,
        observed,
      );
      const background = run.bg;
      next.set(signal.key, {
        reading: signal,
        fitted: now,
        boxes: [],
        sent,
        change: observeSignal(prior, signal, now),
        background,
        start: prior && same ? prior.start : now,
        from:
          prior && same
            ? prior.from
            : prior
              ? fillAt(prior, now)
              : light?.kind === "fill"
                ? light.fraction
                : 0,
      });
    }
    observed = true;
    return next;
  };
}
