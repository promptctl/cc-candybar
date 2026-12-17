import { impact, type Face, type ImpactFrame } from "../render/impact.js";
import {
  pictureOf,
  type Picture,
  type Rect,
  type Glyph,
} from "../render/picture.js";
import type { Section } from "../render/sections.js";
import { measureBar } from "./geometry.js";
import { styleOf } from "./rows.js";
import { sparks } from "./sparks.js";

// [LAW:effects-at-boundaries] The host supplies the accepted drawing and
// its measured glyphs together, both relative to the top left of the bar.
export interface Projection {
  readonly picture: Picture<"pixels">;
  readonly element: HTMLElement;
}

export function graphical(
  bar: HTMLElement,
  rows: Parameters<typeof pictureOf>[0],
): Projection | undefined {
  const picture = measureBar(bar, pictureOf(rows));
  if (!picture) return;
  const element = bar.cloneNode(true) as HTMLElement;
  for (const canvas of element.querySelectorAll("canvas")) canvas.remove();
  return { picture, element };
}

// CSS path() keeps a union of disjoint spans, with no cut through the air.
function clip(rects: readonly Rect[]) {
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
  return (text: ReadonlyMap<Glyph["id"], string>) => {
    for (const { slot, glyph } of slots) {
      const shown = text.get(glyph.id)!;
      slot.hidden = !shown.trim() && shown !== glyph.text;
      if (slot.textContent !== shown) slot.textContent = shown;
    }
  };
}

// [LAW:carrying-cost] All material at its fitted coordinates can share
// one drawing per side. Only a shifting or compressing section needs a
// separate copy, and only while that transform is active.
function faces(parent: HTMLElement, before: Projection, after: Projection) {
  const sources = { before: before.element, after: after.element };
  const resting = { before: plane(parent), after: plane(parent) };
  resting.before.append(before.element.cloneNode(true));
  resting.after.append(after.element.cloneNode(true));
  const moving = new Map<
    Section,
    { layer: HTMLElement; write?: ReturnType<typeof letters> }
  >();
  return ({ faces, whole }: ImpactFrame) => {
    const regions: Record<Face["source"], Rect[]> = { before: [], after: [] };
    const active = new Set<Section>();
    if (!whole)
      for (const {
        source,
        solid: { section },
        paint,
        shift,
        strain,
      } of faces) {
        if (paint.kind === "transfer") {
          for (const tile of paint.tiles) regions[source].push(tile);
          continue;
        }
        const typing = paint.kind === "letters";
        if (!typing && !shift && !strain) {
          for (const box of section.boxes) regions[source].push(box);
          continue;
        }
        active.add(section);
        let part = moving.get(section);
        if (!part || !!part.write !== typing) {
          part?.layer.remove();
          const layer = plane(parent);
          if (typing) part = { layer, write: letters(layer, section.glyphs) };
          else {
            layer.append(sources[source].cloneNode(true));
            layer.style.clipPath = clip(section.boxes);
            const first = section.boxes[0]!;
            layer.style.transformOrigin = "0 " + (first.y + first.h / 2) + "px";
            part = { layer };
          }
          moving.set(section, part);
        }
        if (paint.kind === "letters") part.write!(paint.text);
        part.layer.style.transform =
          shift || strain
            ? `translateY(${shift}px) scaleY(${1 - 0.09 * strain})`
            : "";
      }
    for (const [section, { layer }] of moving)
      if (!active.has(section)) {
        layer.remove();
        moving.delete(section);
      }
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
  const paint = faces(plane(root), before, after);
  root.append(canvas);
  function draw(frame: ImpactFrame) {
    paint(frame);
    air(frame);
  }
  return {
    ...change,
    draw,
    remove: () => root.remove(),
  };
}
