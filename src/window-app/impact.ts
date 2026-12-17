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
  const slots = glyphs.map((glyph) => {
    const { run, box } = glyph;
    const slot = layer.ownerDocument.createElement("span");
    slot.className = run.attrs?.join(" ") ?? "";
    Object.assign(slot.style, styleOf(run), {
      position: "absolute",
      whiteSpace: "pre",
      overflow: "hidden",
      left: box.x + "px",
      top: box.y + "px",
      width: box.w + "px",
      height: box.h + "px",
      lineHeight: box.h + "px",
      color: glyph.ink ?? "inherit",
      backgroundColor: glyph.paper ?? "transparent",
    });
    layer.append(slot);
    return { glyph, slot };
  });
  return (text: NonNullable<Face["text"]>) => {
    for (const { slot, glyph } of slots) {
      const shown = text.get(glyph.id)!;
      slot.hidden = !shown.trim() && shown !== glyph.text;
      if (slot.textContent !== shown) slot.textContent = shown;
    }
  };
}

function faceLayer(parent: HTMLElement, source: HTMLElement, section: Section) {
  const layer = plane(parent);
  const native = plane(layer);
  native.append(source.cloneNode(true));
  const original = clip(section.boxes);
  const cells = plane(layer);
  let write: ReturnType<typeof letters> | undefined;
  const first = section.boxes[0]!;
  layer.style.transformOrigin = "0 " + (first.y + first.h / 2) + "px";
  return {
    layer,
    draw({ mask, light, shift, strain = 0, text }: Face) {
      layer.hidden = mask?.length === 0;
      if (layer.hidden) return;
      native.hidden = !!text;
      cells.hidden = !text;
      if (text) {
        write ??= letters(cells, section.glyphs);
        write(text);
      }
      native.style.clipPath = mask ? clip(mask) : original;
      layer.style.transform =
        shift || strain
          ? `translateY(${shift}px) scaleY(${1 - 0.09 * strain})`
          : "";
      const heat = Math.max(strain, light);
      layer.style.filter = heat ? `brightness(${1 + 0.46 * heat})` : "";
    },
  };
}

// [LAW:decomposition] Embers can still fly over a fully seated bar.
function faces(parent: HTMLElement, before: Projection, after: Projection) {
  const layers = new Map<Section, ReturnType<typeof faceLayer>>();
  const native = plane(parent);
  const drawings = {
    before: before.element.cloneNode(true),
    after: after.element.cloneNode(true),
  };
  return ({ faces, whole }: ImpactFrame) => {
    for (const { layer } of layers.values()) layer.hidden = true;
    native.hidden = !whole;
    if (whole) {
      if (native.firstChild !== drawings[whole])
        native.replaceChildren(drawings[whole]);
      return;
    }
    for (const face of faces) {
      const { solid } = face;
      let part = layers.get(solid.section);
      if (!part) {
        const old =
          solid.phase === "waiting" ||
          (solid.phase === "moving" && solid.cue.kind === "exit");
        part = faceLayer(
          parent,
          old ? before.element : after.element,
          solid.section,
        );
        layers.set(solid.section, part);
      }
      part.draw(face);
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
