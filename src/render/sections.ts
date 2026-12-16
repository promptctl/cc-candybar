import type { Glyph, MeasuredBar, Rect } from "./picture.js";

export interface Section {
  readonly key: string;
  readonly glyphs: readonly Glyph[];
  readonly boxes: readonly Rect[];
}

// [LAW:one-source-of-truth] Both footprints reference a shared seam. Walk
// physical lines once and carry the seam with the departing side of a partial
// change, otherwise with its left neighbour. Its glyph still names both.
function sections(
  bar: MeasuredBar,
  replace?: ReadonlySet<string>,
): Map<string, Section> {
  const byKey = new Map<
    string,
    { key: string; glyphs: Glyph[]; boxes: Rect[] }
  >();
  for (const line of bar.picture.lines) {
    for (const glyph of line) {
      const { part } = glyph;
      if (!part) continue;
      const key =
        part.kind === "body"
          ? part.key
          : part.right !== undefined && replace?.has(part.right)
            ? part.right
            : (part.left ?? part.right);
      let section = byKey.get(key);
      if (!section) {
        section = { key, glyphs: [], boxes: [] };
        byKey.set(key, section);
      }
      section.glyphs.push(glyph);
      if (glyph.ink === undefined && glyph.paper === undefined) continue;
      const box = bar.bounds.get(glyph);
      if (!box)
        throw new Error(`Missing bounds for ${key} on row ${glyph.row}`);
      if (box.w <= 0 || box.h <= 0) continue;
      // A wide glyph can replace two narrow glyphs without moving the label.
      const last = section.boxes.at(-1);
      if (
        last &&
        last.y === box.y &&
        last.h === box.h &&
        last.x + last.w === box.x
      )
        section.boxes[section.boxes.length - 1] = {
          ...last,
          w: box.x + box.w - last.x,
        };
      else section.boxes.push(box);
    }
  }
  for (const [key, section] of byKey)
    if (!section.boxes.length) byKey.delete(key);
  return byKey;
}

function sameSpace(a: Section, b: Section) {
  return (
    a.boxes.length === b.boxes.length &&
    a.boxes.every(({ x, y, w, h }, i) => {
      const other = b.boxes[i]!;
      return x === other.x && y === other.y && w === other.w && h === other.h;
    })
  );
}

// Full switches replace even identical labels. For a selective change,
// unselected placements in the same space show their current readings.
export function changingSections(
  before: MeasuredBar,
  after: MeasuredBar,
  replace?: ReadonlySet<string>,
) {
  const outgoing = sections(before, replace);
  const incoming = sections(after, replace);
  const held: Section[] = [];
  if (replace) {
    for (const [key, next] of incoming) {
      const old = outgoing.get(key);
      if (!replace.has(key) && old && sameSpace(old, next)) {
        held.push(next);
        outgoing.delete(key);
        incoming.delete(key);
      }
    }
  }
  return {
    outgoing: [...outgoing.values()],
    incoming: [...incoming.values()],
    held,
  };
}

// [LAW:single-enforcer] Test actual paint, never a bounding box around a
// wrapped label. A common edge is free. Even a partial cell of overlap isn't.
export function intersects(a: Section, b: Section): boolean {
  return a.boxes.some((p) =>
    b.boxes.some(
      (q) =>
        p.x < q.x + q.w &&
        q.x < p.x + p.w &&
        p.y < q.y + q.h &&
        q.y < p.y + p.h,
    ),
  );
}

export function neighbours(a: Section, b: Section): boolean {
  return a.boxes.some((p) =>
    b.boxes.some(
      (q) => p.y === q.y && (p.x + p.w === q.x || q.x + q.w === p.x),
    ),
  );
}
