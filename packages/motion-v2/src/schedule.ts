import type { Admission, Rejection, Target } from "./binding.js";
import type { Need, Tick } from "./description.js";
import { tick } from "./clock.js";

interface Timed {
  readonly owner: Admission;
  readonly tick: Tick;
  readonly cause: string;
}

export type Input = Timed & { readonly target: Admission } & (
    | { readonly kind: "withdraw" }
    | { readonly kind: "set"; readonly value: unknown }
  );
export type Appointment<T> =
  | Input
  | (Timed & { readonly kind: "deadline"; readonly item: T });

// A description can expose its fields through accessors.
export function captureNeeds(needs: readonly Need[]) {
  return needs.map((need): Need => {
    const { kind, cause } = need;
    switch (kind) {
      case "advance":
        return Object.freeze({ kind, cause });
      case "at":
        return Object.freeze({ kind, cause, tick: tick(need.tick.value) });
      case "change":
        return Object.freeze({ kind, cause, input: need.input });
    }
  });
}

// [LAW:one-source-of-truth] The host and the execution loop ask the
// same question. At a tick, previously submitted edits precede deadlines.
export function nextWork<T>(
  now: Tick,
  work: {
    readonly due: ReadonlyMap<T, string>;
    readonly agenda: ReadonlyArray<Appointment<T>>;
  },
) {
  const first = work.agenda[0];
  if (!work.due.size || (first && first.tick.value <= now.value)) return first;
  return { kind: "interval", tick: tick(now.value + 1) } as const;
}

export function future(
  target: Target<symbol>,
  at: Tick,
  now: Tick,
): Rejection | undefined {
  if (at.value > now.value) return undefined;
  return {
    accepted: false,
    target,
    requirement: "future tick",
    cause: "request is not in the future",
  };
}

// [LAW:no-ambient-temporal-coupling] Keep submission order among equals.
// An input can cancel a deadline even when both name the arriving tick.
export function schedule<T>(
  prior: ReadonlyArray<Appointment<T>>,
  retired: ReadonlyMap<Admission, string>,
  evaluated: ReadonlySet<T>,
  added: ReadonlyArray<Appointment<T>>,
): ReadonlyArray<Appointment<T>> {
  if (!added.length && (!prior.length || (!retired.size && !evaluated.size)))
    return prior;
  const next = prior.filter(
    (request) =>
      !retired.has(request.owner) &&
      (request.kind !== "deadline" || !evaluated.has(request.item)),
  );
  if (!added.length) return next;
  return next
    .concat(added)
    .sort(
      (a, b) =>
        a.tick.value - b.tick.value ||
        Number(a.kind === "deadline") - Number(b.kind === "deadline"),
    );
}
