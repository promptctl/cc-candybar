import { impact, type Face, type ImpactFrame } from "../render/impact.js";
import type { paintGlyphs } from "../render/glyph-motion.js";
import {
  pictureOf,
  type Picture,
  type Rect,
  type Glyph,
} from "../render/picture.js";
import type { Section } from "../render/sections.js";
import { measureBar, type Bounds } from "./geometry.js";
import { describeFailure } from "../render/paint-failure.js";
import { motionContext } from "./paint.js";
import { styleOf } from "./rows.js";
import { sparks } from "./sparks.js";

// [LAW:effects-at-boundaries] The host supplies the accepted drawing and
// its measured glyphs together, both placed from the same bounds: the bar's
// own box, or the bounds the host passes to graphical.
export interface Projection {
  readonly picture: Picture<"pixels">;
  readonly element: HTMLElement;
}

// [LAW:effects-at-boundaries] CanvasText and Canvas depend on the bar's
// color scheme. The 2D context alone assumes a light page. Ask CSS for
// both colors here, then use the same hex representation as xterm.
export function palette(bar: HTMLElement) {
  const canvas = bar.ownerDocument.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context)
    throw Error("Cannot resolve the bar colors without a 2D canvas");
  canvas.hidden = true;
  canvas.style.cssText = "color:CanvasText;background-color:Canvas";
  bar.append(canvas);
  const { color, backgroundColor } =
    bar.ownerDocument.defaultView!.getComputedStyle(canvas);
  canvas.remove();
  const hex = (css: string) => {
    context.fillStyle = css;
    return context.fillStyle;
  };
  return { foreground: hex(color), background: hex(backgroundColor) };
}

// [LAW:one-source-of-truth] cloneNode leaves the bitmap blank. A meter
// or activity light is part of the reading that breaks with the label.
function copyDrawing(source: HTMLElement) {
  const copy = source.cloneNode(true) as HTMLElement;
  const canvases = source.querySelectorAll("canvas");
  copy.querySelectorAll("canvas").forEach((canvas, i) => {
    const original = canvases[i]!;
    if (original.classList.contains("prism-wake")) return canvas.remove();
    if (!canvas.width || !canvas.height) return;
    const ink = motionContext(canvas);
    if (!ink) throw Error("Cannot copy the live meter without a 2D canvas");
    ink.drawImage(original, 0, 0);
  });
  return copy;
}

// [LAW:one-source-of-truth] The glyphs are measured from `base`, the box the copy
// is placed in, so the copy stands in `base` at the bar's place. A caller states
// that box: the bar's own box needs no offset, a viewport needs the bar's.
export function graphical(
  bar: HTMLElement,
  rows: Parameters<typeof pictureOf>[0],
  base: Bounds,
): Projection | { readonly unmeasured: string } {
  const picture = measureBar(bar, pictureOf(rows, palette(bar)), base);
  if ("why" in picture) return { unmeasured: describeFailure(picture) };
  const { left, top } = bar.getBoundingClientRect();
  const element = copyDrawing(bar);
  element.style.translate = `${left - base.left}px ${top - base.top}px`;
  return { picture, element };
}

// [LAW:single-enforcer] A moving join can already share a key with a
// settled body. Only the body's arrival makes its controls live.
export function settledBodies(frame: ImpactFrame) {
  const settled = new Set<string | null>();
  for (const { source, solid } of frame.faces) {
    if (
      source === "after" &&
      solid.phase === "settled" &&
      solid.section.glyphs.some((g) => g.part?.kind !== "join")
    )
      settled.add(solid.section.key);
  }
  return settled;
}

// CSS path() keeps a union of disjoint spans, with no cut through the air.
export function clip(rects: readonly Rect[]) {
  const path = rects
    .map(({ x, y, w, h }) => `M${x} ${y}h${w}v${h}H${x}Z`)
    .join("");
  return `path("${path}")`;
}

function plane(parent: HTMLElement) {
  const layer = parent.ownerDocument.createElement("div");
  layer.inert = true;
  layer.style.cssText = "position:absolute;inset:0;pointer-events:none";
  parent.append(layer);
  return layer;
}

