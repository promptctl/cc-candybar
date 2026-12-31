import {
  captureSurfacePoint,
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

/** Pointer capture and physical connections have independent lifetimes.
 * Ending a gesture returns the connection to be released in a world edit. */
export function gestures<R extends symbol, Grip = never>(): Gestures<R, Grip> {
  const held = new Map<GestureId, Held<R, Grip>>();
  function capture(at: SurfacePoint<R>): SurfacePoint<R> {
    const point = captureSurfacePoint(at);
    Object.freeze(point.face);
    Object.freeze(point.local);
    return Object.freeze(point);
  }
  function end(
    id: GestureId,
    reason: GestureEndReason,
  ): GestureEnd<Grip> | undefined {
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
      const anchor = capture(at);
      for (const item of held.values())
        if (item.view === view && item.pointer === pointer) return undefined;
      const id = Symbol("gesture");
      held.set(id, {
        view,
        pointer,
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
      const item = held.get(id);
      if (!item) return undefined;
      const matches = resolve(item.anchor);
      if (held.get(id) !== item) return undefined;
      const next =
        matches.kind === "unique"
          ? matches.value
          : matches.kind === "shared" && side !== undefined
            ? matches.choices.find((choice) => choice.face.id === side)
            : undefined;
      if (!next) return held.get(id) === item ? end(id, "unmapped") : undefined;
      const anchor = capture(next);
      if (held.get(id) !== item) return undefined;
      held.set(id, { ...item, anchor });
      return anchor;
    },
    end,
    removeView(view: symbol) {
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
