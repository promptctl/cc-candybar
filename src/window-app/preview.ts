import { useLayoutEffect, useRef } from "react";
import {
  previewMotion,
  type WindowImpactPreview,
  type WindowPreview,
} from "../render/animations.js";
import { clip, graphical, mountImpact } from "./impact.js";

type Rows = Parameters<typeof graphical>[1];

// [LAW:effects-at-boundaries] The live controls and the moving picture
// share the fitted coordinates. Only bar rows supply material to the
// animation. Keep their original offsets even when the controls wrap.
function play(
  bar: HTMLElement,
  rows: Rows,
  preview: WindowImpactPreview,
  life: AbortController,
) {
  const doc = bar.ownerDocument;
  const win = doc.defaultView!;
  // [LAW:one-source-of-truth] The bar's own box is the one the picture is measured
  // in and the stage is placed from.
  const bounds = bar.getBoundingClientRect();
  const original = graphical(bar, rows, bounds);
  if ("unmeasured" in original)
    throw Error(`Preview failed. ${original.unmeasured}`);
  const moving = new Set(preview.barRows);
  const regions = Array.from(bar.querySelectorAll("[data-row]"), (row) => {
    const box = row.getBoundingClientRect();
    return { x: 0, y: box.top - bounds.top, w: bounds.width, h: box.height };
  });
  const { element, picture } = original;
  element.querySelectorAll<HTMLElement>("[data-row]").forEach((row, i) => {
    if (moving.has(i)) return;
    row.style.height = regions[i]!.h + "px";
    row.replaceChildren();
  });
  const body = {
    element,
    picture: {
      ...picture,
      lines: preview.barRows.map((i) => picture.lines[i]!),
    },
  };
  const stage = doc.createElement("div");
  stage.inert = true;
  stage.setAttribute("aria-hidden", "true");
  stage.style.cssText = "position:absolute;pointer-events:none;top:0;left:0";
  stage.style.font = win.getComputedStyle(bar).font;
  // Neither sparks nor the cooling light can cover a menu control.
  stage.style.clipPath = clip(regions.filter((_, i) => moving.has(i)));
  const last = regions[preview.barRows.at(-1)!]!;
  const area = {
    x: 0,
    y: 0,
    w: bounds.width,
    h: Math.min(bounds.height, last.y + last.h),
  };
  const change = mountImpact(stage, body, body, area, {
    ...preview,
    motion: previewMotion(preview.id),
  });
  bar.after(stage);
  const anchor = stage.getBoundingClientRect();
  Object.assign(stage.style, {
    left: bounds.left - anchor.left + "px",
    top: bounds.top - anchor.top + "px",
    width: bounds.width + "px",
    height: area.h + "px",
  });
  // With the menu closed the whole live bar remains a pointer target.
  const controls = regions.filter((_, i) => !moving.has(i));
  const mask = controls.length ? "clipPath" : "opacity";
  const previous = bar.style[mask];
  const reveal = () => {
    bar.style[mask] = previous;
  };
  let cancel = () => {};
  const { signal } = life;
  const stop = () => life.abort();
  signal.addEventListener(
    "abort",
    () => {
      cancel();
      reveal();
      stage.remove();
    },
    { once: true },
  );
  // [LAW:single-enforcer] Input to the page stops the preview wherever it lands.
  // The spare rows above the bar are the page, and a key goes to the document
  // when nothing in the window can take focus.
  doc.addEventListener("pointerdown", stop, { signal });
  doc.addEventListener("keydown", stop, { signal });
  doc.addEventListener("visibilitychange", stop, { signal });
  // [LAW:one-source-of-truth] The stage is placed once, from the bar's box. A
  // window resize moves the bar, which sits at the foot of the viewport, and a
  // change of the bar's box moves its rows. Neither moves the stage, so either
  // ends the preview.
  win.addEventListener("resize", stop, { signal });
  const moved = new ResizeObserver(() => {
    const box = bar.getBoundingClientRect();
    if (box.width !== bounds.width || box.height !== bounds.height) stop();
  });
  moved.observe(bar);
  signal.addEventListener("abort", () => moved.disconnect(), { once: true });
  const start = win.performance.now();
  function draw(now: number) {
    try {
      const frame = change.at(Math.max(0, now - start) * preview.rate);
      if (frame.done) return stop();
      change.draw(frame, reveal);
      // WebKit can display a ready native panel from a hidden child page.
      if (doc.hidden) {
        const timer = win.setTimeout(() => draw(win.performance.now()), 16);
        cancel = () => win.clearTimeout(timer);
      } else {
        const id = win.requestAnimationFrame(draw);
        cancel = () => win.cancelAnimationFrame(id);
      }
    } catch (error) {
      stop();
      throw error;
    }
  }
  bar.style[mask] = controls.length ? clip(controls) : "0";
  draw(start);
}

// [LAW:no-ambient-temporal-coupling] A request appears on its first
// presented view only. Ordinary repainting must not restart or cut it short.
export function useWindowPreview(
  lifetime: AbortSignal | undefined,
  request: WindowPreview | undefined,
  fitted: () => { bar: HTMLElement; rows: Rows },
) {
  const active = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => active.current?.abort(), [lifetime]);
  useLayoutEffect(() => {
    if (!lifetime || lifetime.aborted || !request) return;
    active.current?.abort();
    active.current = null;
    if (request.kind === "glyph") return;
    const { bar, rows } = fitted();
    const life = new AbortController();
    active.current = life;
    // Restore the live bar before the switch captures its departing ink.
    lifetime.addEventListener("abort", () => life.abort(), {
      capture: true,
      signal: life.signal,
    });
    play(bar, rows, request, life);
  }, [lifetime, request]);
}
