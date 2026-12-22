import type { Clock, Stop } from "./contract.js";

// [LAW:single-enforcer] One outstanding display request. Invalidation
// belongs to the request itself, even if cancellation is already too late.
export function display(clock: Clock, draw: () => void) {
  let pending: { cancel?: Stop } | null = null;
  return {
    get queued() {
      return pending !== null;
    },
    schedule() {
      if (pending) return;
      const ticket: { cancel?: Stop } = {};
      pending = ticket;
      try {
        const fire = () => {
          if (pending !== ticket) return;
          pending = null;
          draw();
        };
        if ("onDisplay" in clock) ticket.cancel = clock.onDisplay(fire);
        else {
          const id = clock.requestAnimationFrame(fire);
          ticket.cancel = () => clock.cancelAnimationFrame(id);
        }
      } catch (cause) {
        if (pending === ticket) pending = null;
        throw cause;
      }
    },
    cancel() {
      const stop = pending?.cancel;
      pending = null;
      stop?.();
    },
  };
}
