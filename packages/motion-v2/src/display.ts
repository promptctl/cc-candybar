import type { DisplayedAction } from "./actions.js";
import type { Point } from "./description.js";

export interface DesktopMapping {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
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
  if (kind !== "surface") throw RangeError("unknown hit rule");
  const { action } = rule;
  if (action === undefined) return Object.freeze({ kind, action });
  const { activate } = action;
  if (typeof activate !== "function")
    throw TypeError("expected a displayed action");
  // [LAW:one-source-of-truth] Capture the action callable at rule creation so
  // mutating the caller's object cannot switch a completed picture's command.
  return Object.freeze({
    kind,
    action: Object.freeze({
      activate(world, effect) {
        return activate.call(action, world, effect);
      },
    } satisfies DisplayedAction<W>),
  });
}

type Guard<W extends symbol> = (
  action: DisplayedAction<W> | undefined,
) => DisplayedAction<W> | undefined;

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
  let live = true;
  let generation = Symbol("surface generation");
  function invalidate() {
    generation = Symbol("surface generation");
    displayed = undefined;
    pending.clear();
  }
  return {
    read() {
      return displayed;
    },
    submit(next: Frame) {
      const at = generation;
      if (!live || !captured(next) || next.view !== view || at !== generation)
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
      if (!live || !next) return false;
      pending.delete(ticket);
      displayed = next;
      return true;
    },
    pick(desktop: {
      readonly x: number;
      readonly y: number;
    }): Hit | { readonly kind: "miss" } {
      const frame = displayed;
      if (!live || !frame) return { kind: "miss" };
      const at = generation;
      const { x, y } = desktop;
      if (
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        at !== generation ||
        frame !== displayed
      )
        return { kind: "miss" };
      const { mapping } = frame;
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
              return live && generation === at
                ? action.activate(world, effect)
                : { kind: "invalidated" as const, input: "pointer" as const };
            },
          } satisfies DisplayedAction<W>),
      );
      return live && generation === at && frame === displayed
        ? result
        : { kind: "miss" };
    },
    invalidate,
    dispose() {
      live = false;
      invalidate();
    },
  };
}
