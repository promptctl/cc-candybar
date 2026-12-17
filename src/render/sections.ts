import type { Part } from "./part.js";
import {
  solid,
  type Glyph,
  type Picture,
  type Rect,
  type Units,
} from "./picture.js";

// [LAW:types-are-the-program] A diagnostic or handoff has real paint, but
// no placement identity. It moves as a single anonymous section.
type Owner = string | null;
type Box = Readonly<Rect>;
export interface Section<G extends Glyph = Glyph> {
  readonly key: Owner;
  readonly glyphs: readonly G[];
  readonly boxes: readonly Box[];
}

// [LAW:one-source-of-truth] Timing and recoil both cross the physical gap
// between occupied spans. A point strike has zero width and height.
export function gap(p: Box, q: Box) {
  return Math.hypot(
    Math.max(0, q.x - p.x - p.w, p.x - q.x - q.w),
    Math.max(0, q.y - p.y - p.h, p.y - q.y - q.h),
  );
}

export function nearestGap(from: readonly Box[], to: Pick<Section, "boxes">) {
  let nearest = Infinity;
  for (const p of from)
    for (const q of to.boxes) nearest = Math.min(nearest, gap(p, q));
  return nearest;
}

// [LAW:single-enforcer] On a fractional grid, 5 * width + width can exceed
// 6 * width by a rounding error. Translating towards zero still carries
// the original coordinate's precision.
function difference(a: number, b: number, shift = 0) {
  const magnitude = Math.max(Math.abs(a), Math.abs(b), Math.abs(shift));
  const delta = a + shift - b;
  return Math.abs(delta) <= Number.EPSILON * magnitude * 2 ? 0 : delta;
}

// Preserve glyph order for paint. Compare occupied intervals in physical
// order so two narrow glyphs and one wide glyph can occupy the same space.
function occupied(boxes: Box[]) {
  const spans: Box[] = [];
  for (const b of boxes.sort((a, b) => a.y - b.y || a.x - b.x)) {
    const last = spans.at(-1);
    if (
      last &&
      last.y === b.y &&
      last.h === b.h &&
      difference(b.x, last.x + last.w) <= 0
    ) {
      spans[spans.length - 1] = {
        ...last,
        w: Math.max(last.w, b.x + b.w - last.x),
      };
    } else spans.push(b);
  }
  return spans;
}

// [LAW:one-source-of-truth] A seam belongs to both adjoining placements
// for inspection. Paint assigns it to exactly one moving neighbour.
function placements(part: Part): readonly string[] {
  if (part.kind === "body") return [part.key];
  if (part.left === undefined) return [part.right];
  if (part.right === undefined || part.left === part.right) return [part.left];
  return [part.left, part.right];
}

type Partition<Key extends Owner> = (part?: Part) => readonly Key[];

function partition<Key extends Owner, R extends Glyph["run"]>(
  bar: Picture<Units, R>,
  keys: Partition<Key>,
) {
  const groups = new Map<Key, Array<Glyph<R>>>();
  for (const line of bar.lines) {
    for (const glyph of line) {
      for (const key of keys(glyph.part)) {
        const group = groups.get(key);
        if (group) group.push(glyph);
        else groups.set(key, [glyph]);
      }
    }
  }
  const result = new Map<Key, Section<Glyph<R>>>();
  for (const [key, glyphs] of groups) {
    const boxes = occupied(glyphs.filter(solid).map((g) => g.box));
    // [LAW:domain-language] Preserve padding and accents alongside their
    // label. A fully transparent group has nothing to clear or animate.
    if (boxes.length) result.set(key, { key, glyphs, boxes });
  }
  return result;
}

export function placementsOf<R extends Glyph["run"]>(
  picture: Picture<Units, R>,
) {
  return partition(picture, (part) => (part ? placements(part) : []));
}

// [LAW:domain-language] A translation preserves every occupied interval,
// even when a wrapped label changes both its position and its shape.
export function* changes<Key extends Owner>(
  before: ReadonlyMap<Key, Section>,
  after: ReadonlyMap<Key, Section>,
) {
  for (const [key, old] of before) {
    const next = after.get(key);
    if (!next) {
      yield { kind: "removed", key } as const;
      continue;
    }
    const dx = difference(next.boxes[0]!.x, old.boxes[0]!.x);
    const dy = difference(next.boxes[0]!.y, old.boxes[0]!.y);
    const resized =
      old.boxes.length !== next.boxes.length ||
      old.boxes.some(({ x, y, w, h }, i) => {
        const other = next.boxes[i]!;
        return (
          difference(x, other.x, dx) ||
          difference(y, other.y, dy) ||
          difference(x + w, other.x + other.w, dx) ||
          difference(y + h, other.y + other.h, dy)
        );
      });
    yield {
      kind: "retained",
      key,
      moved: dx !== 0 || dy !== 0,
      resized,
    } as const;
  }
  for (const key of after.keys())
    if (!before.has(key)) yield { kind: "added", key } as const;
}

// [LAW:decomposition] A|B becoming A|C can move just the divider.
// Compare the ordered pair of neighbours independently of either body.
function identity(part?: Part): Owner {
  if (!part) return null;
  return part.kind === "body"
    ? JSON.stringify(part.key)
    : JSON.stringify([part.left, part.right]);
}

function retained(
  before: Picture,
  after: Picture,
  replace: ReadonlySet<string>,
) {
  const candidate: Partition<Owner> = (part) =>
    part && placements(part).some((key) => replace.has(key))
      ? []
      : [identity(part)];
  const kept = new Set<Owner>();
  for (const change of changes(
    partition(before, candidate),
    partition(after, candidate),
  )) {
    if (change.kind === "retained" && !change.moved && !change.resized)
      kept.add(change.key);
  }
  return (part?: Part) => kept.has(identity(part));
}

export type Replacement = "all" | ReadonlySet<string>;

export function changingSections<U extends Units>(
  before: Picture<U>,
  after: Picture<NoInfer<U>>,
  replace: Replacement,
) {
  const stays =
    replace === "all" ? () => false : retained(before, after, replace);
  function owner(part?: Part): Owner {
    if (!part) return null;
    if (part.kind === "body") return part.key;
    if (
      part.right !== undefined &&
      (part.left === undefined || stays({ kind: "body", key: part.left }))
    )
      return part.right;
    return part.left ?? part.right;
  }
  const moving: Partition<Owner> = (p) => (stays(p) ? [] : [owner(p)]);
  return {
    outgoing: [...partition(before, moving).values()],
    incoming: [...partition(after, moving).values()],
    held:
      replace === "all"
        ? []
        : [...partition(after, (p) => (stays(p) ? [owner(p)] : [])).values()],
  };
}

// [LAW:single-enforcer] A common edge is free. Even a partial cell of
// overlap counts. Keep the overlap itself as a possible point of impact.
export function intersection(a: Section, b: Section): Box | undefined {
  for (const p of a.boxes)
    for (const q of b.boxes) {
      const x = Math.max(p.x, q.x),
        y = Math.max(p.y, q.y);
      const w = difference(Math.min(p.x + p.w, q.x + q.w), x);
      const h = difference(Math.min(p.y + p.h, q.y + q.h), y);
      if (w > 0 && h > 0) return { x, y, w, h };
    }
  return undefined;
}

// Adjacency is a property of the fitted strip. Plain dividers include
// transparent spaces which never obstruct an arrival.
export function neighbours(a: Section, b: Section): boolean {
  return a.glyphs.some((p) =>
    b.glyphs.some(
      (q) => p.row === q.row && (p.to === q.from || q.to === p.from),
    ),
  );
}
