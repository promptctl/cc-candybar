import { draws } from "../utils/seed.js";
import type { Glyph, Picture, Rect } from "../render/picture.js";
import { placementsOf, type Section } from "../render/sections.js";

export type Region = Readonly<Rect>;
export const rowHeight = 30;
export const ground = 158;

export interface Span {
  left: number;
  right: number;
}
export interface Tile {
  readonly box: Region;
  readonly area: number;
  readonly source: { x: number; y: number };
}

export interface Segment {
  readonly box: Region;
  readonly group: string;
  readonly rows: readonly Span[];
  readonly pieces: readonly Tile[];
}
export type Layout = readonly Segment[];

// Live ink can change at any point in flight. Only the cut geometry
// determines whether we can keep the existing pieces and their identities.
function sameShape(
  prior: Segment,
  group: string,
  box: Region,
  rows: readonly Span[],
) {
  return (
    prior.group === group &&
    prior.box.x === box.x &&
    prior.box.y === box.y &&
    prior.box.w === box.w &&
    prior.box.h === box.h &&
    prior.rows.length === rows.length &&
    rows.every(
      ({ left, right }, i) =>
        left === prior.rows[i]!.left && right === prior.rows[i]!.right,
    )
  );
}

export function segment(
  group: string,
  box: Region,
  rows: readonly Span[],
  seed: number,
): Segment {
  // A surface effect only needs the fitted contour. Materialize the cuts
  // on the first physical pass and share them across unchanged fits.
  let pieces: readonly Tile[] | undefined;
  return {
    group,
    box,
    rows,
    get pieces() {
      return (pieces ??= cut(box, rows, seed));
    },
  };
}

// Each fragment occupies a rectangular patch of a label texture. Its ink
// can be narrower on every row, including a completely transparent first row.
function cut(label: Region, rows: readonly Span[], seed: number) {
  const random = draws(seed);
  const pieces: Tile[] = [];

  function visit(box: Region) {
    const { x, y, w, h } = box;
    const key = [x, y, w, h].join("/");
    const span = Math.max(w, h);
    if (span > 13 || w * h > 17 + 120 * random("grain/" + key) ** 3) {
      const offset = Math.round(span * (0.34 + 0.32 * random("cut/" + key)));
      if (w > h) {
        visit({ x, y, w: offset, h });
        visit({ x: x + offset, y, w: w - offset, h });
      } else {
        visit({ x, y, w, h: offset });
        visit({ x, y: y + offset, w, h: h - offset });
      }
      return;
    }

    const top = y - label.y;
    let area = 0;
    for (let i = 0; i < h; ++i) {
      const row = rows[top + i]!;
      const left = Math.max(0, row.left - x);
      const right = Math.min(w, row.right - x);
      if (right <= left) continue;
      area += right - left;
    }
    if (area) pieces.push({ box, area, source: { x: x - label.x, y: top } });
  }

  visit(label);
  return pieces;
}

// A join can span several cells. Both neighbours use the same seam and
// the orientation of the central separator, including a reversed cap.
function edge(
  glyphs: readonly Glyph[],
  group: string,
  side: "left" | "right",
  profile: readonly number[],
  end: number,
) {
  const cells = glyphs.filter(
    (g) => g.part?.kind === "join" && g.part[side] === group,
  );
  const tip = cells[Math.floor(cells.length / 2)];
  if (!tip) return () => end;
  const { x, w } = tip.box;
  return (i: number) => {
    const reach = Math.round(profile[i]! * w * 2) * 0.5;
    if (tip.text === "\ue0b0") return x + reach;
    if (tip.text === "\ue0b2") return x + w - reach;
    return Math.round(x + w / 2);
  };
}

export function fitMaterial(
  picture: Picture<"pixels">,
  profile: readonly number[],
  seed: number,
  previous?: { seed: number; segments: Layout },
) {
  const prior = previous?.seed === seed ? previous.segments : undefined;
  const segments: Segment[] = [],
    labels: Array<Section & { segment: Segment; menuRow?: string }> = [];
  for (const { key, glyphs, boxes } of placementsOf(picture).values()) {
    const group = key!;
    for (const box of boxes) {
      const row = glyphs.filter(
        (g) =>
          g.box.y === box.y &&
          g.box.x + g.box.w > box.x &&
          g.box.x < box.x + box.w,
      );
      const body = row.find((g) => g.part?.kind === "body")?.part;
      if (body?.kind !== "body") continue;
      const left = edge(row, group, "right", profile, box.x),
        right = edge(row, group, "left", profile, box.x + box.w);
      const spans = profile.map((_, i) => ({ left: left(i), right: right(i) }));
      // A menu can prepend a row while leaving the bar geometry intact.
      // Share cuts only. Each side has its own labels and physical bodies.
      const current = prior?.find((s) => sameShape(s, group, box, spans));
      const piece = current ?? segment(group, box, spans, seed);
      if (
        !spans.some(
          (s) => Math.min(box.x + box.w, s.right) > Math.max(box.x, s.left),
        )
      )
        continue;
      segments.push(piece);
      labels.push({
        key,
        glyphs: row,
        boxes: [box],
        segment: piece,
        menuRow: body.menuRow,
      });
    }
  }
  const unchanged =
    prior &&
    prior.length === segments.length &&
    segments.every((s, i) => s === prior[i]);
  return { seed, segments: unchanged ? prior : segments, labels };
}

export function intersect(a: Segment, b: Segment) {
  if (a.box.y !== b.box.y) return false;
  return a.rows.some(
    ({ left, right }, i) => left < b.rows[i]!.right && right > b.rows[i]!.left,
  );
}
