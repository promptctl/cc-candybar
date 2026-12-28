import type { Admission, Rejection, Target } from "./binding.js";
import type {
  Contribution,
  Exchange,
  Interval,
  Quantity,
  Tick,
} from "./description.js";
import type { Calculation } from "./plan.js";

export interface Boundary {
  readonly kind: "source" | "outlet";
  readonly cause: string;
}

type Amount = Quantity<string>;
type RecordOfChange =
  | {
      readonly kind: "transfer";
      readonly from: Admission;
      readonly to: Admission;
      readonly quantity: Amount;
    }
  | {
      readonly kind: "external";
      readonly subject: Admission;
      readonly boundary: Boundary;
      readonly quantity: Amount;
    }
  | {
      readonly kind: "retirement";
      readonly subject: Admission;
      readonly cause: string;
    }
  | {
      readonly kind: "solved";
      readonly participant: Admission;
      readonly interval: Interval;
      readonly from: Admission;
      readonly to: Admission;
      readonly quantity: Amount;
    };

export type Accounting = RecordOfChange & {
  readonly revision: number;
  readonly tick: Tick;
};

function quantity({ unit, value }: Amount) {
  return Object.freeze({ unit, value });
}

// [LAW:single-enforcer] A measured transfer has one magnitude and two
// signs. The assembly supplies the order independently of installation.
export function transfers(name: (ref: Admission) => Target<symbol>) {
  const records: RecordOfChange[] = [];

  function batches() {
    const grouped = new Map<Admission, Array<Contribution<Amount>>>();
    function add(subject: Admission, amount: Amount) {
      const item = Object.freeze({ amount });
      const previous = grouped.get(subject);
      if (previous) previous.push(item);
      else grouped.set(subject, [item]);
    }
    for (const record of records) {
      if (record.kind === "external") add(record.subject, record.quantity);
      if (record.kind === "transfer") {
        const { unit, value } = record.quantity;
        add(record.from, quantity({ unit, value: -value }));
        add(record.to, record.quantity);
      }
    }
    return grouped;
  }

  function transfer(
    from: Admission,
    to: Admission,
    input: Amount,
  ): Rejection | undefined {
    if (from === to)
      return {
        accepted: false,
        target: name(from),
        requirement: "distinct endpoints",
        cause: "same receiver",
      };
    records.push({ kind: "transfer", from, to, quantity: quantity(input) });
    return undefined;
  }
  function external(subject: Admission, input: Amount, boundary: Boundary) {
    records.push({
      kind: "external",
      subject,
      quantity: quantity(input),
      boundary: Object.freeze({ kind: boundary.kind, cause: boundary.cause }),
    });
  }
  function solved(
    item: Calculation,
    interval: Interval,
    exchanges: readonly Exchange[],
  ): Rejection | undefined {
    for (const exchange of exchanges) {
      const from = item.destinations[exchange.from],
        to = item.destinations[exchange.to];
      if (!from || !to || from === to)
        return {
          accepted: false,
          target: item.ref,
          requirement: "covered exchange endpoints",
          cause: "invalid solved exchange",
        };
      records.push({
        kind: "solved",
        participant: item.ref,
        interval,
        from,
        to,
        quantity: quantity(exchange.quantity),
      });
    }
    return undefined;
  }
  function retire(subject: Admission, cause: string) {
    records.push({ kind: "retirement", subject, cause });
  }
  function publish(revision: number, tick: Tick): readonly Accounting[] {
    return records.map((record) =>
      Object.freeze({ ...record, revision, tick }),
    );
  }
  return { batches, transfer, external, solved, retire, publish };
}
