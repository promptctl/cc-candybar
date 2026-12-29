import type { Bind, Operation, Point } from "./description.js";

// [LAW:types-are-the-program] The same position can occur on both sides of a
// seam. The selection states what its elements mean, independent of storage.
export type ElementDomain =
  | "shape"
  | "piece"
  | "point"
  | "face"
  | "corner"
  | "instance";

// [LAW:locality-or-seam] Name a domain independently of the provider's
// storage. A reader can require just the extra fields it actually uses.
export interface Selection<
  R extends symbol = symbol,
  D extends ElementDomain = ElementDomain,
> {
  readonly representation: R;
  readonly domain: D;
}

type Reading<S extends Selection, Value> =
  S extends Selection<infer R, infer D>
    ? symbol extends R
      ? never
      : Selection<R, D> & { readonly read: Operation<S, Value> }
    : never;

export type Attribute<S extends Selection, Value> = Reading<
  Bind<Bind<S, "representation">, "domain">,
  Value
>;

// [LAW:types-are-the-program] Coordinates alone cannot select a side of a cut.
export type Face<R extends symbol> = Selection<R, "face"> & {
  readonly id: symbol;
};

export type SurfacePoint<R extends symbol> = {
  [K in R]: { readonly face: Face<K>; readonly local: Point<K> };
}[R];

export type Matches<T> =
  | { readonly kind: "missing" }
  | { readonly kind: "unique"; readonly value: T }
  | { readonly kind: "shared"; readonly choices: readonly [T, T, ...T[]] };

export interface Partition<S extends symbol, R extends symbol> {
  readonly sourceAt: Operation<
    SurfacePoint<R>,
    SurfacePoint<S> | "new surface" | undefined
  >;
  readonly survivors: Operation<SurfacePoint<S>, Matches<SurfacePoint<R>>>;
}

export interface FacePatch<S extends symbol, R extends symbol> {
  readonly covers: Operation<Point<R>, boolean>;
  /** Location of the result face's local origin on its source. */
  readonly origin: SurfacePoint<S> | "new surface";
}

interface Patches<T> extends Iterable<readonly [symbol, T]> {
  get(face: symbol): T | undefined;
}

// Check the selected frame before consulting possibly unrelated storage.
// Keep exactly one reading of each coordinate when the provider reuses a row.
export function capturePoint<R extends symbol>(
  frame: R,
  source: Point<NoInfer<R>>,
): Point<R> {
  if (source.frame !== frame)
    throw new RangeError("point belongs to another representation");
  const { x, y } = source;
  if (!Number.isFinite(x) || !Number.isFinite(y))
    throw new RangeError("non-finite coordinate");
  return { frame, x, y };
}

// [LAW:parse-dont-validate] A dynamically chosen representation can be typed
// as symbol. Even a repeated face key must address the selected geometry.
export function captureSurfacePoint<R extends symbol>(
  at: SurfacePoint<R>,
  expected?: NoInfer<R>,
): SurfacePoint<R> {
  const { face } = at;
  const frame = face.representation;
  if (expected !== undefined && frame !== expected)
    throw new RangeError("surface point belongs to another representation");
  // A packed cursor can move to another row on the very next lookup.
  return {
    face: { representation: frame, domain: "face" as const, id: face.id },
    local: capturePoint(frame, at.local),
  };
}

// [LAW:one-source-of-truth] Both queries use the same face coverage and translation.
// A face's key survives changes in the provider's packed layout.
export function translatedPartition<S extends symbol, R extends symbol>(
  source: S,
  result: R,
  patches: Patches<FacePatch<NoInfer<S>, NoInfer<R>>>,
): Partition<S, R> {
  return {
    sourceAt(at) {
      const { face, local } = captureSurfacePoint(at, result);
      const patch = patches.get(face.id);
      if (!patch?.covers(local)) return undefined;
      const { origin } = patch;
      if (origin === "new surface") return origin;
      const from = captureSurfacePoint(origin, source);
      return {
        face: from.face,
        local: {
          frame: source,
          x: local.x + from.local.x,
          y: local.y + from.local.y,
        },
      };
    },
    survivors(at) {
      const { face, local } = captureSurfacePoint(at, source);
      let first: SurfacePoint<R> | undefined;
      let shared:
        | [SurfacePoint<R>, SurfacePoint<R>, ...Array<SurfacePoint<R>>]
        | undefined;
      for (const [id, patch] of patches) {
        const { origin } = patch;
        if (origin === "new surface") continue;
        const from = captureSurfacePoint(origin, source);
        if (from.face.id !== face.id) continue;
        const point = {
          frame: result,
          x: local.x - from.local.x,
          y: local.y - from.local.y,
        };
        if (!patch.covers(point)) continue;
        const match: SurfacePoint<R> = {
          face: { representation: result, domain: "face", id },
          local: point,
        };
        if (shared) shared.push(match);
        else if (first) shared = [first, match];
        else first = match;
      }
      if (shared) return { kind: "shared", choices: shared };
      return first ? { kind: "unique", value: first } : { kind: "missing" };
    },
  };
}
