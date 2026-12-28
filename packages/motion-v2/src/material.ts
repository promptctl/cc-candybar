import { Local, type Lifetime, type Reading } from "./access.js";
import type { MaterialEdit } from "./declaration.js";
import type { MaterialTransfer } from "./contribution.js";
import type { provision } from "./provision.js";

import type { AcceptedBindings } from "./occurrence.js";

export function material<W extends symbol>(
  resources: ReturnType<typeof provision>,
  binding: (name: Local<Lifetime<W>>) => Lifetime<W> | undefined,
) {
  type Value = Reading<W, unknown>;
  const transfers: MaterialTransfer[] = [];
  let foreign: object | undefined;
  const returned: AcceptedBindings[] = [];
  const movements = new Map<
    Value,
    {
      solver: Lifetime<W>;
      withdrawals: ReadonlySet<object>;
      to?: Value | Local<Value & Lifetime<W>>;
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
    ): Pick<MaterialEdit<W>, "move" | "exit"> {
      return {
        move(from, to, source, amount, ...policy) {
          checkOpen();
          const target = to instanceof Local ? binding(to) : to;
          if (!target) {
            foreign ??= to;
            return;
          }
          if (movements.has(from)) duplicate = from;
          movements.set(from, {
            solver,
            withdrawals,
            to,
            prepare() {
              return {
                solver,
                kind: "material",
                from,
                to: target,
                source,
                amount: policy[0] ? policy[0](amount) : amount,
              };
            },
          });
        },
        exit(from, source, amount, ...policy) {
          checkOpen();
          if (movements.has(from)) duplicate = from;
          movements.set(from, {
            solver,
            withdrawals,
            prepare: () => ({
              solver,
              kind: "exit",
              from,
              source,
              amount: policy[0] ? policy[0](amount) : amount,
            }),
          });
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
