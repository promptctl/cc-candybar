import { useLayoutEffect, useRef } from "react";
import { Oklch } from "@promptctl/rich-js";
import { ramp, motionContext } from "./paint.js";
import {
  motionOf,
  revealSignal,
  traceStartedAt,
  type WebMotion,
} from "../bar-window/motion.js";

import { TRACE_MS, traceCall, type Rect } from "./tool-trace.js";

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

interface Track {
  reading: WebMotion;
  background?: string;
  wash?: { at: number; from?: string };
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

// A highlight can straddle a glyph. The text, focus ring and hit regions
// remain browser elements under one transparent, non-interactive surface.
function illuminate(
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

// Unchanged observations (including another probe with the same outcome)
// leave the transition clock alone. Start with the observed colour, never a
// placeholder, and let the new reading remain visible through the wash.
function reveal(ctx: CanvasRenderingContext2D, track: Track, now: number) {
  if (!track.wash) return false;
  const phase = (now - track.wash.at) / 780;
  if (phase >= 1) return false;
  for (const { x, y, w, h } of track.boxes) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    const seam = x + (w + 2 * h) * (1 - (1 - phase) ** 2) - h;
    if (track.wash.from) {
      ctx.globalAlpha = 0.32 * (1 - phase);
      ctx.fillStyle = track.wash.from;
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

type Surface = "page" | "panel";
function mount(canvas: HTMLCanvasElement, surface: Surface) {
  const doc = canvas.ownerDocument;
  const host = canvas.parentElement!;
  const win = doc.defaultView!;
  const media = win.matchMedia("(prefers-reduced-motion: reduce)");
  const ctx = motionContext(canvas)!;
  let tracks = new Map<string, Track>();
  let cancel = () => {};
  // [LAW:no-ambient-temporal-coupling] Track completed calls independently
  // of visible origins. A menu can evict and then reveal the same placement.
  const returned = new Map<string, string>();
  let observed = false;
  function draw(now: number) {
    cancel();
    const paused = doc.hidden && surface === "page";
    ctx.save();
    ctx.resetTransform();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
    if (paused || media.matches) {
      for (const track of tracks.values()) {
        track.wash = undefined;
        track.sent = -Infinity;
      }
    }
    if (paused) return;
    let moving = false;
    for (const track of tracks.values()) {
      if (illuminate(ctx, track, now, media.matches)) moving = true;
      if (!media.matches && reveal(ctx, track, now)) moving = true;
      const call = track.reading.trace;
      const origin = track.boxes[0];
      if (
        track.reading.transitions &&
        !media.matches &&
        origin &&
        call &&
        now - track.sent < TRACE_MS
      ) {
        const to = Array.from(tracks.values()).find(
          (t) => t.reading.signal?.name === call.target,
        )?.boxes[0];
        if (to && traceCall(ctx, origin, to, call, now - track.sent))
          moving = true;
      }
    }
    if (!moving) return;
    // Ready native panels can run in a hidden WebKit child. Its display
    // callbacks are suspended even while the parent is showing the panel.
    if (doc.hidden) {
      const handle = win.setTimeout(() => draw(win.performance.now()), 16);
      cancel = () => win.clearTimeout(handle);
    } else {
      const handle = win.requestAnimationFrame(draw);
      cancel = () => win.cancelAnimationFrame(handle);
    }
  }

  // Read geometry once after a commit or reflow. Even an animated rich-js
  // background never requires measuring every letter on each display tick.
  function layout() {
    const area = canvas.getBoundingClientRect();
    const scale = win.devicePixelRatio;
    const width = Math.ceil(area.width * scale),
      height = Math.ceil(area.height * scale);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    for (const track of tracks.values()) track.boxes = [];
    for (const el of host.querySelectorAll<HTMLElement>("[data-motion]")) {
      const track = tracks.get(el.dataset.motion!);
      if (!track) continue;
      const rect = el.getBoundingClientRect();
      const x = rect.left - area.left,
        y = rect.top - area.top;
      const prev = track.boxes.at(-1);
      if (prev && prev.y === y && Math.abs(prev.x + prev.w - x) < 1)
        prev.w = rect.right - area.left - prev.x;
      else track.boxes.push({ x, y, w: rect.width, h: rect.height });
    }
    draw(win.performance.now());
  }
  const resize = new win.ResizeObserver(layout);
  resize.observe(host);
  // The child panel keeps a fixed size as rows change scale.
  doc.fonts.addEventListener("loadingdone", layout);
  media.addEventListener("change", layout);
  doc.addEventListener("visibilitychange", layout);
  return {
    show(runs: readonly object[]) {
      const now = win.performance.now();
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
        const sent = traceStartedAt(
          signal,
          returned.get(signal.key),
          prior?.sent ?? -Infinity,
          now,
          observed,
        );
        if (signal.trace) returned.set(signal.key, signal.trace.id);
        const priorSignal = prior?.reading.signal;
        const changed = revealSignal(priorSignal, signal);
        const wash = changed
          ? { at: now, from: prior?.background }
          : signal.transitions &&
              priorSignal &&
              priorSignal.name === signal.signal?.name
            ? prior?.wash
            : undefined;
        const background = (run as { bg?: string }).bg;
        next.set(signal.key, {
          reading: signal,
          fitted: now,
          boxes: [],
          sent,
          wash,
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
      if (surface === "panel") {
        resize.disconnect();
        resize.observe(host);
        for (const row of host.querySelectorAll(".row")) resize.observe(row);
      }
      observed = true;
      tracks = next;
      layout();
    },
    close() {
      cancel();
      resize.disconnect();
      doc.fonts.removeEventListener("loadingdone", layout);
      media.removeEventListener("change", layout);
      doc.removeEventListener("visibilitychange", layout);
    },
  };
}

export function MotionLayer({
  runs,
  surface,
}: {
  runs: readonly object[];
  surface: Surface;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const layer = useRef<ReturnType<typeof mount> | null>(null);
  const active = runs.some((run) => motionOf(run));
  useLayoutEffect(() => {
    if (!active) return;
    const mounted = mount(canvas.current!, surface);
    layer.current = mounted;
    return () => {
      mounted.close();
      layer.current = null;
    };
  }, [active, surface]);
  useLayoutEffect(() => layer.current?.show(runs), [runs]);
  return active ? (
    <canvas
      aria-hidden="true"
      ref={canvas}
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        pointerEvents: "none",
      }}
    />
  ) : null;
}
