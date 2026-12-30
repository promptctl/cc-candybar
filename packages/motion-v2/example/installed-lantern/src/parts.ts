import {
  PackedGrains,
  Region,
  centroid,
  closedPolyline,
  connectedRoute,
  dividePlate,
  mapCut,
  pitchSites,
  plateFrame,
  plateMass,
  regionId,
  type FlightLaw,
  type GrainRows,
  type Outcome,
  type Point,
  type Quantity,
  type VisitRow,
} from "@promptctl/candymotion";
import type { BodyId, Pose, loadRapier } from "@promptctl/candymotion/rapier";

export type Fork = Awaited<ReturnType<typeof loadRapier>>;
export type StockKind = "original" | "offset";
export const q = <U extends string>(unit: U, value: number): Quantity<U> => ({
  unit,
  value,
});
export const tick = (value: number) => q("simulation tick", value);
export const elapsed = (value: number) => q("host ms", value);
export const grid = q("simulation ms", 10);
export const frontTime = (n: number) => ({
  kind: "tick" as const,
  tick: tick(n),
  step: grid,
});
export const worldAt = (x: number, y: number): Point<"world"> => ({
  frame: "world",
  x,
  y,
});
export const localAt = <I extends symbol>(id: I, x = 0, y = 0) => ({
  frame: { local: id },
  x,
  y,
});
export function failure(result: { cause: string }) {
  return "error" in result
    ? `${result.cause}: ${String(result.error)}`
    : result.cause;
}
export function take<T>(result: Outcome<T>): T {
  if (!result.accepted) throw Error(failure(result));
  return result.result;
}
export function present<T>(value: T | undefined, cause: string): T {
  if (value === undefined) throw Error(cause);
  return value;
}
export function load<U extends "N" | "N s">(
  id: BodyId,
  unit: U,
  x: number,
  y: number,
  at: Point<"world" | { local: BodyId }>,
) {
  return { target: { id, accepts: unit }, at, x: q(unit, x), y: q(unit, y) };
}
export function velocity(pose: Pose) {
  return { frame: "world" as const, xPerSecond: pose.vx, yPerSecond: pose.vy };
}

export interface XY {
  readonly x: number;
  readonly y: number;
}
export const rectangle = (
  x: number,
  y: number,
  width: number,
  height: number,
): readonly XY[] => [
  { x, y },
  { x: x + width, y },
  { x: x + width, y: y + height },
  { x, y: y + height },
];
export function pressRoute() {
  const routeMm = [
    { x: 0, y: 0 },
    { x: 4, y: 0 },
    { x: 4, y: 3 },
    { x: 7, y: 3 },
  ];
  const locations = routeMm.map(() => regionId());
  const bridges = routeMm.slice(1).map((end, i) => ({
    a: locations[i]!,
    b: locations[i + 1]!,
    length: q("mm", Math.hypot(end.x - routeMm[i]!.x, end.y - routeMm[i]!.y)),
  }));
  const route = connectedRoute(locations[0]!, locations.at(-1)!, bridges);
  const rail = closedPolyline(
    "world",
    rectangle(-0.73, 0.88, 0.5, 0.125).map(({ x, y }) => ({
      id: Symbol("rail registration"),
      at: worldAt(x, y),
    })),
  );
  const stations = [
    ...pitchSites(rail, {
      origin: q("m", 0),
      pitch: q("m", 0.125),
      end: "exclude",
    }),
  ];
  const railMarks = stations.map(({ sample: { at, left, span } }, i) => ({
    name: `Registration ${i + 1} ${span.from.description}`,
    x: at.x + left[0] * 0.0125,
    y: at.y + left[1] * 0.0125,
  }));
  return { routeMm, route, railMarks };
}

