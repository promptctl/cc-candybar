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
  function prepare<T>(target: object, action: () => T) {
    try {
      return action();
    } catch (error) {
      throw new Refusal(target, error);
    }
  }
  return {
    write<T extends { readonly discard?: () => undefined } | undefined>(
      target: object,
      prepareWrite: () => T,
    ) {
      const prepared = prepare(target, prepareWrite);
      if (prepared?.discard) undo.push(() => prepared.discard?.());
      return prepared;
    },
    acquire<T>(provider: () => Location<T>): Location<T> {
      const location = prepare(provider, () => allocate(provider));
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
