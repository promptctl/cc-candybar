import type { Point } from "./description.js";
import {
  captureFace,
  capturePoint,
  type Attribute,
  type Face,
  type Selection,
} from "./geometry.js";
import { tessellate, type Triangle } from "./mesh.js";
import { barycentric, clip, leftOf } from "./planar.js";
import { Region, rimEdges } from "./region.js";
import { interpolateUV, type TextureCoordinate } from "./texture.js";

export interface FaceCorner<S extends symbol> extends Selection<S, "corner"> {
  readonly face: Face<S>;
  readonly index: 0 | 1 | 2;
}

/** Capture one triangular face, including each separate use of a shared point. */
export function cornerPatch<S extends symbol>(
  source: Face<S>,
  corners: Triangle<NoInfer<S>>["corners"],
  texture: Attribute<FaceCorner<NoInfer<S>>, TextureCoordinate>,
) {
  const face = captureFace(source);
  const frame = face.representation;
  if (texture.representation !== frame || texture.domain !== "corner")
    throw RangeError("expected corner coordinates for this representation");
  const a = capturePoint(frame, corners[0]),
    b = capturePoint(frame, corners[1]),
    c = capturePoint(frame, corners[2]);
  const triangle = new Region(frame, [[a, b, c]]);
  const sides = Array.from(rimEdges(triangle), ({ start, end }) =>
    leftOf(start, end),
  );
  function at(index: FaceCorner<S>["index"]) {
    const { u, v } = texture.read({
      representation: frame,
      domain: "corner",
      face,
      index,
    });
    if (!Number.isFinite(u) || !Number.isFinite(v))
      throw RangeError("expected finite texture coordinates");
    return { u, v };
  }
  const uv = [at(0), at(1), at(2)] as const;
  function sample(point: Point<S>) {
    const weights = barycentric(a, b, c, capturePoint(frame, point));
    return weights && interpolateUV(uv, weights);
  }

  return {
    face,
    sample,
    // [LAW:locality-or-seam] Clip each convex piece separately. A valid
    // print can touch itself at the tip of a notch in the material.
    transfer(material: Region<S>, maxEdge?: number) {
      if (material.representation !== frame)
        throw RangeError("foreign material");
      return tessellate(material, maxEdge).flatMap(({ corners }) => {
        let polygon = [...corners];
        for (const side of sides) polygon = clip(polygon, side);
        return polygon.slice(2).map((r, i) => {
          const p = polygon[0]!,
            q = polygon[i + 1]!;
          return {
            face,
            corners: [p, q, r] as const,
            uv: [sample(p)!, sample(q)!, sample(r)!] as const,
          };
        });
      });
    },
  };
}
