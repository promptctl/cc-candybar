import {
  isDisplayedAction,
  type DisplayedAction,
  type PickedAction,
} from "./actions.js";
import type { Point } from "./description.js";

export interface DesktopMapping {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}

export interface DesktopPoint {
  readonly x: number;
  readonly y: number;
  readonly frame?: never;
}

export type HitRule<W extends symbol> =
  | { readonly kind: "pass" }
  | { readonly kind: "block" }
  | {
      readonly kind: "surface";
      readonly action: DisplayedAction<W> | undefined;
    };

export function desktopMapping({ x, y, scale }: DesktopMapping) {
  if (![x, y, scale].every(Number.isFinite) || scale <= 0)
    throw RangeError("invalid picture mapping");
  return Object.freeze({ x, y, scale });
}

export function captureRule<W extends symbol>(rule: HitRule<W>): HitRule<W> {
  const { kind } = rule;
  if (kind === "pass" || kind === "block") return Object.freeze({ kind });
  if (kind !== "surface") throw TypeError("invalid picture hit rule");
  const { action } = rule;
  if (action !== undefined && !isDisplayedAction(action))
    throw TypeError("expected an issued displayed action");
  return Object.freeze({ kind, action });
}

type Guard<W extends symbol> = (
  action: DisplayedAction<W> | undefined,
) => PickedAction<W> | undefined;

// [LAW:single-enforcer] The host confirms display or abandons a submission.
// Neither a pixel fingerprint nor the order of requests identifies a completion.
export function completedSurface<
  V extends symbol,
  W extends symbol,
  Frame extends { readonly view: V; readonly mapping: DesktopMapping },
  Hit extends { kind: string },
>(
  view: V,
  captured: (frame: Frame) => boolean,
  resolve: (frame: Frame, pixel: Point<V>, guard: Guard<W>) => Hit,
) {
  const pending = new Map<symbol, Frame>();
  let displayed: Frame | undefined;
  let generation: symbol | undefined = Symbol("surface generation");
  function reset(next: symbol | undefined) {
    generation = next;
    displayed = undefined;
    pending.clear();
  }
  return {
    read() {
      return displayed;
    },
    submit(next: Frame) {
      // Checking the supplied frame can synchronously invalidate this view.
      const at = generation;
      if (!at || !captured(next) || next.view !== view || at !== generation)
        throw Error("inactive picture surface");
      const ticket = Symbol("submission");
      pending.set(ticket, next);
      return ticket;
    },
    discard(ticket: symbol) {
      return pending.delete(ticket);
    },
    complete(ticket: symbol) {
      const next = pending.get(ticket);
      if (!generation || !next) return false;
      pending.delete(ticket);
      displayed = next;
      return true;
    },
    pick(desktop: DesktopPoint): Hit | { readonly kind: "miss" } {
      const at = generation;
      const frame = displayed;
      if (!at || !frame || "frame" in desktop) return { kind: "miss" };
      const { x, y } = desktop;
      const { mapping } = frame;
      if (
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        at !== generation ||
        frame !== displayed
      )
        return { kind: "miss" };
      const pixel = {
        frame: view,
        x: (x - mapping.x) * mapping.scale,
        y: (y - mapping.y) * mapping.scale,
      };
      if (!Number.isFinite(pixel.x) || !Number.isFinite(pixel.y))
        return { kind: "miss" };
      const result = resolve(
        frame,
        pixel,
        (action) =>
          action &&
          Object.freeze({
            activate(world, effect) {
              return generation === at
                ? action.activate(world, effect)
                : { kind: "invalidated" as const, input: "pointer" as const };
            },
          } satisfies PickedAction<W>),
      );
      return at === generation && frame === displayed
        ? result
        : { kind: "miss" };
    },
    invalidate() {
      if (generation) reset(Symbol("surface generation"));
    },
    dispose() {
      reset(undefined);
    },
  };
}
