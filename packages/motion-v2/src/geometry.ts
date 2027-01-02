import { capture, compare, translate } from "./planar.js";
import type { Bind, Operation, Point } from "./description.js";
import { observeRejectedPromise } from "./operation.js";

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

/** Transfer a point sample to the surviving faces of a partition.
 * An uncovered point has no sample. A newly exposed wall has its own finish. */
// [LAW:one-way-deps] Only the author selects the value on a new surface.
export function inheritSurface<S extends symbol, R extends symbol, Value>(
  mapping: Pick<Partition<S, R>, "sourceAt">,
  sample: Operation<SurfacePoint<S>, Value>,
  edge: Value,
): Operation<SurfacePoint<R>, Value | undefined> {
  return (point) => {
    const source = mapping.sourceAt(point);
    if (source === undefined) return undefined;
    return source === "new surface"
      ? edge
      : sample(captureSurfacePoint<S>(source));
  };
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
export function capturePoint<R extends symbol | "world">(
  frame: R,
  source: Point<NoInfer<R>>,
): Point<R> {
  if (source.frame !== frame)
    throw new RangeError("point belongs to another representation");
  return capture(frame, source);
}

// [LAW:parse-dont-validate] A dynamically chosen representation can be typed
// as symbol. Even a repeated face key must address the selected geometry.
export function captureFace<R extends symbol>(
  face: Face<R>,
  expected?: NoInfer<R>,
): Face<R> {
  if (!face || typeof face !== "object")
    throw new RangeError("expected an identified face");
  const { representation, domain, id } = face;
  if (
    domain !== "face" ||
    typeof id !== "symbol" ||
    typeof representation !== "symbol"
  )
    throw new RangeError("expected an identified face");
  if (expected !== undefined && representation !== expected)
    throw new RangeError("face belongs to another representation");
  return Object.freeze({ representation, domain, id });
}

export function captureSurfacePoint<R extends symbol>(
  at: SurfacePoint<R>,
  expected?: NoInfer<R>,
): SurfacePoint<R> {
  if (!at || typeof at !== "object")
    throw new RangeError("expected a surface point");
  // A packed cursor can move to another row on the very next lookup.
  const source = at.face;
  if (source === undefined) observeRejectedPromise(at);
  const face = captureFace<R>(source, expected);
  return Object.freeze({
    face,
    local: capturePoint(face.representation, at.local),
  });
}

// [LAW:one-source-of-truth] Exact coordinates can differ even when their
// displayed numbers coincide. The two sides of a seam can also carry
// distinct faces at exactly the same position.
export function sameSurfacePoint<A extends symbol, B extends symbol>(
  a: SurfacePoint<A>,
  b: SurfacePoint<B>,
): boolean {
  const left = captureSurfacePoint(a);
  const right = captureSurfacePoint(b);
  return (
    Object.is(left.face.representation, right.face.representation) &&
    left.face.id === right.face.id &&
    compare(left.local, right.local) === 0
  );
}

// [LAW:single-enforcer] Capture each borrowed candidate once so correspondence
// resolution never depends on list order or re-reading mutable getters.
export function selectSurfacePoint<R extends symbol>(
  matches: Matches<SurfacePoint<R>>,
  choice?: symbol | Face<NoInfer<R>>,
): SurfacePoint<R> | undefined {
  const picked =
    choice === undefined || typeof choice === "symbol"
      ? choice
      : captureFace<R>(choice);
  if (!matches || typeof matches !== "object")
    throw RangeError("invalid correspondence match");
  const kind = matches.kind;
  if (kind === "missing") return undefined;
  if (kind === "unique") return captureSurfacePoint<R>(matches.value);
  if (kind !== "shared") {
    if (observeRejectedPromise(matches))
      throw TypeError("expected a synchronous correspondence match");
    throw RangeError("invalid correspondence match");
  }
  if (picked === undefined) return undefined;
  const targetId = typeof picked === "symbol" ? picked : picked.id;
  const targetRep =
    typeof picked === "symbol" ? undefined : picked.representation;
  let selected: SurfacePoint<R> | undefined;
  for (const entry of matches.choices) {
    const face = captureFace<R>(entry.face);
    if (
      face.id !== targetId ||
      (targetRep !== undefined && face.representation !== targetRep)
    )
      continue;
    const candidate = Object.freeze({
      face,
      local: capturePoint(face.representation, entry.local),
    });
    if (!selected) selected = candidate;
    else if (!sameSurfacePoint(selected, candidate)) return undefined;
  }
  return selected;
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
        local: translate(source, local, from.local, 1),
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
        const point = translate(result, local, from.local, -1);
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
