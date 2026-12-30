import { common } from "./binary.js";
import { arrangeRims, fragments, readSides, type Span } from "./arrangement.js";
import { coordinates } from "./planar.js";
import { measuredArea, type Region, type RimEdge } from "./region.js";

export interface Obstacle<R extends symbol, Id extends symbol = symbol> {
  readonly id: Id;
  readonly region: Region<R>;
}

export interface FootprintCoverage<Id extends symbol> {
  readonly overlapping: readonly Id[];
  readonly touching: readonly Id[];
  readonly blockedArea: () => number;
}

const clear: FootprintCoverage<never> = Object.freeze({
  overlapping: Object.freeze([]),
  touching: Object.freeze([]),
  blockedArea: () => 0,
});

function placedFrame<R extends symbol>(
  region: Region<R>,
  expected?: NoInfer<R>,
): R {
  const frame = region?.representation;
  if (region?.domain !== "shape" || typeof frame !== "symbol")
    throw new RangeError("expected a placed region");
  if (expected !== undefined && frame !== expected)
    throw new RangeError("obstacle belongs to another representation");
  const contours = region.contours;
  if (!Array.isArray(contours) || (contours[0]?.length ?? 0) < 3)
    throw new RangeError("expected a placed region");
  return frame;
}

interface Bounds {
  readonly left: number;
  readonly bottom: number;
  readonly right: number;
  readonly top: number;
}

function bounds(region: Region<symbol>): Bounds {
  let left = Infinity,
    bottom = Infinity,
    right = -Infinity,
    top = -Infinity;
  for (const contour of region.contours)
    for (const { x, y } of contour) {
      left = Math.min(left, x);
      bottom = Math.min(bottom, y);
      right = Math.max(right, x);
      top = Math.max(top, y);
    }
  return { left, bottom, right, top };
}

function apart(a: Bounds, b: Bounds) {
  return (
    a.right < b.left || b.right < a.left || a.top < b.bottom || b.top < a.bottom
  );
}

interface CoveredSpan<R extends symbol> extends Span<R> {
  readonly sources: Map<symbol, boolean>;
}

// The sum uses the actual directed boundary. A pinch can share a vertex
// across loops without changing this integral or joining their material.
function maskArea(rim: ReadonlyArray<RimEdge<symbol>>) {
  if (!rim.length) return 0;
  let twice = 0n;
  let squareScale = 1n;
  for (const { start, end } of rim) {
    const [x, y, z] = coordinates(start);
    const [u, v, w] = coordinates(end);
    const units = z * w;
    const next = common(squareScale, units);
    twice = twice * (next / squareScale) + (x * v - y * u) * (next / units);
    squareScale = next;
  }
  return measuredArea(twice, squareScale);
}

// [LAW:locality-or-seam] The author supplies the placed region and relevant
// named obstacles. Contact policy and physical movement belong to the caller.
export function footprintCoverage<R extends symbol, Id extends symbol>(
  footprint: Region<R>,
  obstacles: Iterable<Obstacle<NoInfer<R>, Id>>,
): FootprintCoverage<Id> {
  const frame = placedFrame(footprint);
  const selected: Array<Obstacle<R, Id>> = [];
  const keys = new Set<Id>();
  for (const entry of obstacles) {
    const id = entry.id;
    if (typeof id !== "symbol" || keys.has(id))
      throw new RangeError("expected distinct obstacle identities");
    keys.add(id);
    const region = entry.region;
    placedFrame(region, frame);
    selected.push({ id, region });
  }

  if (!selected.length) return clear;
  const footprintBounds = bounds(footprint);
  const candidates = selected.flatMap(({ id, region }) => {
    const limits = bounds(region);
    return apart(footprintBounds, limits) ? [] : [{ id, region, limits }];
  });
  if (!candidates.length) return clear;

  const work = arrangeRims<R>();
  const stock = Symbol("footprint");
  const wall = work.capture<symbol>(footprint, () => stock);
  const nearby = candidates.map((entry) => ({
    ...entry,
    walls: work.capture<symbol>(entry.region, () => entry.id),
  }));

  const contact = new Set<Id>();
  for (const [index, object] of nearby.entries()) {
    for (const edge of object.walls)
      for (const own of wall) if (work.join(own, edge)) contact.add(object.id);
    for (let i = 0; i < index; i++) {
      const other = nearby[i]!;
      if (apart(object.limits, other.limits)) continue;
      for (const edge of object.walls)
        for (const peer of other.walls) work.join(peer, edge);
    }
  }

  const runs = new Map<string, CoveredSpan<R>>();
  for (const { key, start, end, source } of fragments(
    wall.concat(...nearby.map((object) => object.walls)),
  )) {
    let run = runs.get(key);
    if (!run) {
      run = { start, end, sources: new Map() };
      runs.set(key, run);
    }
    run.sources.set(source.origin, source.forward);
  }

  const overlaps = new Set<Id>();
  const rim: Array<RimEdge<R>> = [];
  for (const run of runs.values()) {
    const sides = readSides(run);
    const [left, right] = sides(footprint, run.sources.get(stock));
    if (!left && !right) continue;
    const {
      start: { point: a },
      end: { point: b },
    } = run;
    const span = {
      left: Math.min(a.x, b.x),
      bottom: Math.min(a.y, b.y),
      right: Math.max(a.x, b.x),
      top: Math.max(a.y, b.y),
    };
    let coveredLeft = false,
      coveredRight = false;
    for (const { id, region, limits } of nearby) {
      if (apart(span, limits)) continue;
      const [a, b] = sides(region, run.sources.get(id));
      if ((left && a) || (right && b)) overlaps.add(id);
      coveredLeft ||= left && a;
      coveredRight ||= right && b;
    }
    if (coveredLeft !== coveredRight) {
      rim.push({
        start: coveredLeft ? run.start.point : run.end.point,
        end: coveredLeft ? run.end.point : run.start.point,
      });
    }
  }

  return Object.freeze({
    overlapping: Object.freeze(
      selected.filter(({ id }) => overlaps.has(id)).map(({ id }) => id),
    ),
    touching: Object.freeze(
      selected
        .filter(({ id }) => contact.has(id) && !overlaps.has(id))
        .map(({ id }) => id),
    ),
    blockedArea: () => maskArea(rim),
  });
}
