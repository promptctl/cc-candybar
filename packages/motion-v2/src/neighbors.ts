import { components, fraction } from "./binary.js";
import { inUnit, type Quantity } from "./description.js";

// One visit per identity. Coordinates are world metres in a single reading.
export interface Positions<Id extends symbol> {
  visit(read: (id: Id, x: number, y: number) => void): void | undefined;
}
type Pair<A, B> = (a: A, b: B) => void;

function reach(radius: Quantity<"m">) {
  const r = inUnit("m", radius);
  if (r < 0) throw RangeError("negative radius");
  return r;
}

function inside(x: number, y: number, a: number, b: number, r: number) {
  const dx = x - a,
    dy = y - b;
  if (Math.abs(dx) > r || Math.abs(dy) > r) return false;
  const d = dx * dx + dy * dy,
    limit = r * r;
  // Two differences, squaring and addition. If rounding could decide the
  // strict inequality, compare the original binary coordinates exactly.
  if (
    limit >= 2 ** -1022 &&
    Number.isFinite(limit) &&
    Math.abs(d - limit) > 8 * Number.EPSILON * limit
  )
    return d < limit;
  const [ax, ay, ad] = components(x, y),
    [bx, by, bd] = components(a, b);
  const [n, den] = fraction(r);
  return (
    ((ax * bd - bx * ad) ** 2n + (ay * bd - by * ad) ** 2n) * den ** 2n <
    (n * ad * bd) ** 2n
  );
}

function each<I extends symbol>(
  points: Positions<I>,
  take: (id: I, x: number, y: number) => void,
) {
  let live = true;
  try {
    const done = points.visit((id, x, y) => {
      if (!live) throw Error("finished position traversal");
      if (typeof id !== "symbol" || !Number.isFinite(x) || !Number.isFinite(y))
        throw TypeError("invalid position");
      take(id, x, y);
    });
    if (done !== undefined)
      throw Error("expected synchronous position traversal");
  } finally {
    live = false;
  }
}

export function neighbors<B extends symbol>(points: Positions<B>) {
  const ids: B[] = [],
    xs: number[] = [],
    ys: number[] = [];
  each(points, (id, x, y) => {
    ids.push(id);
    xs.push(x);
    ys.push(y);
  });
  // A balanced k-d tree in one permutation. The middle row of each
  // interval splits the search, alternating x and y down the tree.
  const order = Uint32Array.from(ids, (_, i) => i);
  function partition(lo: number, hi: number, horizontal: boolean) {
    if (hi - lo < 2) return;
    const axis = horizontal ? xs : ys;
    order.subarray(lo, hi).sort((i, j) => axis[i]! - axis[j]!);
    const mid = Math.floor((lo + hi) / 2);
    partition(lo, mid, !horizontal);
    partition(mid + 1, hi, !horizontal);
  }
  partition(0, ids.length, true);

  function search<A extends symbol>(
    id: A,
    x: number,
    y: number,
    after: number,
    radius: number,
    accept: Pair<A, B>,
  ) {
    function visit(lo: number, hi: number, horizontal: boolean) {
      if (lo >= hi) return;
      const mid = Math.floor((lo + hi) / 2);
      const i = order[mid]!,
        a = xs[i]!,
        b = ys[i]!;
      const delta = horizontal ? x - a : y - b;
      if (i > after && !Object.is(id, ids[i]) && inside(x, y, a, b, radius))
        accept(id, ids[i]!);
      // Include equality in the broad phase. The subtraction can round
      // an interior separation to exactly the radius.
      if (delta <= radius) visit(lo, mid, !horizontal);
      if (delta >= -radius) visit(mid + 1, hi, !horizontal);
    }
    visit(0, ids.length, true);
  }
  return Object.freeze({
    between<A extends symbol>(
      from: Positions<A>,
      radius: Quantity<"m">,
      accept: Pair<A, B>,
    ) {
      const r = reach(radius);
      each(from, (id, x, y) => search(id, x, y, -1, r, accept));
    },
    within(radius: Quantity<"m">, accept: Pair<B, B>) {
      const r = reach(radius);
      for (let i = 0; i < ids.length; i++)
        search(ids[i]!, xs[i]!, ys[i]!, i, r, accept);
    },
  });
}
