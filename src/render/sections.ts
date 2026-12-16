import type { Part } from "./part.js";
import type { Glyph, MeasuredBar, Rect } from "./picture.js";

// [LAW:types-are-the-program] A diagnostic or handoff has real paint, but
// no placement identity. It moves as a single anonymous section.
type Owner = string | null;
type Box = Readonly<Rect>;
export interface Section {
  readonly key: Owner;
  readonly glyphs: readonly Glyph[];
  readonly boxes: readonly Box[];
}

// [LAW:single-enforcer] On a fractional grid, 5 * width + width can exceed
// 6 * width by a rounding error. Only forgive arithmetic noise at that edge.
function difference(a: number, b: number) {
  const error = Number.EPSILON * Math.max(Math.abs(a), Math.abs(b)) * 2;
  return Math.abs(a - b) <= error ? 0 : a - b;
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

// [LAW:one-source-of-truth] Walk the committed lines once per partition.
// Each shared join appears once here, even though both footprints reference it.
function sections(bar: MeasuredBar, owner: (part?: Part) => Owner | undefined) {
  const groups = new Map<Owner, { glyphs: Glyph[]; boxes: Box[] }>();
  for (const line of bar.picture.lines) {
    for (const glyph of line) {
      const key = owner(glyph.part);
      if (key === undefined) continue;
      let group = groups.get(key);
      if (!group) {
        group = { glyphs: [], boxes: [] };
        groups.set(key, group);
      }
      group.glyphs.push(glyph);
      if (glyph.ink === undefined && glyph.paper === undefined) continue;
      const box = bar.bounds.get(glyph);
      if (!box)
        throw new Error(`Missing bounds for ${key} on row ${glyph.row}`);
      if (box.w > 0 && box.h > 0) group.boxes.push(box);
    }
  }
  const result = new Map<Owner, Section>();
  for (const [key, { glyphs, boxes }] of groups)
    if (boxes.length) result.set(key, { key, glyphs, boxes: occupied(boxes) });
  return result;
}

function sameSpace(a: Section, b: Section) {
  return (
    a.boxes.length === b.boxes.length &&
    a.boxes.every(({ x, y, w, h }, i) => {
      const other = b.boxes[i]!;
      return (
        !difference(x, other.x) &&
        !difference(y, other.y) &&
        !difference(x + w, other.x + other.w) &&
        !difference(y + h, other.y + other.h)
      );
    })
  );
}

// [LAW:decomposition] Decide which bodies and which dividers stay before
// attaching a divider to a moving neighbour. A|B becoming A|C or just A
// can change the divider without ever moving A's text.
function retained(
  before: MeasuredBar,
  after: MeasuredBar,
  replace: ReadonlySet<string>,
) {
  function candidate(part?: Part) {
    if (!part) return null;
    if (part.kind === "body")
      return replace.has(part.key) ? undefined : JSON.stringify(part.key);
    if (
      (part.left !== undefined && replace.has(part.left)) ||
      (part.right !== undefined && replace.has(part.right))
    )
      return undefined;
    return JSON.stringify([part.left, part.right]);
  }
  const old = sections(before, candidate);
  const kept = new Set<Owner>();
  for (const [id, next] of sections(after, candidate)) {
    const prior = old.get(id);
    if (prior && sameSpace(prior, next)) kept.add(id);
  }
  return (part?: Part) => {
    const id = candidate(part);
    return id !== undefined && kept.has(id);
  };
}

export function changingSections(
  before: MeasuredBar,
  after: MeasuredBar,
  replace?: ReadonlySet<string>,
) {
  const stays = replace ? retained(before, after, replace) : () => false;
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
  const moving = (p?: Part) => (stays(p) ? undefined : owner(p));
  return {
    outgoing: [...sections(before, moving).values()],
    incoming: [...sections(after, moving).values()],
    held: replace
      ? [...sections(after, (p) => (stays(p) ? owner(p) : undefined)).values()]
      : [],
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
