import { fraction, gcd, ratio, type Ratio } from "./binary.js";
import type { DiscBody } from "./disc-motion.js";

type Vector = { readonly x: number; readonly y: number };
type Exact = { readonly x: Ratio; readonly y: Ratio };
type Constraint = {
  readonly a: DiscBody;
  readonly b: DiscBody;
  readonly nx: number;
  readonly ny: number;
};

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

// Solve a small active system by elimination. A singular set has redundant
// constraints; the caller can use the iterative projection for that case.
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

// The dual active set gives each contact a nonnegative impulse. Keeping the
// calculation rational until publication preserves small shared momentum and
// avoids treating a rounded velocity as the exact compressed state.
export function projectPlanar<C extends Constraint>(
  contacts: readonly C[],
  input: ReadonlyMap<DiscBody, Vector>,
  offset: (contact: C) => number,
  visit: () => void,
) {
  // Larger or singular islands use the bounded iterative solver.
  if (contacts.length > 12) return undefined;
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
  const matrix = contacts.map((a, i) =>
    contacts.map((b, j) => {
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
    }),
  );
  let impulses: Ratio[] = contacts.map(() => zero);
  const active = new Set<number>();
  for (let pass = 0; pass < 4 * contacts.length ** 2 + 1; pass++) {
    let entering = -1;
    for (let i = 0; i < contacts.length; i++) {
      visit();
      let speed = bias[i]!;
      for (const j of active)
        speed = add(speed, mul(matrix[i]![j]!, impulses[j]!));
      if (speed[0] < 0n && !active.has(i)) {
        entering = i;
        break;
      }
    }
    if (entering < 0) {
      const exact = new Map<DiscBody, Exact>(velocity);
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
      const solution = solve(
        indices.map((i) => indices.map((j) => matrix[i]![j]!)),
        indices.map((i) => sub(zero, bias[i]!)),
      );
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
