import {
  source,
  type Location,
  type Prepared,
  type Storage,
} from "./access.js";

export class Refusal<Cause = unknown> {
  constructor(
    readonly target: object,
    readonly error: Cause,
  ) {}
}

export class Unsupported extends Refusal<string> {
  outcome(revision: number, guarantee = "exact") {
    return {
      accepted: false,
      cause: "continuation unavailable",
      target: this.target,
      reason: this.error,
      guarantee,
      revision,
    } as const;
  }
}
export function savedData<T>(owner: object, read: () => T) {
  const value = attempt(owner, read);
  if (typeof value === "function")
    throw new Unsupported(owner, "live callback requires a fresh definition");
  return value;
}
// Storage can lose its live state while staging a change, before an
// interval exists. Attach the public binding at the provider boundary.
export const stateLoss = Symbol.for("@promptctl/candymotion/state-loss");

export class NumericalFault extends Refusal<() => unknown> {
  diagnose() {
    try {
      return this.error();
    } catch (error) {
      return error;
    }
  }
}

export function attempt<T>(target: object, action: () => T) {
  try {
    return action();
  } catch (error) {
    if (error instanceof Refusal) throw error;
    if (error && typeof error === "object" && stateLoss in error)
      throw new NumericalFault(target, () => error[stateLoss]);
    throw new Refusal(target, error);
  }
}

// A declaration, provider or result tuple may be backed by user getters.
export function checkedAccess(check: () => void) {
  return function get<S, K extends keyof S>(source: S, key: K): S[K] {
    check();
    return source[key];
  };
}

// [LAW:single-enforcer] On return from allocation, responsibility passes
// from the provider to the proposal. Acceptance passes it to membership.
export function provision(
  checkActive: () => void,
  exclusive: <T>(action: () => T) => T,
  sample: <T>(action: () => T) => T,
) {
  const undo: Array<() => undefined> = [];
  function prepare<T>(target: object, action: () => T) {
    checkActive();
    return attempt(target, action);
  }
  // The allocation callback can own the entire scene. The live storage
  // needs only the location it produced.
  function installed<T, Next>(
    location: Location<T, Next>,
  ): Location<T, Next> & Storage<T, Next> {
    const retire = (revision?: number) => location.retire(revision);
    undo.push(retire);
    const reading = source(() => {
      const snapshot = sample(() => location.read());
      return () => snapshot;
    });
    return {
      ...reading,
      get retain() {
        const retain = sample(() => location.retain);
        return (
          retain && (() => sample(() => Reflect.apply(retain, location, [])))
        );
      },
      get continuation() {
        return sample(() => location.continuation);
      },
      get copy() {
        const policy = this.continuation;
        return policy
          ? (sample: unknown) => policy.exact(sample as T)
          : undefined;
      },
      prepare(next) {
        // Selecting a method still touches live storage. Only the chosen
        // preparation may re-enter the world before final validation.
        const prepareWrite = sample(() => location.prepare);
        return Reflect.apply(prepareWrite, location, [next]);
      },
      retire,
    };
  }
  return {
    checkActive,
    get: checkedAccess(checkActive),
    prepare,
    write<T>(
      target: object,
      prepareWrite: () => Prepared<T> | undefined,
      live: () => boolean,
    ) {
      return prepare(target, () => {
        const prepared = prepareWrite();
        if (!prepared) return undefined;
        const release = prepared.discard;
        const discard = release && (() => Reflect.apply(release, prepared, []));
        if (discard) undo.push(discard);
        checkActive();
        if (!live()) return undefined;
        // Finish selecting provider operations while refusal can still
        // discard every staged destination. Commit only invokes the action.
        const publish = prepared.publish;
        return {
          read() {
            checkActive();
            const read = prepared.read;
            checkActive();
            if (!live()) throw Error("retired destination");
            return Reflect.apply(read, prepared, []);
          },
          discard,
          publish: () => Reflect.apply(publish, prepared, []),
        };
      });
    },
    acquire<T, Next>(
      provider: () => Location<T, Next>,
      target: object = provider,
    ): Location<T, Next> & Storage<T, Next> {
      const location = prepare(target, () => exclusive(provider));
      return installed(location);
    },
    accept() {
      undo.length = 0;
    },
    rollback() {
      if (undo.length)
        exclusive(() => {
          for (const release of undo.reverse()) release();
        });
    },
  };
}
