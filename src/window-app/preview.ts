import { useLayoutEffect, useRef } from "react";
import type { WindowPreview } from "../render/animation-examples.js";
import { graphical, mountImpact } from "./impact.js";

type Rows = Parameters<typeof graphical>[1];

// [LAW:effects-at-boundaries] The host has already fitted the closed bar.
// Both ends of a preview are that same bar. Only the inert picture moves,
// while the original retains its controls, layout and incoming readings.
function play(
  bar: HTMLElement,
  rows: Rows,
  preview: WindowPreview,
  life: AbortController,
) {
  const doc = bar.ownerDocument;
  const win = doc.defaultView!;
  const picture = graphical(bar, rows);
  if (!picture)
    throw Error("Cannot measure the displayed bar for animation preview");
  const bounds = bar.getBoundingClientRect();
  const stage = doc.createElement("div");
  stage.inert = true;
  stage.setAttribute("aria-hidden", "true");
  stage.style.cssText = "position:absolute;pointer-events:none;top:0;left:0";
  stage.style.font = win.getComputedStyle(bar).font;
  // [LAW:one-source-of-truth] The native panel can still be as tall as
  // the picker. The particle floor belongs to the fitted rows, even while
  // the window is resizing to those rows.
  const last = bar.querySelectorAll("[data-row]").item(rows.length - 1);
  const bottom = last.getBoundingClientRect().bottom;
  const area = {
    x: 0,
    y: 0,
    w: bounds.width,
    h: Math.min(bounds.bottom, bottom) - bounds.top,
  };
  const change = mountImpact(stage, picture, picture, area, preview);
  bar.after(stage);
  const anchor = stage.getBoundingClientRect();
  Object.assign(stage.style, {
    left: bounds.left - anchor.left + "px",
    top: bounds.top - anchor.top + "px",
    width: bounds.width + "px",
    height: area.h + "px",
  });
  const opacity = bar.style.opacity;
  let cancel = () => {};
  const { signal } = life;
  const stop = () => life.abort();
  signal.addEventListener(
    "abort",
    () => {
      cancel();
      bar.style.opacity = opacity;
      stage.remove();
    },
    { once: true },
  );
  bar.addEventListener("pointerdown", stop, { signal });
  bar.addEventListener("keydown", stop, { signal });
  doc.addEventListener("visibilitychange", stop, { signal });
  const start = win.performance.now();
  function draw(now: number) {
    try {
      const frame = change.at(Math.max(0, now - start) * preview.rate);
      if (frame.done) return stop();
      change.draw(frame, () => {
        bar.style.opacity = opacity;
      });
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
  bar.style.opacity = "0";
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
