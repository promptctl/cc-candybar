// [LAW:types-are-the-program] Source names can recur. A placement identity
// survives a refit only while that source remains in the accepted fit.
export interface DestinationPoint {
  readonly x: number;
  readonly y: number;
}
export interface FitItem<Ink> {
  readonly source: symbol;
  readonly destination: DestinationPoint;
  readonly ink: Ink;
}
export interface Placement<Ink> extends FitItem<Ink> {
  readonly identity: symbol;
}
export interface Refitted<Ink> {
  readonly request: symbol | undefined;
  readonly placements: ReadonlyArray<Placement<Ink>>;
}
export interface PendingRefit<Ink> extends Refitted<Ink> {
  readonly request: symbol;
}
export type FitResult<Ink> =
  | { readonly kind: "stale" }
  | {
      readonly kind: "fitted";
      readonly fit: Refitted<Ink>;
      readonly departed: ReadonlyArray<Placement<Ink>>;
    };

export function emptyFit<Ink>(): Refitted<Ink> {
  return Object.freeze({ request: undefined, placements: Object.freeze([]) });
}

/** Begin work without replacing the last complete display. */
export function beginRefit<Ink>(prior: Refitted<Ink>): PendingRefit<Ink> {
  return Object.freeze({
    request: Symbol("fit request"),
    placements: prior.placements,
  });
}

/** Calculate a replacement from a fit snapshot. Use liveRefit to publish to a
 * layout that can change during traversal or ink capture. Capture owns the
 * lifetime of each ink value. */
export function finishRefit<Ink>(
  prior: Refitted<Ink>,
  request: symbol,
  items: Iterable<FitItem<Ink>>,
  capture: (ink: Ink) => Ink,
): FitResult<Ink> {
  if (prior.request === undefined || prior.request !== request)
    return { kind: "stale" };
  const survivors = new Map(prior.placements.map((p) => [p.source, p]));
  const seen = new Set<symbol>();
  const placements: Array<Placement<Ink>> = [];
  for (const item of items) {
    const { source, destination, ink } = item;
    const { x, y } = destination;
    if (seen.has(source) || !Number.isFinite(x) || !Number.isFinite(y))
      throw RangeError("invalid fit placement");
    seen.add(source);
    const previous = survivors.get(source);
    placements.push(
      Object.freeze({
        source,
        identity: previous?.identity ?? Symbol("placement"),
        destination: Object.freeze({ x, y }),
        ink: capture(ink),
      }),
    );
  }
  const departed = prior.placements.filter((p) => !seen.has(p.source));
  return Object.freeze({
    kind: "fitted",
    fit: Object.freeze({
      request: undefined,
      placements: Object.freeze(placements),
    }),
    departed: Object.freeze(departed),
  });
}

/** Own the accepted fit and its pending request for a live layout. */
export function liveRefit<Ink>() {
  let current = emptyFit<Ink>();
  return {
    read: () => current,
    begin() {
      const pending = beginRefit(current);
      current = pending;
      return pending.request;
    },
    finish(
      request: symbol,
      items: Iterable<FitItem<Ink>>,
      capture: (ink: Ink) => Ink,
    ): FitResult<Ink> {
      const prior = current;
      const next = finishRefit(prior, request, items, capture);
      if (next.kind === "stale") return next;
      // [LAW:no-ambient-temporal-coupling] Traversal and capture may publish
      // another fit. Only the owner can accept the complete candidate.
      if (current !== prior) return { kind: "stale" };
      current = next.fit;
      return next;
    },
  };
}

/** Resolve a displayed placement only against the current accepted fit. */
export function livePlacement<Ink>(fit: Refitted<Ink>, identity: symbol) {
  return fit.placements.find((p) => p.identity === identity);
}
