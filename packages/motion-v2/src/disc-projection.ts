import { fraction, gcd, ratio, type Ratio } from "./binary.js";

interface Vector {
  readonly x: number;
  readonly y: number;
}
interface Exact {
  readonly x: Ratio;
  readonly y: Ratio;
}
interface Constraint<B> {
  readonly a: B;
  readonly b: B;
  readonly nx: number;
  readonly ny: number;
}
interface Mass {
  readonly mass: number;
}

const zero: Ratio = [0n, 1n];
function reduced(n: bigint, d: bigint): Ratio {
  if (!n) return zero;
  if (d < 0n) return reduced(-n, -d);
  const common = gcd(n, d);
  return [n / common, d / common];
}
const add = ([a, b]: Ratio, [c, d]: Ratio) => reduced(a * d + c * b, b * d);
const sub = ([a, b]: Ratio, [c, d]: Ratio) => reduced(a * d - c * b, b * d);
const mul = ([a, b]: Ratio, [c, d]: Ratio) => reduced(a * c, b * d);
const div = ([a, b]: Ratio, [c, d]: Ratio) => reduced(a * d, b * c);
const dot = (a: Exact, b: Exact) => add(mul(a.x, b.x), mul(a.y, b.y));

// A singular set has redundant constraints; the caller can use the
// iterative projection for that case.
function solve(matrix: Ratio[][], rhs: Ratio[]) {
  const rows = matrix.map((row, i) => [...row, rhs[i]!]);
  for (let i = 0; i < rows.length; i++) {
    const pivot = rows.findIndex((row, j) => j >= i && row[i]![0] !== 0n);
    if (pivot < 0) return undefined;
    [rows[i], rows[pivot]] = [rows[pivot]!, rows[i]!];
    const row = rows[i]!;
    const scale = row[i]!;
    for (let k = i; k <= rows.length; k++) row[k] = div(row[k]!, scale);
    for (let j = 0; j < rows.length; j++) {
      if (j === i) continue;
      const other = rows[j]!,
        factor = other[i]!;
      if (!factor[0]) continue;
      for (let k = i; k <= rows.length; k++)
        other[k] = sub(other[k]!, mul(factor, row[k]!));
    }
  }
  return rows.map((row) => row[rows.length]!);
}

// Contacts on a path couple only to their immediate neighbours. Order the
// edges once so any active subset can be solved by tridiagonal elimination.
function pathOrder<B>(
  contacts: ReadonlyArray<Constraint<B>>,
  incident: ReadonlyMap<B, number[]>,
) {
  if ([...incident.values()].some((edges) => edges.length > 2))
    return undefined;
  const end = [...incident].find(([, edges]) => edges.length === 1)?.[0];
  if (end === undefined) return undefined;
  const order = new Map<number, number>();
  let body: B = end;
  while (true) {
    const edge = incident.get(body)?.find((i) => !order.has(i));
    if (edge === undefined) break;
    order.set(edge, order.size);
    const c = contacts[edge]!;
    body = c.a === body ? c.b : c.a;
  }
  return order.size === contacts.length ? order : undefined;
}

function solvePath(
  indices: number[],
  order: ReadonlyMap<number, number>,
  coupling: (i: number, j: number) => Ratio,
  rhs: (i: number) => Ratio,
) {
  const sorted = [...indices].sort((a, b) => order.get(a)! - order.get(b)!);
  const diagonal = sorted.map((i) => coupling(i, i));
  const adjacent = sorted.slice(1).map((i, k) => coupling(sorted[k]!, i));
  const values = sorted.map(rhs);
  for (let i = 1; i < sorted.length; i++) {
    if (!diagonal[i - 1]![0]) return undefined;
    const factor = div(adjacent[i - 1]!, diagonal[i - 1]!);
    diagonal[i] = sub(diagonal[i]!, mul(factor, adjacent[i - 1]!));
    values[i] = sub(values[i]!, mul(factor, values[i - 1]!));
  }
  for (let i = sorted.length - 1; i >= 0; i--) {
    if (!diagonal[i]![0]) return undefined;
    if (i + 1 < sorted.length)
      values[i] = sub(values[i]!, mul(adjacent[i]!, values[i + 1]!));
    values[i] = div(values[i]!, diagonal[i]!);
  }
  const result = new Map(sorted.map((i, k) => [i, values[k]!]));
  return indices.map((i) => result.get(i)!);
}

