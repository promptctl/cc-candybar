import { randomUUID } from "node:crypto";

// [LAW:single-enforcer] The host names each follower's reservation before
// starting it, so the host can still remove the reservation once the
// follower is gone. A name is never reused, so no other follower's cleanup
// can match the rows this one holds.
export function newReservationTitle(): string {
  return `cc-candybar-window-${randomUUID()}`;
}

// Both selection and cleanup name the pane using tmux's own format language.
export function reservationPredicate(title: string): string {
  if (!/^cc-candybar-window-[a-zA-Z0-9-]+$/.test(title))
    throw new Error("Invalid reservation title");
  return `#{&&:#{==:#{pane_title},${title}},#{==:#{pane_start_command},''}}`;
}
