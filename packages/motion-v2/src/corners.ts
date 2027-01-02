import type { Point } from "./description.js";
import {
  captureFace,
  capturePoint,
  type Attribute,
  type Face,
  type Selection,
} from "./geometry.js";
import type { Triangle } from "./mesh.js";
import { barycentric, clip, leftOf, turn } from "./planar.js";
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
  function vertices(points: Triangle<S>["corners"]) {
    const a = capturePoint(frame, points[0]),
      b = capturePoint(frame, points[1]),
      c = capturePoint(frame, points[2]);
    const winding = turn(a, b, c);
    if (!winding) throw RangeError("expected a triangle of positive area");
    return { a, b, c, winding };
  }
  const { a, b, c, winding } = vertices(corners);
  const sides =
    winding > 0
      ? [leftOf(a, b), leftOf(b, c), leftOf(c, a)]
      : [leftOf(b, a), leftOf(c, b), leftOf(a, c)];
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
    transfer({ corners }: Pick<Triangle<S>, "corners">) {
      const { a, b, c, winding } = vertices(corners);
      let polygon = winding > 0 ? [a, b, c] : [a, c, b];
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
    },
  };
}
