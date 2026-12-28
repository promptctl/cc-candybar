import type { Identity, Lifetime } from "./access.js";
import type { Interval, Receiver } from "./description.js";
import { hold, type Capture } from "./values.js";

export interface Supply<Q> {
  readonly source: string;
  readonly decide: (amount: Q) => "once" | "repeat" | "wait";
}
export interface Contribution<W extends symbol> {
  readonly to: Lifetime<W>;
  readonly source: string;
  readonly read: () => unknown;
}
export interface Applied {
  readonly to: Identity<symbol>;
  readonly source: string;
  readonly amount: unknown;
}
export interface Transfer extends Applied {
  readonly id: symbol;
  readonly interval: Interval;
  readonly revision: number;
}

export function submitted<W extends symbol, Q>(
  to: Lifetime<W>,
  source: string,
  amount: Q,
  policy: Capture<Q>,
): Contribution<W> {
  const { read } = hold(amount, policy[0]);
  return { to, source, read };
}

// Pending submissions belong to the installed receiver, so withdrawing
// that installation also ends its unconsumed inputs.
export function inbox<W extends symbol>() {
  const pending: Array<Contribution<W>> = [];
  return {
    submit(item: Contribution<W>) {
      pending.push(item);
    },
    prepare(
      transfers: Applied[],
      check: () => void,
      calculated?: ReadonlyArray<Contribution<W>>,
    ) {
      const values: unknown[] = [];
      for (const offer of calculated ? pending.concat(calculated) : pending) {
        check();
        values.push(offer.read());
        check();
        transfers.push({
          to: offer.to,
          source: offer.source,
          amount: offer.read(),
        });
      }
      return values;
    },
    consume() {
      pending.length = 0;
    },
  };
}

// Admission paired each quantity with this receiver. Keep each attempt's
// working copies separate from the pending input and accepted report.
export function reduction<Q, R>(receiver: Receiver<Q, R>) {
  const receive = receiver.receive;
  return (values: readonly unknown[]) => {
    if (!values.length) return undefined;
    return Reflect.apply(receive, receiver, [values as [Q, ...Q[]]]);
  };
}
