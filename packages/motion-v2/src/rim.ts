import { rootRatio, squaredLength } from "./binary.js";
import type { Point } from "./description.js";
import { capturePoint } from "./geometry.js";
import { common, compare, coordinates, linearCombination } from "./planar.js";
import { locate, rimEdges, type Region } from "./region.js";

type Coordinates = ReturnType<typeof coordinates>;
type Square = readonly [numerator: bigint, denominator: bigint];
type Segment<R extends symbol> = readonly [start: Point<R>, end: Point<R>];

interface Projection {
  readonly square: Square;
  readonly along: bigint;
  readonly length: bigint;
}

function projected(
  at: Coordinates,
  a: Coordinates,
  b: Coordinates,
): Projection {
  const scale = common(at[2], common(a[2], b[2]));
  const i = scale / at[2];
  const j = scale / a[2];
  const k = scale / b[2];
  const x = at[0] * i - a[0] * j;
  const y = at[1] * i - a[1] * j;
  const dx = b[0] * k - a[0] * j;
  const dy = b[1] * k - a[1] * j;
  const along = x * dx + y * dy;
  const length = squaredLength(dx, dy);
  const units = scale * scale;
  if (along <= 0n)
    return { square: [squaredLength(x, y), units], along: 0n, length };
  if (along >= length)
    return {
      square: [squaredLength(x - dx, y - dy), units],
      along: length,
      length,
    };
  return { square: [(x * dy - y * dx) ** 2n, length * units], along, length };
}

function minimum<R extends symbol>(
  region: Region<R>,
  point: Point<R>,
  take?: (edge: Segment<R>, hit: Projection, nearer: boolean) => void,
): Square {
  const p = coordinates(point);
  let best: Square | undefined;
  for (const edge of rimEdges(region)) {
    const [a, b] = edge;
    const hit = projected(p, coordinates(a), coordinates(b));
    const [n, d] = hit.square;
    const change = best ? n * best[1] - best[0] * d : -1n;
    if (change > 0n) continue;
    best = hit.square;
    take?.(edge, hit, change < 0n);
  }
  return best!;
}

function signedLength(inside: boolean, square: Square) {
  if (!square[0]) return 0;
  const distance = rootRatio(...square);
  if (!(distance > 0) || !Number.isFinite(distance))
    throw new RangeError("unrepresentable rim distance");
  return inside ? -distance : distance;
}

/** Signed length in the region's frame units. */
export function signedDistance<R extends symbol>(
  region: Region<R>,
  at: Point<NoInfer<R>>,
): number {
  const point = capturePoint(region.representation, at);
  const where = locate(region, point);
  return where === "boundary"
    ? 0
    : signedLength(where === "material", minimum(region, point));
}

export interface RimEdge<R extends symbol> {
  readonly start: Point<R>;
  readonly end: Point<R>;
}

export interface RimPoint<R extends symbol> extends Point<R> {
  readonly edges: readonly [RimEdge<R>, ...RimEdge<R>[]];
}

export interface Nearest<R extends symbol> {
  readonly signed: number;
  readonly points: readonly [RimPoint<R>, ...RimPoint<R>[]];
}

/** Every minimizing position and actual rim span that witnesses it. */
export function nearest<R extends symbol>(
  region: Region<R>,
  at: Point<NoInfer<R>>,
): Nearest<R> {
  const frame = region.representation;
  const point = capturePoint(frame, at);
  const hits: Array<{ edge: Segment<R>; hit: Projection }> = [];
  const squared = minimum(region, point, (edge, hit, nearer) => {
    if (nearer) hits.length = 0;
    hits.push({ edge, hit });
  });
  const signed = signedLength(locate(region, point) === "material", squared);
  const located = hits
    .map(({ edge: [start, end], hit: { along, length } }) => {
      const at =
        along === 0n
          ? start
          : along === length
            ? end
            : linearCombination(frame, start, [length - along, length], end, [
                along,
                length,
              ]);
      return { at, edge: Object.freeze({ start, end }) };
    })
    .sort((a, b) => compare(a.at, b.at));

  type Group = { at: Point<R>; edges: [RimEdge<R>, ...RimEdge<R>[]] };
  const first = located[0]!;
  const groups: [Group, ...Group[]] = [{ at: first.at, edges: [first.edge] }];
  for (const { at, edge } of located.slice(1)) {
    const previous = groups.at(-1)!;
    if (compare(previous.at, at) === 0) previous.edges.push(edge);
    else groups.push({ at, edges: [edge] });
  }
  const view = ({ at, edges }: Group) =>
    Object.freeze({ ...at, edges: Object.freeze(edges) });
  const [head, ...rest] = groups;
  const points: [RimPoint<R>, ...RimPoint<R>[]] = [
    view(head),
    ...rest.map(view),
  ];
  return Object.freeze({ signed, points: Object.freeze(points) });
}
