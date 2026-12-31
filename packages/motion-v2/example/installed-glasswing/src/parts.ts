import {
  Region,
  bearingCosine,
  cut,
  firstExit,
  footprintCoverage,
  locate,
  mapCut,
  mountedSource,
  nearest,
  plateFrame,
  reflectAt,
  subtractRegions,
  transmit,
  uniteRegions,
  worldPoint,
  type Face,
  type Point,
} from "@promptctl/candymotion";

export type Glazing = "iris" | "joined";
interface XY {
  readonly x: number;
  readonly y: number;
}
interface Placement extends XY {
  readonly id: symbol;
  readonly angle: number;
}

const xy = ({ x, y }: XY) => Object.freeze({ x, y });
const metresPerUnit = 0.01 / 0.75;

export function signParts(layout: "record" | "packed") {
  const sheet = Symbol("glazier's drawing");
  const sign = Symbol("aperture in metres");
  const at = (x: number, y: number): Point<typeof sheet> => ({
    frame: sheet,
    x,
    y,
  });
  let rows = 0;
  let moved = 0;
  let geometry = 0;

  function query<T>(read: () => T) {
    geometry++;
    return read();
  }

  // The packed glazier relocates every corner, reverses winding and loans a
  // single cursor. Neither the retained outline nor its marks own that row.
  function* corners<F extends symbol>(frame: F, points: readonly XY[]) {
    if (layout === "record") {
      for (const point of points) {
        rows++;
        yield { frame, ...point };
      }
      return;
    }
    const input = Float64Array.from(points.flatMap(({ x, y }) => [x, y]));
    const packed = new Float64Array(input.length);
    for (let i = 0; i < input.length; i += 2) {
      packed.set(input.subarray(i, i + 2), input.length - 2 - i);
      moved++;
    }
    const row = { frame, x: 0, y: 0 };
    for (let i = 0; i < packed.length; i += 2) {
      row.x = packed[i]!;
      row.y = packed[i + 1]!;
      rows++;
      yield row;
    }
    row.x = row.y = NaN;
  }

  function rectangle<F extends symbol>(
    frame: F,
    left: number,
    bottom: number,
    right: number,
    top: number,
  ) {
    return new Region(frame, [
      corners(frame, [
        { x: left, y: bottom },
        { x: right, y: bottom },
        { x: right, y: top },
        { x: left, y: top },
      ]),
    ]);
  }

  const blank = rectangle(sheet, 0, 0, 4, 4);
  const artwork: Face<typeof sheet> = {
    representation: sheet,
    domain: "face",
    id: Symbol("varnish"),
  };
  function pane(left: number, right: number) {
    const cutter = rectangle(sheet, left, 1, right, 3);
    const cutout = query(() => subtractRegions(blank, cutter));
    if (!cutout) throw Error("empty iris plate");
    return cutout.region;
  }

  const paneA = pane(1, 3);
  function glazing(kind: Glazing) {
    const paneB = pane(kind === "iris" ? 1 : 2, 3.5);
    const joined = query(() => uniteRegions(paneA, paneB));
    const rim = query(() => joined.originsAt(at(2.5, 1)));
    const origins = rim.map(({ region, at, edge }) => {
      const pane = region === paneA ? "A" : "B";
      // Both edges are horizontal here. The same point has a different
      // coordinate along each original edge.
      const parameter = (at.x - edge.start.x) / (edge.end.x - edge.start.x);
      return Object.freeze({ pane, at: xy(at), parameter } as const);
    });
    const { region } = joined;
    const probe = at(kind === "iris" ? 2 : 2.5, 2);
    const ties = query(() => nearest(region, probe)).points.map(xy);
    // The printer picks the lowest mark, breaking horizontal ties to the left.
    const mark = ties.reduce((a, b) =>
      b.y < a.y || (b.y === a.y && b.x < a.x) ? b : a,
    );
    const start = at(0.25, 2);
    const ray = query(() => firstExit(region, start, [1, 0], 4));
    if (!ray) throw Error("side lamp missed the opening");
    const metres = ray.distance * metresPerUnit;
    const band = transmit(
      { unit: "W/m²", value: 8 },
      { unit: "m", value: metres },
      { unit: "1/m", value: Math.LN2 / 0.01 },
    );
    const glass = Object.freeze({
      kind,
      contours: Object.freeze(
        region.contours.map((loop) => Object.freeze(loop.map(xy))),
      ),
      ties: Object.freeze(ties),
      mark,
      origins: Object.freeze(origins),
      start: xy(start),
      exit: xy(ray.point),
      distance: ray.distance,
      metres,
      transmitted: band.value,
    });

    // The print follows the actual piece that inherited the spot. Its
    // centre of mass changes when the glazier moves the opening.
    const pieces = query(() => cut(region, at(1.5, 0), at(1.5, 4)));
    const faces = mapCut(artwork, Symbol("carried print"), pieces);
    const spot = query(() =>
      faces.survivors({ face: artwork, local: at(3.5, 2) }),
    );
    if (spot.kind !== "unique") throw Error("ambiguous print");
    const piece = faces.pieceFor(spot.value.face);
    const source = query(() => faces.sourceAt(spot.value));
    if (!piece || !source || source === "new surface")
      throw Error("missing varnish");
    const frame = query(() => plateFrame(piece.region, metresPerUnit));
    const inherited = source.local;
    const original = xy(inherited);
    function print(pose: Placement) {
      const normal = mountedSource(pose, {
        at: frame.on(pose.id, inherited),
        forward: [1, 0],
      });
      const face = reflectAt(
        { unit: "W/m²", value: 8 },
        bearingCosine(normal.forward, [1, 0]),
        1.5,
      );
      return Object.freeze({
        original,
        at: xy(normal.at),
        incident: face.incident.value,
        reflectance: face.reflectance,
        reflected: face.reflected.value,
      });
    }
    return { glass, print };
  }

  const panes = { iris: glazing("iris"), joined: glazing("joined") };
  const opening = rectangle(sign, -3, 0, 3, 1);
  const left = {
    id: Symbol("left"),
    region: rectangle(sign, -3.5, 0, -2.5, 1),
  };
  const right = {
    id: Symbol("right"),
    region: rectangle(sign, 2.5, 0, 3.5, 1),
  };

  function aperture(leftOpen: boolean, rightOpen: boolean) {
    const shutters: Array<typeof left | typeof right> = [];
    if (!leftOpen) shutters.push(left);
    if (!rightOpen) shutters.push(right);
    const coverage = query(() => footprintCoverage(opening, shutters));
    const responsible = coverage.overlapping.map((id) =>
      id === left.id ? "left" : "right",
    );
    return Object.freeze({
      clear: !responsible.length,
      area: coverage.blockedArea(),
      responsible: Object.freeze(responsible),
    });
  }

  function contains(pose: Placement, halfWidth: number, halfHeight: number) {
    // The target is convex, so containment of the four placed corners
    // proves containment of the whole tile, including its edges.
    for (const x of [-halfWidth, halfWidth]) {
      for (const y of [-halfHeight, halfHeight]) {
        const corner = worldPoint(pose, { frame: { local: pose.id }, x, y });
        const where = query(() =>
          locate(opening, { frame: sign, x: corner.x, y: corner.y }),
        );
        if (where !== "material" && where !== "boundary") return false;
      }
    }
    return true;
  }

  return {
    glass: (kind: Glazing) => panes[kind].glass,
    print: (pose: Placement, kind: Glazing = "iris") => panes[kind].print(pose),
    aperture,
    contains,
    counts: () => ({ rows, moved, geometry }),
  };
}