export function stock(kind: StockKind) {
  const frame: symbol = Symbol("stencil stock");
  const at = ({ x, y }: XY): Point<symbol> => ({ frame, x, y });
  const width = kind === "original" ? 8 : 6;
  const centre = width / 2;
  const outer = rectangle(0, 0, width, 4).map(at);
  const opening = rectangle(centre - 1, 1, 2, kind === "original" ? 2 : 1).map(
    at,
  );
  const region = new Region(frame, [outer, opening]);
  const cut = dividePlate(
    region,
    at({ x: centre, y: 0 }),
    at({ x: centre, y: 4 }),
  );
  const [left, right] = cut.parts
    .slice()
    .sort((a, b) => centroid(a.region).x - centroid(b.region).x);
  if (!left || !right) throw Error("the stock requires two sides");
  const metresPerUnit = 1 / 16;
  const density =
    1 /
    plateMass(right.region, { metresPerUnit, kilogramsPerSquareMetre: 1 }).mass;
  const outlines = (part: Region<symbol>) => {
    const local = plateFrame(part, metresPerUnit);
    return part.contours.map((contour) =>
      contour.map((point) => {
        const { x, y } = local.metres(point);
        return { x, y };
      }),
    );
  };
  const face = {
    representation: frame,
    id: Symbol("original ink"),
    domain: "face" as const,
  };
  const trimmed: symbol = Symbol("split ink");
  const maps = mapCut(face, trimmed, cut.parts);
  const mark = at({ x: 0, y: 2 });
  const retained = maps.survivors({ face, local: mark });
  if (
    retained.kind !== "unique" ||
    maps.pieceFor(retained.value.face)?.region !== left.region
  )
    throw Error("rim registration lost its surviving side");
  const lower = maps.pieces.map((part) =>
    present(
      part.walls.find((edge) => Math.min(edge.start.y, edge.end.y) === 0),
      "missing cut wall",
    ),
  );
  const exposed = lower.map((edge) =>
    maps.sourceAt({
      face: edge.face,
      local: {
        frame: trimmed,
        x: (edge.start.x + edge.end.x) / 2,
        y: (edge.start.y + edge.end.y) / 2,
      },
    }),
  );
  if (
    lower.length !== 2 ||
    lower[0]!.face.id === lower[1]!.face.id ||
    exposed.some((surface) => surface !== "new surface")
  )
    throw Error("the cut requires two distinct exposed walls");
  return {
    region,
    cut,
    left,
    right,
    metresPerUnit,
    density,
    mark,
    outlines,
    exposedWalls: lower.length,
  };
}

export function measuredFork(fork: Fork) {
  const work = {
    steps: 0,
    restores: 0,
    captures: 0,
    snapshotBytes: 0,
    frees: 0,
  };
  class World extends fork.World {
    override step(...args: Parameters<typeof fork.World.prototype.step>) {
      work.steps++;
      return super.step(...args);
    }
    override takeSnapshot() {
      work.captures++;
      const bytes = super.takeSnapshot();
      work.snapshotBytes += bytes.byteLength;
      return bytes;
    }
    override free() {
      work.frees++;
      return super.free();
    }
    static override restoreSnapshot(bytes: Uint8Array): World {
      work.restores++;
      const restored = fork.World.restoreSnapshot(bytes);
      Object.setPrototypeOf(restored, World.prototype);
      return restored;
    }
  }
  return { fork: { ...fork, World }, work };
}

class ReversedRows implements GrainRows {
  constructor(private readonly rows = new Map<number, XY>()) {}
  get size() {
    return this.rows.size;
  }
  get(name: number) {
    return this.rows.get(name);
  }
  put(name: number, x: number, y: number) {
    this.rows.set(name, { x, y });
  }
  remove(name: number) {
    this.rows.delete(name);
  }
  visit(take: VisitRow) {
    for (const [name, { x, y }] of Array.from(this.rows).reverse())
      take(name, x, y);
  }
  copy() {
    return new ReversedRows(new Map(this.rows));
  }
}
export function monitoredRows(kind: StockKind) {
  const work = { copies: 0, reads: 0, writes: 0, visits: 0, removed: 0 };
  class Rows implements GrainRows {
    constructor(private readonly rows: GrainRows) {}
    get(name: number, into?: { x: number; y: number }) {
      work.reads++;
      return this.rows.get(name, into);
    }
    put(name: number, x: number, y: number) {
      work.writes++;
      return this.rows.put(name, x, y);
    }
    remove(name: number) {
      work.removed++;
      return this.rows.remove(name);
    }
    visit(take: VisitRow) {
      return this.rows.visit((name, x, y) => {
        work.visits++;
        take(name, x, y);
      });
    }
    copy() {
      work.copies++;
      return new Rows(this.rows.copy());
    }
  }
  return {
    rows: new Rows(
      kind === "original" ? new PackedGrains() : new ReversedRows(),
    ),
    work,
  };
}

export const sliding: FlightLaw = {
  accelerates: false,
  sample(seconds, x, y, vx, vy) {
    const speed = Math.hypot(vx, vy);
    if (!speed) return { x, y, vx, vy };
    const time = Math.min(seconds, speed);
    const along = time * (1 - time / (2 * speed));
    const remaining = (speed - time) / speed;
    return {
      x: x + vx * along,
      y: y + vy * along,
      vx: vx * remaining,
      vy: vy * remaining,
    };
  },
};
