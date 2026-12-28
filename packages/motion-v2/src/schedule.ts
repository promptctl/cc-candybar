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
export function nextWork<T extends { readonly ref: Admission }>(
  now: Tick,
  work: {
    readonly due: { readonly size: number };
    readonly agenda: Calendar<T>;
  },
) {
  const first = work.agenda.first;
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

// [LAW:locality-or-seam] A step with no changes to scheduled owners
// need not visit any of the sleeping population's deadlines.
export class Calendar<T extends { readonly ref: Admission }> {
  private readonly owners: Set<Admission>;
  private readonly byTarget = new Map<Admission, Admission[]>();
  constructor(readonly requests: ReadonlyArray<Appointment<T>> = []) {
    this.owners = new Set();
    for (const request of requests) {
      this.owners.add(request.owner);
      if (request.kind === "deadline") continue;
      const pending = this.byTarget.get(request.target);
      if (pending) pending.push(request.owner);
      else this.byTarget.set(request.target, [request.owner]);
    }
  }
  // [LAW:single-enforcer] An edit can never act on a retired identity.
  // Follow cancellations of those edits to their own pending callers.
  cancelRetired(retired: Map<Admission, string>) {
    for (const target of retired.keys())
      for (const owner of this.byTarget.get(target) ?? [])
        if (!retired.has(owner)) retired.set(owner, "target retired");
  }
  hasInputAt(at: Tick) {
    const next = this.first;
    return next?.tick.value === at.value && next.kind !== "deadline";
  }
  get first() {
    return this.requests[0];
  }

  update(
    retired: ReadonlyMap<Admission, string>,
    evaluated: ReadonlySet<T>,
    added: ReadonlyArray<Appointment<T>>,
  ): Calendar<T> {
    if (!added.length && !this.affected(retired, evaluated)) return this;
    const next = this.requests.filter(
      (request) =>
        !retired.has(request.owner) &&
        (request.kind !== "deadline" || !evaluated.has(request.item)),
    );
    // Stable sorting preserves submission order among equals. A queued
    // input can cancel a deadline even on the very tick it is due.
    for (const request of added) next.push(request);
    if (added.length)
      next.sort(
        (a, b) =>
          a.tick.value - b.tick.value ||
          Number(a.kind === "deadline") - Number(b.kind === "deadline"),
      );
    return new Calendar(next);
  }
  private affected(
    retired: ReadonlyMap<Admission, string>,
    evaluated: ReadonlySet<T>,
  ) {
    if (!this.owners.size) return false;
    for (const ref of retired.keys()) if (this.owners.has(ref)) return true;
    for (const item of evaluated) if (this.owners.has(item.ref)) return true;
    return false;
  }
}
