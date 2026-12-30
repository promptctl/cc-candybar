import type { Point } from "./description.js";
import type { CutPart } from "./cut.js";
import {
  type Face,
  type FacePatch,
  capturePoint,
  captureFace,
  translatedPartition,
} from "./geometry.js";
import { onWall, translate } from "./planar.js";
import { type Region, locate } from "./region.js";

// [LAW:one-way-deps] A front inherits its material coordinates. A new wall
// has a face of its own, even at a point shared by the fronts.
export function mapCut<S extends symbol, R extends symbol>(
  source: Face<S>,
  result: R,
  parts: Iterable<CutPart<NoInfer<S>>>,
  place?: (region: Region<S>) => Point<NoInfer<R>>,
) {
  const { representation: frame, id } = captureFace(source);
  const origin = { frame, x: 0, y: 0 };
  const patches = new Map<symbol, FacePatch<S, R> & { piece: number }>();
  function face(piece: number, patch: FacePatch<S, R>): Face<R> {
    const id = Symbol();
    patches.set(id, { ...patch, piece });
    return Object.freeze({
      id,
      representation: result,
      domain: "face" as const,
    });
  }
  const pieces = Array.from(parts, (part, index) => {
    const { region, newEdges } = part;
    if (region.representation !== frame) throw RangeError("foreign cut");
    const edges = Array.from(newEdges, (edge) => ({
      start: capturePoint(frame, edge.start),
      end: capturePoint(frame, edge.end),
    }));
    const delta = place
      ? capturePoint(result, place(region))
      : { frame: result, x: 0, y: 0 };
    const offset = translate(frame, origin, delta, -1);

    const front = face(index, {
      origin: {
        face: { id, representation: frame, domain: "face" },
        local: offset,
      },
      covers(at) {
        const where = locate(region, translate(frame, at, offset, 1));
        return where === "material" || where === "boundary";
      },
    });
    const walls = edges.map((edge) => {
      const start = Object.freeze(translate(result, edge.start, delta, 1));
      const end = Object.freeze(translate(result, edge.end, delta, 1));
      const wall = face(index, {
        origin: "new surface",
        covers: (at) => onWall(start, end, at),
      });
      return Object.freeze({ start, end, face: wall });
    });
    return Object.freeze({ region, front, walls: Object.freeze(walls) });
  });
  return {
    ...translatedPartition(frame, result, patches),
    pieces: Object.freeze(pieces),
    // A wall belongs to the solid even when it has no source artwork.
    pieceFor(face: Face<R>) {
      const patch = patches.get(captureFace(face, result).id);
      return patch && pieces[patch.piece];
    },
  };
}