// [LAW:one-source-of-truth] Only the moving letters need cell slots.
// The original host can coalesce adjacent runs and set fractional tracking.
// Keep its own text untouched for the release and the final handoff.
function letters(layer: HTMLElement, glyphs: readonly Glyph[]) {
  // The site scopes run attributes to a line. Keep the same CSS ancestry
  // even though each replacement must retain its own cell width.
  const line = layer.ownerDocument.createElement("span");
  line.className = "line";
  line.style.display = "contents";
  layer.append(line);
  const slots = glyphs.map((glyph) => {
    const { run, box } = glyph;
    const slot = layer.ownerDocument.createElement("span");
    const attrs = run.attrs ?? [];
    slot.className = attrs.join(" ");
    Object.assign(slot.style, styleOf({ ...run, attrs, clickable: false }), {
      position: "absolute",
      whiteSpace: "pre",
      overflow: "hidden",
      left: box.x + "px",
      top: box.y + "px",
      width: box.w + "px",
      height: box.h + "px",
      lineHeight: box.h + "px",
      color: glyph.foreground,
      backgroundColor: glyph.paper ?? "transparent",
    });
    line.append(slot);
    return { glyph, slot };
  });
  return (text: ReturnType<typeof paintGlyphs>) => {
    for (const { slot, glyph } of slots) {
      const shown = text.get(glyph.id);
      slot.hidden = shown == null;
      if (shown != null && slot.textContent !== shown) slot.textContent = shown;
    }
  };
}

// [LAW:carrying-cost] All material at its fitted coordinates can share
// one drawing per side. Only a shifting or compressing section needs a
// separate copy, and only while that transform is active.
function faces(parent: HTMLElement, before: Projection, after: Projection) {
  const sources = { before: before.element, after: after.element };
  const resting = { before: plane(parent), after: plane(parent) };
  resting.before.append(copyDrawing(before.element));
  resting.after.append(copyDrawing(after.element));
  type Part =
    | { kind: "whole"; layer: HTMLElement }
    | {
        kind: "letters";
        layer: HTMLElement;
        write: ReturnType<typeof letters>;
      };
  let moving = new Map<Section, Part>();
  return ({ faces, whole }: ImpactFrame) => {
    const regions: Record<Face["source"], Rect[]> = { before: [], after: [] };
    const active = new Map<Section, Part>();
    if (!whole)
      for (const {
        source,
        solid: { section },
        paint,
        shift,
        strain,
      } of faces) {
        let part = moving.get(section);
        switch (paint.kind) {
          case "transfer":
            for (const tile of paint.tiles) regions[source].push(tile);
            continue;
          case "whole":
            if (!shift && !strain) {
              for (const box of section.boxes) regions[source].push(box);
              continue;
            }
            if (part?.kind !== "whole") {
              const layer = plane(parent);
              layer.append(copyDrawing(sources[source]));
              layer.style.clipPath = clip(section.boxes);
              const first = section.boxes[0]!;
              layer.style.transformOrigin =
                "0 " + (first.y + first.h / 2) + "px";
              part = { kind: "whole", layer };
            }
            break;
          case "letters":
            if (part?.kind !== "letters") {
              const layer = plane(parent);
              part = {
                kind: "letters",
                layer,
                write: letters(layer, section.glyphs),
              };
            }
            part.write(paint.text);
            break;
        }
        active.set(section, part);
        part.layer.style.transform =
          shift || strain
            ? `translateY(${shift}px) scaleY(${1 - 0.09 * strain})`
            : "";
      }
    for (const [section, part] of moving)
      if (active.get(section) !== part) part.layer.remove();
    moving = active;
    for (const source of ["before", "after"] as const) {
      const layer = resting[source];
      layer.hidden = whole ? whole !== source : !regions[source].length;
      if (!layer.hidden)
        layer.style.clipPath = whole ? "" : clip(regions[source]);
    }
  };
}
/** The host positions the stage at the bar and provides the available
 * drawing bounds in that space. It owns elapsed time and removes the stage.
 */
export function mountImpact(
  stage: HTMLElement,
  before: Projection,
  after: Projection,
  view: Rect,
  options: Omit<Parameters<typeof impact>[2], "floor">,
) {
  const canvas = stage.ownerDocument.createElement("canvas");
  const air = sparks(
    canvas,
    view,
    stage.ownerDocument.defaultView!.devicePixelRatio,
  );
  const change = impact(before.picture, after.picture, {
    ...options,
    floor: view.y + view.h,
  });
  const root = plane(stage);
  const drawings = plane(root);
  let paint = faces(drawings, before, after);
  function refit(ms: number, next: Projection) {
    change.refit(ms, next.picture);
    if (!drawings.parentNode) return;
    drawings.replaceChildren();
    paint = faces(drawings, before, next);
  }
  root.append(canvas);
  function draw(frame: ImpactFrame, takeOver?: () => void) {
    // [LAW:single-enforcer] The live host takes over once, while airborne
    // light keeps cooling. A replay retains both drawings for seeking.
    if (drawings.parentNode) {
      if (takeOver && frame.whole === "after") {
        drawings.remove();
        takeOver();
      } else paint(frame);
    }
    air(frame);
  }
  return {
    get duration() {
      return change.duration;
    },
    get plan() {
      return change.plan;
    },
    at: change.at,
    refit,
    draw,
    remove: () => root.remove(),
  };
}
