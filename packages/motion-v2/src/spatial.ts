import { fraction, insideRadius } from "./binary.js";

// A persistent hash trie lets a moving grain replace its cell and number
// entries without copying the other cells. Hash collisions share a leaf.
interface Entry<V> {
  readonly key: string;
  readonly value: V;
}
interface Node<V> {
  readonly left?: Node<V>;
  readonly right?: Node<V>;
  readonly entries?: ReadonlyArray<Entry<V>>;
}
export interface SpatialWork {
  indexVisits: number;
  candidates: number;
  evaluations: number;
  writes: number;
}
function hash(key: string) {
  let value = 2166136261;
  for (let i = 0; i < key.length; i++)
    value = Math.imul(value ^ key.charCodeAt(i), 16777619);
  return value >>> 0;
}
function lookup<V>(root: Node<V> | undefined, key: string, work?: SpatialWork) {
  const code = hash(key);
  let node = root;
  for (let bit = 0; node; bit++) {
    if (work) work.indexVisits++;
    if (bit === 32)
      return node.entries?.find((entry) => entry.key === key)?.value;
    node = (code >>> bit) & 1 ? node.right : node.left;
  }
  return undefined;
}
function replace<V>(
  root: Node<V> | undefined,
  key: string,
  value: V | undefined,
  work?: SpatialWork,
) {
  const code = hash(key);
  function edit(node: Node<V> | undefined, bit: number): Node<V> | undefined {
    if (work) work.indexVisits++;
    if (bit === 32) {
      const entries = (node?.entries ?? []).filter(
        (entry) => entry.key !== key,
      );
      if (value !== undefined) entries.push({ key, value });
      if (!entries.length) return undefined;
      if (work) work.writes++;
      return { entries };
    }
    const right = !!((code >>> bit) & 1);
    const child = edit(right ? node?.right : node?.left, bit + 1);
    const left = right ? node?.left : child;
    const next = right ? child : node?.right;
    if (!left && !next) return undefined;
    if (work) work.writes++;
    return { left, right: next };
  }
  return edit(root, 0);
}
function entries<V>(
  root: Node<V> | undefined,
  take: (value: V) => void,
  work?: SpatialWork,
) {
  if (!root) return;
  if (work) work.indexVisits++;
  if (root.entries) for (const entry of root.entries) take(entry.value);
  else {
    entries(root.left, take, work);
    entries(root.right, take, work);
  }
}

export interface SpatialPoint<I extends symbol> {
  readonly id: I;
  readonly number: number;
  readonly x: number;
  readonly y: number;
}
export interface Spatial<I extends symbol> {
  readonly radius: number;
  readonly get: (
    number: number,
    work?: SpatialWork,
  ) => SpatialPoint<I> | undefined;
  readonly first: () => SpatialPoint<I> | undefined;
  readonly each: (
    take: (point: SpatialPoint<I>) => void,
    work?: SpatialWork,
  ) => void;
  readonly near: (
    x: number,
    y: number,
    take: (point: SpatialPoint<I>) => void,
    work?: SpatialWork,
  ) => void;
  readonly change: (
    before: SpatialPoint<I> | undefined,
    after: SpatialPoint<I> | undefined,
    work?: SpatialWork,
  ) => Spatial<I>;
}

export function spatial<I extends symbol>(radius: number): Spatial<I> {
  if (!(radius > 0) || !Number.isFinite(radius))
    throw RangeError("invalid spatial radius");
  const [r, rd] = fraction(radius);
  // Exact floor avoids losing a neighboring cell when division rounds to an
  // integer, and also covers finite coordinates whose quotient overflows.
  function cell(x: number) {
    const [n, d] = fraction(x);
    const a = n * rd,
      b = d * r;
    return a < 0n ? -((-a + b - 1n) / b) : a / b;
  }
  const key = (x: bigint, y: bigint) => `${x},${y}`;
  type Point = SpatialPoint<I>;
  type Bucket = readonly Point[];
  function index(cells?: Node<Bucket>, numbers?: Node<Point>): Spatial<I> {
    return {
      radius,
      get: (number, work) => lookup(numbers, String(number), work),
      first() {
        let node = numbers;
        while (node && !node.entries) node = node.left ?? node.right;
        return node?.entries?.[0]?.value;
      },
      each: (take, work) => entries(numbers, take, work),
      near(x, y, take, work) {
        const i = cell(x),
          j = cell(y);
        for (let dx = -1n; dx <= 1n; dx++)
          for (let dy = -1n; dy <= 1n; dy++)
            for (const point of lookup(cells, key(i + dx, j + dy), work) ??
              []) {
              if (work) work.candidates++;
              if (insideRadius(x, y, point.x, point.y, radius)) take(point);
            }
      },
      change(before, after, work) {
        if (
          before &&
          after &&
          before.id === after.id &&
          before.x === after.x &&
          before.y === after.y
        )
          return this;
        let next = cells,
          names = numbers;
        if (before) {
          const k = key(cell(before.x), cell(before.y));
          const bucket = (lookup(next, k, work) ?? []).filter(
            (p) => p.id !== before.id,
          );
          next = replace(next, k, bucket.length ? bucket : undefined, work);
          names = replace(names, String(before.number), undefined, work);
        }
        if (after) {
          const k = key(cell(after.x), cell(after.y));
          next = replace(
            next,
            k,
            [...(lookup(next, k, work) ?? []), after],
            work,
          );
          names = replace(names, String(after.number), after, work);
        }
        return index(next, names);
      },
    };
  }
  return index();
}
