import type { Span } from "./coverage.js";
import type { AdvanceNeed, Exchange } from "./evolution.js";
import { checkedAccess } from "./provision.js";
import type { Identity, Lifetime, Local, Receiving } from "./access.js";
import type { Interval, Receiver } from "./description.js";
import { hold, type Capture } from "./values.js";

export interface Flow<Q> {
  readonly direction: "debit" | "credit";
  readonly amount: Q;
}
type Port<W extends symbol, Q> = Receiving<W, Q> | Local<Receiving<W, Q>>;
export type Route<W extends symbol, Q> =
  | Port<W, Q>
  | { readonly from: Port<W, Flow<Q>>; readonly to: Port<W, Flow<Q>> };
export interface Path<W extends symbol> {
  readonly to: Lifetime<W>;
  readonly from?: Lifetime<W>;
}
export interface Supply<Q> {
  readonly source: string;
  readonly decide: (amount: Q) => "once" | "repeat" | "wait";
}
export interface Contribution<W extends symbol> extends Path<W> {
  readonly source: string;
  readonly read: () => unknown;
}
export interface Delivery<W extends symbol> {
  readonly offer?: Contribution<W>;
  readonly needs: readonly AdvanceNeed[];
}

export function sender<W extends symbol, Q, Sample>(
  path: Path<W>,
  supply: Supply<Q>,
  run: (sample: Sample, check: () => void, interval: Interval) => Q,
  policy: Capture<Q>,
  get: ReturnType<typeof checkedAccess>,
) {
  const source = get(supply, "source"),
    decide = get(supply, "decide");
  return {
    path,
    needs: [],
    send(sample: Sample, check: () => void, interval: Interval): Delivery<W> {
      const amount = run(sample, check, interval);
      check();
      const choice = Reflect.apply(decide, supply, [amount]);
      check();
      if (choice === "wait") return { needs: [] };
      return {
        offer: submitted(path, source, amount, policy),
        needs: choice === "repeat" ? [{ kind: "advance", cause: source }] : [],
      };
    },
  };
}
interface Delivered {
  readonly kind: "contribution";
  readonly from?: Identity<symbol>;
  readonly to: Identity<symbol>;
  readonly source: string;
  readonly amount: unknown;
}
interface Solved {
  readonly kind: "solved";
  readonly solver: Identity<symbol>;
  readonly from: Identity<symbol>;
  readonly to: Identity<symbol>;
  readonly fromSpan?: Span;
  readonly toSpan?: Span;
  readonly source: string;
  readonly amount: unknown;
}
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
export type Applied = Delivered | Solved | MaterialTransfer;
export type Transfer = Applied & {
  readonly id: symbol;
  readonly interval: Interval;
  readonly revision: number;
};

// Solver observations name positions in the accepted output layout. They
// never acquire a receiving capability or enter a contribution batch.
export function solved(
  solver: Identity<symbol>,
  outputs: ReadonlyArray<{ reading: Identity<symbol>; coverage?: Span }>,
  exchanges: readonly Exchange[],
  check: () => void,
  transfers: Applied[],
) {
  const get = checkedAccess(check);
  function span(range?: Span) {
    return range && { start: range.start, end: range.end };
  }
  const count = get(exchanges, "length");
  for (let i = 0; i < count; i++) {
    const exchange = get(exchanges, i);
    if (!exchange) throw Error("missing exchange");
    const a = get(exchange, "from"),
      b = get(exchange, "to");
    const from = outputs[a],
      to = outputs[b];
    if (
      !Number.isSafeInteger(a) ||
      !Number.isSafeInteger(b) ||
      a === b ||
      !from ||
      !to
    )
      throw RangeError("exchange outside solver coverage");
    const read = get(exchange, "read");
    const source = get(exchange, "source");
    check();
    transfers.push({
      kind: "solved",
      solver,
      from: from.reading,
      to: to.reading,
      fromSpan: span(from.coverage),
      toSpan: span(to.coverage),
      source,
      amount: Reflect.apply(read, exchange, []),
    });
  }
}

export function submitted<W extends symbol, Q>(
  path: Path<W>,
  source: string,
  amount: Q,
  policy: Capture<Q>,
): Contribution<W> {
  const { read } = hold(amount, policy[0]);
  return { ...path, source, read };
}

export function distribute<W extends symbol>(
  offer: Contribution<W>,
  deliver: (owner: Lifetime<W>, value: unknown) => void,
  check: () => void,
): Applied {
  const { to, from, source, read } = offer;
  const amount = read();
  check();
  if (from) {
    deliver(from, { direction: "debit", amount: read() });
    check();
    deliver(to, { direction: "credit", amount: read() });
  } else deliver(to, read());
  check();
  return { kind: "contribution", from, to, source, amount };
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
      calculated?: readonly unknown[],
    ) {
      if (!pending.length) return calculated ?? [];
      const values: unknown[] = [];
      for (const offer of pending) {
        check();
        transfers.push(
          distribute(offer, (_owner, value) => values.push(value), check),
        );
      }
      return calculated ? values.concat(calculated) : values;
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
