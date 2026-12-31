import {
  captureFace,
  capturePoint,
  captureSurfacePoint,
  sameSurfacePoint,
  type Matches,
  type SurfacePoint,
} from "./geometry.js";

export type GestureId = symbol;
export type GestureEndReason =
  | "up"
  | "capture lost"
  | "view removed"
  | "unmapped";

export interface GestureEnd<Grip> {
  readonly id: GestureId;
  readonly reason: GestureEndReason;
  readonly click: boolean;
  readonly grip: Grip | undefined;
}

interface Held<R extends symbol, Grip> {
  readonly view: symbol;
  readonly pointer: number;
  readonly anchor: SurfacePoint<R>;
  readonly grip: Grip | undefined;
  readonly moved: boolean;
}

export interface Gestures<R extends symbol, Grip> {
  begin(
    view: symbol,
    pointer: number,
    at: SurfacePoint<R>,
    grip?: Grip,
  ): GestureId | undefined;
  anchor(id: GestureId): SurfacePoint<R> | undefined;
  moved(id: GestureId): boolean;
  rebind(
    id: GestureId,
    resolve: (at: SurfacePoint<R>) => Matches<SurfacePoint<R>>,
    side?: symbol,
  ): SurfacePoint<R> | GestureEnd<Grip> | undefined;
  end(id: GestureId, reason: GestureEndReason): GestureEnd<Grip> | undefined;
  removeView(view: symbol): ReadonlyArray<GestureEnd<Grip>>;
}

const endReasons: ReadonlySet<GestureEndReason> = new Set([
  "up",
  "capture lost",
  "view removed",
  "unmapped",
]);

function freezeAnchor<R extends symbol>(
  point: SurfacePoint<R>,
): SurfacePoint<R> {
  Object.freeze(point.face);
  Object.freeze(point.local);
  return Object.freeze(point);
}

// [LAW:single-enforcer] Capture each borrowed candidate once so selection
// never re-reads mutable getters or resolves ambiguous local marks by order.
function selectMatch<R extends symbol>(
  matches: Matches<SurfacePoint<R>>,
  side: symbol | undefined,
): SurfacePoint<R> | undefined {
  if (!matches || typeof matches !== "object")
    throw RangeError("invalid correspondence match");
  const kind = matches.kind;
  if (kind === "missing") return undefined;
  if (kind === "unique")
    return freezeAnchor(captureSurfacePoint(matches.value));
  if (kind !== "shared") throw RangeError("invalid correspondence match");
  if (side === undefined) return undefined;
  let selected: SurfacePoint<R> | undefined;
  for (const choice of matches.choices) {
    const face = captureFace<R>(choice.face);
    if (face.id !== side) continue;
    const candidate = freezeAnchor({
      face,
      local: capturePoint(face.representation, choice.local),
    });
    if (!selected) selected = candidate;
    else if (!sameSurfacePoint(selected, candidate)) return undefined;
  }
  return selected;
}

/** Pointer capture and physical connections have independent lifetimes.
 * Ending a gesture returns the connection to be released in a world edit. */
export function gestures<R extends symbol, Grip = never>(): Gestures<R, Grip> {
  const held = new Map<GestureId, Held<R, Grip>>();
  function end(
    id: GestureId,
    reason: GestureEndReason,
  ): GestureEnd<Grip> | undefined {
    if (!endReasons.has(reason)) throw RangeError("invalid gesture end reason");
    const item = held.get(id);
    if (!item) return;
    held.delete(id);
    return Object.freeze({
      id,
      reason,
      click: reason === "up" && !item.moved,
      grip: item.grip,
    });
  }
  return {
    begin(view: symbol, pointer: number, at: SurfacePoint<R>, grip?: Grip) {
      // [LAW:parse-dont-validate] Reject malformed view and pointer IDs before reading or storing capture.
      if (typeof view !== "symbol") throw RangeError("expected a view");
      if (!Number.isSafeInteger(pointer))
        throw RangeError("expected a safe integer pointer id");
      const pointerId = pointer === 0 ? 0 : pointer;
      const anchor = freezeAnchor(captureSurfacePoint(at));
      for (const item of held.values())
        if (item.view === view && item.pointer === pointerId) return undefined;
      const id = Symbol("gesture");
      held.set(id, {
        view,
        pointer: pointerId,
        anchor,
        grip,
        moved: false,
      });
      return id;
    },
    anchor(id: GestureId) {
      return held.get(id)?.anchor;
    },
    moved(id: GestureId) {
      const item = held.get(id);
      if (!item) return false;
      held.set(id, { ...item, moved: true });
      return true;
    },
    rebind(
      id: GestureId,
      resolve: (at: SurfacePoint<R>) => Matches<SurfacePoint<R>>,
      side?: symbol,
    ) {
      if (side !== undefined && typeof side !== "symbol")
        throw RangeError("expected a face id");
      const item = held.get(id);
      if (!item) return undefined;
      const matches = resolve(item.anchor);
      if (held.get(id) !== item) return undefined;
      const anchor = selectMatch(matches, side);
      if (held.get(id) !== item) return undefined;
      if (!anchor) return end(id, "unmapped");
      held.set(id, { ...item, anchor });
      return anchor;
    },
    end,
    removeView(view: symbol) {
      if (typeof view !== "symbol") throw RangeError("expected a view");
      const ended: Array<GestureEnd<Grip>> = [];
      for (const [id, item] of held)
        if (item.view === view) {
          const result = end(id, "view removed");
          if (result) ended.push(result);
        }
      return Object.freeze(ended);
    },
  };
}
