import type { Location } from "./access.js";

export class Refusal {
  constructor(
    readonly target: object,
    readonly error: unknown,
  ) {}
}

// [LAW:single-enforcer] On return from allocation, responsibility passes
// from the provider to the proposal. Acceptance passes it to membership.
export function provision(
  allocate: <T>(action: () => T) => T,
  sample: <T>(action: () => T) => T,
) {
  const undo: Array<() => undefined> = [];
  return {
    acquire<T>(provider: () => Location<T>): Location<T> {
      let location: Location<T>;
      try {
        location = allocate(provider);
      } catch (error) {
        throw new Refusal(provider, error);
      }
      const retire = () => location.retire();
      undo.push(retire);
      return {
        read: () => sample(() => location.read()),
        prepare: (next) => location.prepare(next),
        retire,
      };
    },
    rollback() {
      for (const release of undo.reverse()) release();
    },
  };
}
