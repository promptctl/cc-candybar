import { inUnit, type Point, type Quantity, type Step } from "./description.js";
import type { Elapsed } from "./clock.js";

/** A position from a committed simulation result, in world metres. */
export interface CommittedPosition {
  readonly id: symbol;
  readonly at: Step;
  readonly point: Point<"world">;
}

function capturePosition(p: CommittedPosition, id = p.id): CommittedPosition {
  const { at, point } = p;
  const time = inUnit("simulation ms", at);
  const { frame, x, y } = point;
  if (frame !== "world" || !Number.isFinite(x) || !Number.isFinite(y))
    throw RangeError("invalid committed position");
  return Object.freeze({
    id,
    at: Object.freeze({ unit: "simulation ms", value: time }),
    point: Object.freeze({ frame, x, y }),
  });
}

/** Sample only between committed positions of the same lifetime. */
export function samplePosition(
  before: CommittedPosition | undefined,
  after: CommittedPosition,
  at: Step,
): CommittedPosition {
  const end = capturePosition(after);
  const requested = inUnit("simulation ms", at);
  if (!before) return end;
  const previousId = before.id;
  if (previousId !== end.id) return end;
  const start = capturePosition(before, previousId);
  if (start.at.value > end.at.value)
    throw RangeError("reversed committed positions");
  if (requested >= end.at.value || start.at.value === end.at.value) return end;
  if (requested <= start.at.value) return start;
  const t = (requested - start.at.value) / (end.at.value - start.at.value);
  const x = start.point.x * (1 - t) + end.point.x * t;
  const y = start.point.y * (1 - t) + end.point.y * t;
  return capturePosition({
    id: end.id,
    at: { unit: "simulation ms", value: requested },
    point: { frame: "world", x, y },
  });
}

/** Each camera owns one pending host callback. Disposal invalidates it even
 * when the host cannot prevent an already queued callback from running. */
export function presenter<Scene>(
  schedule: (draw: () => void) => () => void,
  draw: (scene: Scene) => void,
) {
  let live = true;
  let pending: { scene: Scene; cancel?: () => void } | undefined;
  return {
    request(scene: Scene) {
      if (!live) return false;
      if (pending) {
        pending.scene = scene;
        return true;
      }
      const ticket: { scene: Scene; cancel?: () => void } = { scene };
      pending = ticket;
      let drawn = false;
      try {
        const cancel = schedule(() => {
          if (!live || pending !== ticket) return;
          pending = undefined;
          drawn = true;
          draw(ticket.scene);
        });
        if (pending === ticket) ticket.cancel = cancel;
        else if (!drawn) cancel();
      } catch (error) {
        if (pending === ticket) pending = undefined;
        throw error;
      }
      return true;
    },
    dispose() {
      if (!live) return;
      live = false;
      const ticket = pending;
      pending = undefined;
      ticket?.cancel?.();
    },
  };
}

/** Presentation-only fade measured on the host clock. */
export function fadeAt(age: Elapsed, duration: Quantity<"host ms">) {
  const t = inUnit("host ms", age),
    length = inUnit("host ms", duration);
  if (t < 0 || !(length > 0)) throw RangeError("invalid fade duration");
  return Object.freeze({
    opacity: Math.max(0, 1 - t / length),
    active: t < length,
  });
}
