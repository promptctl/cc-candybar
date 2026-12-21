import { useLayoutEffect, useRef } from "react";
import { Oklch } from "@promptctl/rich-js";
import { ramp, motionContext } from "./paint.js";
import {
  observeTrace,
  observeSignal,
  type SignalChange,
  type FittedWebMotion,
} from "../bar-window/motion.js";
import { motionOf } from "../render/part.js";
import type { PanelRun, Rect } from "../render/picture.js";
import { strongest } from "../render/response.js";
import { nearestGap } from "../render/sections.js";
import { glowBrush } from "./sparks.js";
import {
  scheduleAnimation,
  type AnimationClock,
} from "../render/animation-scheduler.js";
import { TRACE_MS, traceCall } from "./tool-trace.js";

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

// A highlight can straddle a glyph, and the layer then uncovers the glyph.
// The text, focus ring and hit regions remain browser elements under one
// transparent, non-interactive surface.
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

// [LAW:one-source-of-truth] How long a changed reading's wash lasts, in ms
// of the layer's clock. The browser phases time the wash by this value.
export const WASH_MS = 780;

// Unchanged observations (including another probe with the same outcome)
// leave the transition clock alone. Start with the observed colour, never a
// placeholder, and let the new reading remain visible through the wash.
function reveal(ctx: CanvasRenderingContext2D, track: Track, now: number) {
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

// The light keeps this far from a glyph. Chrome sets canvas text and the
// page's own text a fraction of a pixel apart, and a narrower halo leaves
// light on a glyph's edge.
const HALO = 2;

// A reading's glyphs and their halo, set once per layout where the page sets
// them, as a mask the layer erases its light through. A recoil moves the ink
// by `shift`, and the mask moves with it. A painter that rewrites the text in
// place leaves the mask `stale` until the layer next draws.
interface Glyphs {
  span: HTMLElement;
  setting: Setting;
  mask: HTMLCanvasElement;
  at: Rect;
  shift: number;
  stale: boolean;
}

// A mask depends only on what it sets and where within a device pixel, so a
// layout that changes nothing about a reading reuses its mask.
type Masks = Map<string, HTMLCanvasElement>;
const retyped: MutationObserverInit = {
  characterData: true,
  childList: true,
  subtree: true,
};
interface Setting {
  text: string;
  font: string;
  rendering: CanvasTextRendering;
  dx: number;
  dy: number;
  w: number;
  h: number;
  scale: number;
}

function glyphsOf(
  span: HTMLElement,
  box: DOMRect,
  area: DOMRect,
  scale: number,
  previous: Masks,
  kept: Masks,
): Glyphs {
  const doc = span.ownerDocument;
  const style = doc.defaultView!.getComputedStyle(span);
  const left = box.left - area.left;
  const top = box.top - area.top;
  // The mask lies on whole device pixels, so drawing it resamples nothing,
  // and the text keeps its own fraction of a pixel inside it.
  const x = Math.floor((left - HALO) * scale) / scale;
  const y = Math.floor((top - HALO) * scale) / scale;
  const setting: Setting = {
    text: span.textContent!,
    font: `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`,
    // The bar sets its cells without ligatures, and so must its mask.
    rendering: style.fontVariantLigatures === "none" ? "optimizeSpeed" : "auto",
    dx: left - x,
    dy: top - y,
    w: box.width,
    h: box.height,
    scale,
  };
  const key = JSON.stringify(setting);
  const mask = previous.get(key) ?? maskOf(doc, setting);
  kept.set(key, mask);
  return {
    span,
    setting,
    mask,
    at: { x, y, w: mask.width / scale, h: mask.height / scale },
    shift: 0,
    stale: false,
  };
}

// [LAW:effects-at-boundaries] A text rewritten in place keeps the box, font and
// device pixel its layout measured, so its mask is set again from the new
// text alone, with no DOM measurement on a paint tick. A mask may be shared
// with another layout's cache entry, so it is set on a new canvas.
function retype(glyph: Glyphs) {
  glyph.setting = { ...glyph.setting, text: glyph.span.textContent! };
  glyph.mask = maskOf(glyph.span.ownerDocument, glyph.setting);
  glyph.stale = false;
}

function maskOf(doc: Document, setting: Setting) {
  const { text, font, rendering, dx, dy, w, h, scale } = setting;
  const mask = doc.createElement("canvas");
  mask.width = Math.ceil((dx + w + HALO) * scale);
  mask.height = Math.ceil((dy + h + HALO) * scale);
  const pen = mask.getContext("2d")!;
  pen.scale(scale, scale);
  pen.font = font;
  pen.textRendering = rendering;
  const { fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent } =
    pen.measureText(text);
  // CSS centres the font's ascent and descent in the line box.
  const baseline = dy + (h - ascent - descent) / 2 + ascent;
  pen.lineJoin = "round";
  pen.lineWidth = 2 * HALO;
  pen.fillText(text, dx, baseline);
  pen.strokeText(text, dx, baseline);
  return mask;
}

// [LAW:single-enforcer] This layer's light passes behind the text. Whatever
// the layer drew, it is erased from every reading's glyphs and a thin halo
// around them, so each glyph keeps its own contrast against the ground beside
// it in every palette, still or moving. The halo is what keeps a glyph
// legible: light text beside a lit ground falls to about 1:1 even with the
// ink drawn above the light.
function uncover(ctx: CanvasRenderingContext2D, glyphs: readonly Glyphs[]) {
  ctx.save();
  ctx.globalCompositeOperation = "destination-out";
  for (const { mask, at, shift } of glyphs)
    ctx.drawImage(mask, at.x, at.y + shift, at.w, at.h);
  ctx.restore();
}

type Surface = "page" | "panel";
function mount(
  canvas: HTMLCanvasElement,
  surface: Surface,
  clock: AnimationClock,
) {
  const doc = canvas.ownerDocument;
  const host = canvas.parentElement!;
  const win = doc.defaultView!;
  const media = win.matchMedia("(prefers-reduced-motion: reduce)");
  const ctx = motionContext(canvas)!;
  let tracks = new Map<string, Track>();
  let brush: ReturnType<typeof glowBrush> | undefined;
  // [LAW:one-source-of-truth] Recoil moves only the ink. Each span
  // returns to its actual layout before measuring a new reading.
  let respond: ((now?: number) => boolean) | undefined;
  const still = () => {
    respond?.();
    respond = undefined;
  };
  let cancel = () => {};
  // [LAW:no-ambient-temporal-coupling] Track completed calls independently
  // of visible origins. A menu can evict and then reveal the same placement.
  const returned = new Map<string, string>();
  let observed = false;
  let glyphs: Glyphs[] = [];
  const masked = new Map<Node, Glyphs>();
  let masks: Masks = new Map();
  // Whether the canvas holds light.
  let lit = false;
  function draw(now: number) {
    cancel();
    const paused =
      clock.document.visibilityState === "hidden" && surface === "page";
    ctx.save();
    ctx.resetTransform();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
    // [LAW:single-enforcer] Reduced motion ends every response, wash and
    // tool path here, so a draw past this point has none to play.
    if (paused || media.matches) {
      still();
      for (const track of tracks.values()) {
        track.change = undefined;
        track.sent = -Infinity;
      }
    }
    if (paused) {
      lit = false;
      return;
    }
    let moving = false;
    if (respond) {
      if (respond(now)) moving = true;
      else {
        respond = undefined;
        for (const track of tracks.values())
          if (track.change?.kind === "hit") track.change = undefined;
      }
    }
    for (const track of tracks.values()) {
      if (illuminate(ctx, track, now, media.matches)) moving = true;
      if (reveal(ctx, track, now)) moving = true;
      const call = track.reading.trace;
      const origin = track.boxes[0];
      if (origin && call && now - track.sent < TRACE_MS) {
        const to = Array.from(tracks.values()).find(
          (t) => t.reading.signal?.name === call.target,
        )?.boxes[0];
        if (to && traceCall(ctx, origin, to, call, now - track.sent))
          moving = true;
      }
    }
    for (const glyph of glyphs) if (glyph.stale) retype(glyph);
    uncover(ctx, glyphs);
    lit =
      moving ||
      Array.from(tracks.values()).some((track) => track.reading.light);
    if (!moving) return;
    // [LAW:no-ambient-temporal-coupling] The next display frame, on the
    // clock of the window the layer draws in. A hidden WebKit child samples
    // on a timer at that rate.
    cancel = scheduleAnimation(clock, 16, () => draw(clock.performance.now()));
  }

  // Read geometry once after a commit or reflow. Even an animated rich-js
  // background never requires measuring every letter on each display tick.
  function layout() {
    still();
    const area = canvas.getBoundingClientRect();
    const scale = win.devicePixelRatio;
    const width = Math.ceil(area.width * scale),
      height = Math.ceil(area.height * scale);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const labels = new Map<
      string,
      { boxes: Rect[]; spans: HTMLElement[]; inked: Glyphs[] }
    >();
    glyphs = [];
    masked.clear();
    const kept: Masks = new Map();
    rewritten.disconnect();
    for (const el of host.querySelectorAll<HTMLElement>("[data-motion]")) {
      const key = el.dataset.motion!;
      let label = labels.get(key);
      if (!label) {
        label = { boxes: [], spans: [], inked: [] };
        labels.set(key, label);
      }
      label.spans.push(el);
      const rect = el.getBoundingClientRect();
      // [LAW:one-source-of-truth] A concealed run paints no glyph, so there
      // is none for the light to pass behind.
      if (!el.classList.contains("conceal")) {
        const inked = glyphsOf(el, rect, area, scale, masks, kept);
        glyphs.push(inked);
        masked.set(el, inked);
        label.inked.push(inked);
        rewritten.observe(el, retyped);
      }
      const x = rect.left - area.left,
        y = rect.top - area.top;
      const prev = label.boxes.at(-1);
      if (prev && prev.y === y && Math.abs(prev.x + prev.w - x) < 1)
        prev.w = rect.right - area.left - prev.x;
      else label.boxes.push({ x, y, w: rect.width, h: rect.height });
    }
    masks = kept;
    const hits = Array.from(tracks).flatMap(([key, track]) => {
      track.boxes = labels.get(key)?.boxes ?? [];
      return track.change?.kind === "hit" && track.boxes.length
        ? [{ key, boxes: track.boxes, ...track.change }]
        : [];
    });
    if (hits.length) {
      const parts = Array.from(labels, ([key, label]) => ({
        ...label,
        sources: hits.map((hit) => ({
          ...hit,
          direct: key === hit.key,
          distance: nearestGap(label.boxes, hit) / label.boxes[0]!.h,
        })),
      }));
      respond = (now) => {
        // Recoil has zero displacement at age zero. Its lifetime, not
        // the amplitude of a single sample, owns the next wake.
        const playing =
          now !== undefined && hits.some((hit) => now - hit.at < hit.duration);
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        for (const { spans, inked, boxes, sources } of parts) {
          const { shift, light } =
            now === undefined
              ? { shift: 0, light: 0 }
              : strongest(sources, (hit) =>
                  hit.response(
                    Math.max(0, now - hit.at),
                    hit.distance,
                    hit.direct,
                  ),
                );
          for (const span of spans) {
            span.style.position = shift ? "relative" : "";
            span.style.top = shift ? shift + "px" : "";
          }
          for (const glyph of inked) glyph.shift = shift;
          if (light || shift) {
            brush ??= glowBrush(ctx);
            brush.illuminate(boxes, light, shift);
          }
        }
        ctx.restore();
        return playing;
      };
    }
    draw(clock.performance.now());
  }
  const resize = new win.ResizeObserver(layout);
  resize.observe(host);
  // A painter can rewrite a reading's text in place, with no new layout. Its
  // mask is set again when the layer next draws, and a canvas that holds
  // light draws now, so an idle layer does no work for an animated text.
  const rewritten = new win.MutationObserver((records) => {
    for (const { target } of records) {
      let node: Node | null = target;
      while (node && !masked.has(node)) node = node.parentNode;
      if (node) masked.get(node)!.stale = true;
    }
    // A frame already owed is drawn now instead, so the rewritten glyph
    // never shows a frame under its old mask.
    if (lit) draw(clock.performance.now());
  });
  // A face that arrives sets the same text under the same font name, so the
  // masks set before it are set again.
  const loaded = () => {
    masks = new Map();
    layout();
  };
  // The child panel keeps a fixed size as rows change scale.
  doc.fonts.addEventListener("loadingdone", loaded);
  media.addEventListener("change", layout);
  doc.addEventListener("visibilitychange", layout);
  return {
    show(runs: readonly PanelRun[]) {
      const now = clock.performance.now();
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
      still();
      resize.disconnect();
      rewritten.disconnect();
      doc.fonts.removeEventListener("loadingdone", loaded);
      media.removeEventListener("change", layout);
      doc.removeEventListener("visibilitychange", layout);
    },
  };
}

// [LAW:types-are-the-program] A frozen panel keeps the bitmap that the
// handoff copies. Its observers and animation end at the freeze.
type MotionSource =
  | { surface: "page"; lifetime?: AbortSignal }
  | { surface: "panel"; phase: "live" | "frozen" };

// [LAW:one-source-of-truth] The layer draws on the display clock of the
// window its canvas is in, as it observes, measures and listens there: a
// panel's canvas is in a child window. Only a test hands in a clock, one it
// turns by hand in that same window.
export function MotionLayer(
  props: MotionSource & { runs: readonly PanelRun[]; clock?: AnimationClock },
) {
  const { runs, surface, clock } = props;
  const lifetime = props.surface === "page" ? props.lifetime : props.phase;
  const canvas = useRef<HTMLCanvasElement>(null);
  const layer = useRef<ReturnType<typeof mount> | null>(null);
  const active = runs.some((run) => motionOf(run));
  useLayoutEffect(() => {
    if (!active || lifetime === "frozen") return;
    const mounted = mount(
      canvas.current!,
      surface,
      clock ?? canvas.current!.ownerDocument.defaultView!,
    );
    layer.current = mounted;
    return () => {
      mounted.close();
      layer.current = null;
    };
  }, [active, surface, lifetime, clock]);
  // A layer mounted again, for a new lifetime or clock, is shown the
  // current readings.
  useLayoutEffect(() => layer.current?.show(runs), [runs, lifetime, clock]);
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