// The dual active set gives each contact a nonnegative impulse. Keeping the
// calculation rational until publication preserves small shared momentum and
// avoids treating a rounded velocity as the exact compressed state.
export function projectPlanar<B extends Mass, C extends Constraint<B>>(
  contacts: readonly C[],
  input: ReadonlyMap<B, Vector>,
  offset: (contact: C) => number,
  visit: () => void,
) {
  const incident = new Map<B, number[]>();
  for (const [i, c] of contacts.entries())
    for (const body of [c.a, c.b]) {
      const edges = incident.get(body) ?? [];
      edges.push(i);
      incident.set(body, edges);
    }
  // Dense elimination is bounded to small islands. Long paths retain their
  // sparse structure even when the normals bend at an endpoint.
  const order =
    contacts.length > 12 ? pathOrder(contacts, incident) : undefined;
  if (contacts.length > 12 && !order) return undefined;
  const normals = contacts.map((c) => ({
    x: fraction(c.nx),
    y: fraction(c.ny),
  }));
  const velocity = new Map(
    [...input].map(([b, v]) => [b, { x: fraction(v.x), y: fraction(v.y) }]),
  );
  const masses = new Map([...input.keys()].map((b) => [b, fraction(b.mass)]));
  const bias = contacts.map((c, i) => {
    const a = velocity.get(c.a)!,
      b = velocity.get(c.b)!;
    return add(
      dot({ x: sub(b.x, a.x), y: sub(b.y, a.y) }, normals[i]!),
      fraction(offset(c)),
    );
  });
  const coupling = (i: number, j: number): Ratio => {
    const a = contacts[i]!,
      b = contacts[j]!;
    const parallel = dot(normals[i]!, normals[j]!);
    let mass: Ratio = zero;
    for (const [body, sign] of [
      [a.a, -1],
      [a.b, 1],
    ] as const) {
      const other = body === b.a ? -1 : body === b.b ? 1 : 0;
      if (other)
        mass = add(mass, div(fraction(sign * other), masses.get(body)!));
    }
    return mul(parallel, mass);
  };
  const neighbours = contacts.map((c) => [
    ...new Set([...incident.get(c.a)!, ...incident.get(c.b)!]),
  ]);
  const matrix = neighbours.map(
    (edges, i) => new Map(edges.map((j) => [j, coupling(i, j)])),
  );
  const coefficient = (i: number, j: number) => matrix[i]!.get(j) ?? zero;
  const solveActive = (indices: number[]) => {
    const rhs = (i: number) => sub(zero, bias[i]!);
    return order
      ? solvePath(indices, order, coefficient, rhs)
      : solve(
          indices.map((i) => indices.map((j) => coefficient(i, j))),
          indices.map(rhs),
        );
  };
  const impulses: Ratio[] = contacts.map(() => zero);
  const active = new Set<number>();
  // A loaded path often compresses in full. Its unconstrained solution is a
  // certificate when every impulse is nonnegative, avoiding one pivot per edge.
  if (order) {
    const indices = contacts.map((_, i) => i);
    const solution = solveActive(indices);
    if (solution?.every((v) => v[0] >= 0n))
      for (const [i, v] of solution.entries()) {
        impulses[i] = v;
        if (v[0]) active.add(i);
      }
  }
  for (let pass = 0; pass < 4 * contacts.length ** 2 + 1; pass++) {
    let entering = -1;
    for (let i = 0; i < contacts.length; i++) {
      visit();
      let speed = bias[i]!;
      for (const j of neighbours[i]!)
        if (active.has(j))
          speed = add(speed, mul(coefficient(i, j), impulses[j]!));
      if (speed[0] < 0n && !active.has(i)) {
        entering = i;
        break;
      }
    }
    if (entering < 0) {
      const exact = new Map<B, Exact>(velocity);
      for (const [i, c] of contacts.entries()) {
        const n = normals[i]!,
          impulse = impulses[i]!;
        if (!impulse[0]) continue;
        for (const [body, sign] of [
          [c.a, -1],
          [c.b, 1],
        ] as const) {
          const v = exact.get(body)!,
            scale = div(mul(fraction(sign), impulse), masses.get(body)!);
          exact.set(body, {
            x: add(v.x, mul(n.x, scale)),
            y: add(v.y, mul(n.y, scale)),
          });
        }
      }
      return {
        values: new Map(
          [...exact].map(([b, v]) => [
            b,
            { x: ratio(...v.x), y: ratio(...v.y) },
          ]),
        ),
        impulses: impulses.map((j) => ratio(...j)),
        exact,
      };
    }
    active.add(entering);
    let settled = false;
    for (let step = 0; step <= contacts.length; step++) {
      const indices = [...active];
      const solution = solveActive(indices);
      if (!solution) return undefined;
      if (solution.every((v) => v[0] >= 0n)) {
        for (const [k, i] of indices.entries()) impulses[i] = solution[k]!;
        for (const i of indices) if (!impulses[i]![0]) active.delete(i);
        settled = true;
        break;
      }
      let alpha: Ratio = [1n, 1n];
      for (const [k, i] of indices.entries()) {
        const next = solution[k]!;
        if (next[0] >= 0n) continue;
        const fraction = div(impulses[i]!, sub(impulses[i]!, next));
        if (sub(fraction, alpha)[0] < 0n) alpha = fraction;
      }
      for (const [k, i] of indices.entries()) {
        impulses[i] = add(
          impulses[i]!,
          mul(alpha, sub(solution[k]!, impulses[i]!)),
        );
        if (!impulses[i]![0]) active.delete(i);
      }
    }
    if (!settled) return undefined;
  }
  return undefined;
}
