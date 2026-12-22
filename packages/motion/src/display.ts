import type { Clock } from "./contract.js";

// [LAW:single-enforcer] One outstanding display request. Invalidation
// belongs to the request itself, even if cancellation is already too late.
export function display(clock: Clock, draw: () => void) {
  let pending: { id?: number } | null = null;
  return {
    get queued() {
      return pending !== null;
    },
    schedule() {
      if (pending) return;
      const ticket: { id?: number } = {};
      pending = ticket;
      try {
        ticket.id = clock.requestAnimationFrame(() => {
          if (pending !== ticket) return;
          pending = null;
          draw();
        });
      } catch (cause) {
        if (pending === ticket) pending = null;
        throw cause;
      }
    },
    cancel() {
      const id = pending?.id;
      pending = null;
      if (id !== undefined) clock.cancelAnimationFrame(id);
    },
  };
}
