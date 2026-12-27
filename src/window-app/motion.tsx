import { useLayoutEffect, useRef } from "react";
import { motionContext } from "./paint.js";
import { illuminate, reveal, readings, type Track } from "./lights.js";
export { WASH_MS } from "./lights.js";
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

function mount(
  canvas: HTMLCanvasElement,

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
  const observe = readings();
  let glyphs: Glyphs[] = [];
  const masked = new Map<Node, Glyphs>();
  let masks: Masks = new Map();
  // Whether the canvas holds light.
  let lit = false;
  function draw(now: number) {
    cancel();
    const paused = clock.document.visibilityState === "hidden";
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
      tracks = observe(runs, tracks, now);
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

interface MotionSource {
  surface: "page";
  lifetime?: AbortSignal;
}
export function MotionLayer(
  props: MotionSource & { runs: readonly PanelRun[]; clock?: AnimationClock },
) {
  const { runs, lifetime, clock } = props;

  const canvas = useRef<HTMLCanvasElement>(null);
  const layer = useRef<ReturnType<typeof mount> | null>(null);
  const active = runs.some((run) => motionOf(run));
  useLayoutEffect(() => {
    if (!active) return;
    const mounted = mount(
      canvas.current!,
      clock ?? canvas.current!.ownerDocument.defaultView!,
    );
    layer.current = mounted;
    return () => {
      mounted.close();
      layer.current = null;
    };
  }, [active, lifetime, clock]);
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
