import {
  Local,
  type Lifetime,
  type Identity,
  type Reading,
  type Reference,
} from "./access.js";
import type { MaterialEdit, TimedEdit } from "./declaration.js";
import { captureFor, type Retention } from "./values.js";
import type { provision } from "./provision.js";

export type MaterialTransfer = {
  readonly solver: Identity<symbol>;
  readonly source: string;
  readonly amount: unknown;
  readonly from: Identity<symbol>;
} & (
  | { readonly kind: "material"; readonly to: Identity<symbol> }
  | { readonly kind: "exit"; readonly to?: never }
  | {
      readonly kind: "split";
      readonly to?: never;
      readonly amount: ReadonlyArray<{
        readonly region: symbol;
        readonly binding: Identity<symbol>;
        readonly amount: unknown;
      }>;
    }
);
export interface AcceptedBindings {
  readonly owner: Identity<symbol>;
  readonly bindings: ReadonlyArray<Lifetime<symbol>>;
}

export function material<W extends symbol>(
  resources: ReturnType<typeof provision>,
  binding: (name: Local<Lifetime<W>>) => Lifetime<W> | undefined,
) {
  type Value = Reading<W, unknown>;
  const transfers: MaterialTransfer[] = [];
  let foreign: object | undefined;
  const returned: AcceptedBindings[] = [];
  type Recipient = Value | Local<Value & Lifetime<W>>;
  const movements = new Map<
    Value,
    {
      solver: Lifetime<W>;
      withdrawals: ReadonlySet<object>;
      to?: Recipient;
      prepare: () => MaterialTransfer;
    }
  >();
  let duplicate: Value | undefined;
  return {
    transfers,
    returned,
    commands(
      solver: Lifetime<W>,
      checkOpen: () => void,
      withdrawals: ReadonlySet<object>,
      draft: TimedEdit<W>,
    ): Pick<MaterialEdit<W>, "move" | "exit" | "split"> {
      function record(
        from: Value,
        prepare: () => MaterialTransfer,
        to?: Recipient,
      ) {
        if (movements.has(from)) duplicate = from;
        movements.set(from, { solver, withdrawals, prepare, to });
      }
      return {
        move(from, to, source, amount, ...policy) {
          checkOpen();
          const target = to instanceof Local ? binding(to) : to;
          if (!target) {
            foreign ??= to;
            return;
          }
          record(
            from,
            () => ({
              solver,
              kind: "material",
              from,
              to: target,
              source,
              amount: policy[0] ? policy[0](amount) : amount,
            }),
            to,
          );
        },
        split<const R extends readonly [symbol, symbol, ...symbol[]], T>(
          from: Value & Lifetime<W>,
          source: string,
          regions: R,
          supply: (region: R[number]) => T,
          complete: (values: ReadonlyMap<R[number], T>) => boolean,
          ...policy: Retention<T>
        ) {
          checkOpen();
          type K = R[number];
          const shares = new Map<K, T>();
          const review = new Map<K, T>();
          const copy = captureFor<T>(policy[0]);
          const selected = new Set<K>();
          const count = resources.get(regions, "length");
          if (count < 2) throw Error("missing regions");
          for (let i = 0; i < count; i++) {
            const region = resources.get(regions, i);
            if (region === undefined || selected.has(region))
              throw Error("ambiguous region");
            selected.add(region);
          }
          for (const region of selected) {
            checkOpen();
            const value = supply(region);
            if (value === undefined) throw Error("missing share");
            checkOpen();
            const captured = copy(value);
            shares.set(region, captured);
            checkOpen();
            review.set(region, copy(captured));
          }
          checkOpen();
          if (!complete(review)) throw Error("incomplete distribution");
          const children = new Map<K, Local<Reference<W, T>>>();
          const amount: Array<{ region: K; binding: Lifetime<W>; amount: T }> =
            [];
          for (const [region, initial] of shares) {
            const child = draft.install<T>({ id: region, initial }, ...policy);
            const issued = binding(child);
            if (!issued) throw Error("no child");
            children.set(region, child);
            amount.push({ region, binding: issued, amount: initial });
          }
          draft.withdraw(from);
          record(from, () => ({ kind: "split", source, solver, from, amount }));
          return children;
        },
        exit(from, source, amount, ...policy) {
          checkOpen();
          record(from, () => ({
            solver,
            kind: "exit",
            from,
            source,
            amount: policy[0] ? policy[0](amount) : amount,
          }));
        },
      };
    },
    check(written: (ref: Value, owner: object) => boolean) {
      if (foreign) return { cause: "foreign local", target: foreign } as const;
      if (duplicate)
        return { cause: "conflicting writes", target: duplicate } as const;
      for (const [from, { to, solver, withdrawals }] of movements) {
        if (!withdrawals.has(from) && (!to || !written(from, solver)))
          return {
            cause: "inactive endpoint",
            role: "donor",
            target: from,
          } as const;
        if (
          to &&
          (to === from || (!(to instanceof Local) && !written(to, solver)))
        )
          return {
            cause: "inactive endpoint",
            role: "recipient",
            target: to,
          } as const;
      }
      return undefined;
    },
    prepare() {
      for (const [from, { prepare }] of movements)
        transfers.push(resources.prepare(from, prepare));
    },
  };
}
