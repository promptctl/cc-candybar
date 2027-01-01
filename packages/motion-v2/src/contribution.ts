import type { Destination } from "./output.js";
import type { Span } from "./coverage.js";
import type { AdvanceNeed } from "./needs.js";
import type { Exchange } from "./evolution.js";
import { checkedAccess, savedData, attempt, Unsupported } from "./provision.js";
import type {
  ComputedReceiving,
  Identity,
  InputEnd,
  Lifetime,
  Local,
  Receiving,
  Read,
  Reading,
} from "./access.js";
import type {
  Interval,
  Receiver,
  SubmissionKey as Key,
} from "./description.js";
import { hold, isScalar, type Capture } from "./values.js";
import { completed } from "./operation.js";
import { inputRoute, receivingOwner } from "./access.js";

export const deliveryDetails = Symbol.for(
  "@promptctl/candymotion/delivery-details",
);
export interface Flow<Q> {
  readonly direction: "debit" | "credit";
  readonly amount: Q;
  readonly [deliveryDetails]?: unknown;
}
export type Port<W extends symbol, Q> =
  | Receiving<W, Q>
  | Local<Receiving<W, Q>>
  | ComputedReceiving<W, Q>
  | Local<ComputedReceiving<W, Q>>;
export type TransferEnd<W extends symbol, Q> = InputEnd<W, Flow<Q>>;
type Partner<W extends symbol, Q> =
  | TransferEnd<W, Q>
  | Local<TransferEnd<W, Q>>;
export interface Route<W extends symbol, Q> {
  readonly from: Partner<W, Q>;
  readonly to: Partner<W, Q>;
}
interface Ends<End> {
  readonly to: End;
  readonly from?: End;
}
export type Path<W extends symbol> = Ends<Lifetime<W>>;
export type Recipients<W extends symbol> = Ends<Identity<W>>;
const viewOnly = Symbol.for("@promptctl/candymotion/receiving-views");
// A receiver can replace its work when its whole output is edited directly.
export const afterEditNeeds = Symbol.for(
  "@promptctl/candymotion/after-edit-needs",
);
// Coupled writers validate and schedule their complete proposed output tuple.
export const afterOutputs = Symbol.for("@promptctl/candymotion/after-outputs");
export const submissionTarget = Symbol.for(
  "@promptctl/candymotion/submission-target",
);
interface ViewOnly {
  readonly [viewOnly]?: true;
}
export function isIssuedViews(
  receiver: object,
  get: ReturnType<typeof checkedAccess>,
) {
  return (
    get(receiver as ViewOnly, viewOnly) === true &&
    Object.hasOwn(receiver, viewOnly)
  );
}

export function throughViews<R extends object>(receiver: R): R {
  return Object.assign(receiver, { [viewOnly]: true });
}

// A missing input prevents calculation. A measured zero remains a quantity.
export const skipContribution = Symbol.for(
  "@promptctl/candymotion/skip-contribution",
);
// End the source without offering a quantity. Unlike a skip, this retires
// the sender on the accepted interval, including when its input disappeared.
export const finishContribution = Symbol.for(
  "@promptctl/candymotion/finish-contribution",
);
// Joint transfers are recalculated together when any connected endpoint
// changes. Ordinary contributions retain their individual scheduling policy.
export const joint = Symbol.for("@promptctl/candymotion/joint-transfer");
// Some routed inputs carry participation facts even when their observation is
// zero. Deliver them to receivers without publishing a fictitious transfer.
export const observe = Symbol.for("@promptctl/candymotion/observe-transfer");
// Joint calculations can prepare shared, interval-local work before delivery.
export interface JointWork {
  readonly members: ReadonlySet<symbol>;
  readonly full: boolean;
  readonly groups: Map<symbol, { finish(): void; release(): void }>;
}
// Scheduling authority travels with the internal delivery, never its amount.
export function jointPayment(flow: Flow<unknown>): Flow<unknown> {
  return { ...flow, [joint]: true } as Flow<unknown>;
}
export function isJoint(flow: Flow<unknown>) {
  return (flow as Flow<unknown> & { readonly [joint]?: true })[joint] === true;
}
export type SupplyProjection<Args extends unknown[], I> = (
  ...values: [...Args, Interval]
) => I | typeof skipContribution | typeof finishContribution;
export interface Supply<Q> {
  readonly source: string;
  readonly decide: (amount: Q) => "once" | "repeat" | "wait" | "finish";
  readonly [joint]?: readonly [PropertyKey, PropertyKey];
  readonly [observe]?: {
    readonly visible: (amount: Q) => boolean;
    readonly public: (amount: Q) => Q;
    readonly details?: (amount: Q) => unknown;
    readonly prepare?: (input: unknown, work: JointWork) => void;
  };
}
export interface Contribution<W extends symbol> extends Path<W> {
  readonly key?: Key;
  readonly dependencies?: ReadonlyArray<Destination<W>>;
  readonly source: string;
  readonly read: () => unknown;
  readonly observed?: boolean;
  readonly present?: (amount: unknown) => unknown;
  readonly details?: unknown;
}
export type Proposed<W extends symbol> = (
  ref: Reading<W, unknown>,
) => Read<unknown> | undefined;
export interface Incoming<W extends symbol> {
  validate?: (
    read: Proposed<W>,
    reserve: (key: Key, pending: boolean) => void,
  ) => void;
  readonly to: Lifetime<W>;
  readonly capture: () => Contribution<W>;
  prepare?: (check: () => void) => Contribution<W> | undefined;
}
export interface Delivery<W extends symbol> {
  readonly offers: ReadonlyArray<Contribution<W>>;
  readonly needs: readonly AdvanceNeed[];
  readonly finish?: true;
}

export function sender<W extends symbol, Q, Sample, Args extends unknown[], I>(
  path: Path<W>,
  supply: Supply<Q>,
  select: (sample: Sample, check: () => void) => Args,
  project: SupplyProjection<Args, I>,
  operation: (value: I) => Iterable<Q>,
  policy: Capture<Q>,
  get: ReturnType<typeof checkedAccess>,
) {
  const source = get(supply, "source"),
    decide = get(supply, "decide"),
    jointRoles =
      path.from && Object.getOwnPropertyDescriptor(supply, joint)
        ? get(supply, joint)
        : undefined,
    visible =
      jointRoles && Object.getOwnPropertyDescriptor(supply, observe)
        ? get(supply, observe)
        : undefined;
  return {
    path,
    [joint]: jointRoles,
    needs: [],
    prepare: visible?.prepare
      ? (
          sample: Sample,
          check: () => void,
          interval: Interval,
          work: JointWork,
        ) => {
          const input = project(...select(sample, check), interval);
          check();
          visible.prepare!(input, work);
          check();
        }
      : undefined,
    send(sample: Sample, check: () => void, interval: Interval): Delivery<W> {
      const input = project(...select(sample, check), interval);
      check();
      const offers: Array<Contribution<W>> = [];
      let repeat = false;
      let finish = input === finishContribution;
      if (input !== skipContribution && input !== finishContribution) {
        const amounts = operation(input);
        check();
        for (const amount of amounts) {
          check();
          const choice = Reflect.apply(decide, supply, [amount]);
          check();
          if (choice === "wait") continue;
          const offer = submitted(path, source, amount, policy);
          offers.push(
            visible
              ? {
                  ...offer,
                  observed: visible.visible(amount),
                  present: (value: unknown) => visible.public(value as Q),
                  details: visible.details?.(amount),
                }
              : offer,
          );
          check();
          if (choice === "repeat") repeat = true;
          if (choice === "finish") finish = true;
        }
      }
      return {
        offers,
        needs: repeat && !finish ? [{ kind: "advance", cause: source }] : [],
        finish: finish || undefined,
      };
    },
  };
}
export interface Submission<W extends symbol> {
  readonly offer: Contribution<W>;
  readonly origin: {
    readonly kind: "submission";
    readonly revision: number;
    readonly index: number;
  };
}
export type ContributionOrigin =
  | Submission<symbol>["origin"]
  | { readonly kind: "computed"; readonly owner: Identity<symbol> };
interface Delivered extends Recipients<symbol> {
  readonly origin: ContributionOrigin;
  readonly kind: "contribution";
  readonly source: string;
  readonly amount: unknown;
  readonly receivers?: Recipients<symbol>;
}
interface Solved {
  readonly kind: "solved";
  readonly solver: Identity<symbol>;
  readonly from: Identity<symbol>;
  readonly to: Identity<symbol>;
  readonly members?: { readonly from: symbol; readonly to: symbol };
  readonly fromSpan?: Span;
  readonly toSpan?: Span;
  readonly source: string;
  readonly amount: unknown;
}
// A prescribed load changes one member without a simulated counterparty.
export interface AppliedLoad {
  readonly kind: "load";
  readonly from?: never;
  readonly solver: Identity<symbol>;
  readonly to: Identity<symbol>;
  readonly member: symbol;
  readonly source: string;
  readonly amount: unknown;
}
export type Applied = Delivered | Solved | AppliedLoad;

// Solver observations name positions in the accepted output layout. They
// never acquire a receiving capability or enter a contribution batch.
export function solved<K extends number | symbol>(
  solver: Identity<symbol>,
  exchanges: ReadonlyArray<Exchange<K, K>>,
  resolve: (
    key: K,
  ) => { reading: Identity<symbol>; coverage?: Span } | undefined,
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
    if (a === b) throw RangeError("self exchange");
    check();
    const from = resolve(a);
    check();
    const to = resolve(b);
    if (!from || !to) throw RangeError("exchange outside solver coverage");
    const read = get(exchange, "read");
    const source = get(exchange, "source");
    check();
    transfers.push({
      kind: "solved",
      solver,
      from: from.reading,
      to: to.reading,
      members:
        typeof a === "symbol" && typeof b === "symbol"
          ? Object.freeze({ from: a, to: b })
          : undefined,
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
  origin: ContributionOrigin,
  deliver: (
    owner: Lifetime<W>,
    value: unknown,
    direction?: Flow<unknown>["direction"],
    details?: unknown,
  ) => void,
  check: () => void,
): Applied | undefined {
  const { to, from, source, read } = offer;
  const amount = read();
  check();
  if (from) {
    deliver(from, read(), "debit", offer.details);
    check();
    deliver(to, read(), "credit", offer.details);
  } else deliver(to, read());
  check();
  if (offer.observed === false) return undefined;
  const receipt: Delivered = {
    kind: "contribution",
    origin,
    from,
    to,
    source,
    amount: offer.present ? offer.present(amount) : amount,
  };
  const receiver = receivingOwner(to);
  const donor = from && receivingOwner(from);
  return receiver === to && donor === from
    ? receipt
    : { ...receipt, receivers: Object.freeze({ to: receiver, from: donor }) };
}

// Pending submissions belong to the installed receiver, so withdrawing
// that installation also ends its unconsumed inputs.
export interface Outstanding {
  readonly source: string;
  readonly origin: Submission<symbol>["origin"];
  readonly amount: unknown;
}
function constraint<
  W extends symbol,
  Q = unknown,
  T extends readonly unknown[] = readonly unknown[],
>(
  owner: Lifetime<W>,
  receiver: Receiver<Q, unknown, T>,
  outputs: ReadonlyArray<Destination<W>>,
  get: ReturnType<typeof checkedAccess>,
) {
  const routed = isIssuedViews(receiver, get)
    ? get(
        receiver as typeof receiver & {
          readonly [submissionTarget]?: {
            readonly depends: (value: Q) => readonly number[];
            readonly checkAll: (value: Q, frames: readonly unknown[]) => void;
          };
        },
        submissionTarget,
      )
    : undefined;
  if (routed) {
    return {
      kind: "all" as const,
      dependencies(value: unknown) {
        return Reflect.apply(routed.depends, routed, [value]).map(
          (i: number) => {
            const output = outputs[i];
            if (!output) throw Error("missing required output");
            return output;
          },
        ) as Array<Destination<W>>;
      },
      verifyAll(value: unknown, frames: readonly unknown[]) {
        attempt(owner, () => {
          Reflect.apply(routed.checkAll, routed, [value, frames]);
        });
      },
    };
  }
  const rule = get(receiver, "validateSubmission");
  if (!rule) return;
  // A provider with a selected output can itself be callable.
  const position = get(rule, "output");
  if (position === undefined && typeof rule === "function") return rule;
  if (position === undefined || !("check" in rule))
    throw Error("incomplete submission requirement");
  const target = outputs[position];
  if (!target) throw Error("missing required output");
  const check = get(rule, "check");
  return {
    kind: "output" as const,
    target,
    verify(value: unknown, source: Read<unknown> | undefined) {
      attempt(owner, () => {
        if (!source) throw Error("inactive required output");
        Reflect.apply(check, rule, [value, target.select(source.read())]);
      });
    },
  };
}
export function inbox<
  W extends symbol,
  Q = unknown,
  T extends readonly unknown[] = readonly unknown[],
>(
  owner: Lifetime<W>,
  receiver: Receiver<Q, unknown, T>,
  outputs: ReadonlyArray<Destination<W>>,
  get: ReturnType<typeof checkedAccess>,
) {
  const external = get(receiver, "validateExternal");
  const viewsOnly = get(receiver as ViewOnly, viewOnly) === true;
  function validateExternal(amount: unknown) {
    if (external) completed(external.call(receiver, amount as Q));
  }
  function selected(ref: Lifetime<W>, amount: unknown) {
    const route = inputRoute(ref);
    return route && route.kind !== "paired" ? route.select(amount) : amount;
  }
  function input(
    ref: Lifetime<W>,
    amount: unknown,
    direction?: Flow<unknown>["direction"],
    details?: unknown,
  ) {
    if (direction)
      return {
        direction,
        amount,
        ...(details !== undefined && { [deliveryDetails]: details }),
      };
    const value = selected(ref, amount);
    validateExternal(value);
    return value;
  }
  const identify = get(receiver, "submissionKey");
  let pending: Map<Key, Submission<W>> | undefined;
  function submit(payment: Submission<W>) {
    (pending ??= new Map()).set(payment.offer.key ?? payment, payment);
  }
  function identifyInput(value: unknown) {
    return identify?.call(receiver, value as Q);
  }
  function copy(amount: unknown) {
    if (isScalar(amount)) return amount;
    const policy = receiver.continuation;
    if (!policy)
      throw new Unsupported(
        owner,
        "pending structured amount requires exact capture",
      );
    return policy.exact(amount as Q);
  }
  const rule = constraint(owner, receiver, outputs, get);
  return {
    allows(ref: Lifetime<W>, by: "submission" | "computed" | "paired") {
      const route = inputRoute(ref);
      if (!route) return !viewsOnly;
      return route.kind === "external" ? by !== "paired" : route.kind === by;
    },
    input,
    checkPending(output: Destination<W>, value: Read<unknown>) {
      if (
        typeof rule === "object" &&
        rule.kind === "output" &&
        rule.target === output
      )
        for (const { offer } of pending?.values() ?? []) {
          const selectedValue = attempt(owner, () =>
            selected(offer.to, offer.read()),
          );
          rule.verify(selectedValue, value);
        }
    },
    checkProposed(
      frames: readonly unknown[],
      changed: (output: Destination<W>) => boolean,
    ) {
      if (typeof rule !== "object" || rule.kind !== "all") return;
      for (const { offer } of pending?.values() ?? []) {
        if (!offer.dependencies) throw Error("missing submission dependencies");
        if (!offer.dependencies.some(changed)) continue;
        rule.verifyAll(
          attempt(owner, () => selected(offer.to, offer.read())),
          frames,
        );
      }
    },
    accept(capture: () => Contribution<W>, live: () => boolean) {
      if (!live()) return;
      const item = capture();
      if (!live()) return;
      if (!rule && !identify && !external) return { item };
      const value = selected(item.to, item.read());
      if (!live()) return;
      if (external) {
        validateExternal(value);
        if (!live()) return;
      }
      const key = identifyInput(value);
      if (!live()) return;
      if (typeof rule === "function") {
        Reflect.apply(rule, receiver, [value]);
        if (!live()) return;
      }
      return {
        item: {
          ...item,
          ...(key !== undefined && { key }),
          ...(typeof rule === "object" && rule.kind === "all"
            ? { dependencies: attempt(owner, () => rule.dependencies(value)) }
            : {}),
        },
        validate(
          read: Proposed<W>,
          reserve: (key: Key, pending: boolean) => void,
        ) {
          if (key !== undefined) reserve(key, !!pending?.has(key));
          if (typeof rule === "object") {
            if (rule.kind === "all") {
              const frames = attempt(owner, () =>
                outputs.map((output) => {
                  const proposed = read(output.reading);
                  if (!proposed) throw Error("inactive required output");
                  return proposed.read();
                }),
              );
              rule.verifyAll(value, frames);
            } else rule.verify(value, read(rule.target.reading));
          }
        },
      };
    },
    snapshot(): Outstanding[] {
      return Array.from(pending?.values() ?? [], ({ offer, origin }) => ({
        source: offer.source,
        origin: { ...origin },
        amount: savedData(owner, () => copy(offer.read())),
      }));
    },
    resume(items: readonly Outstanding[]) {
      for (const { source, origin, amount } of items) {
        const { read } = attempt(owner, () => hold(amount, copy));
        const value =
          identify || (typeof rule === "object" && rule.kind === "all")
            ? attempt(owner, read)
            : undefined;
        const key = identify && attempt(owner, () => identifyInput(value));
        if (key !== undefined && pending?.has(key))
          throw new Unsupported(owner, "conflicting pending submissions");
        submit({
          origin: { ...origin },
          offer: {
            to: owner,
            source,
            read,
            key,
            ...(typeof rule === "object" && rule.kind === "all"
              ? { dependencies: attempt(owner, () => rule.dependencies(value)) }
              : {}),
          },
        });
      }
    },
    submit,
    prepare(
      transfers: Applied[],
      check: () => void,
      calculated?: readonly unknown[],
    ) {
      if (!pending) return calculated ?? [];
      const values: unknown[] = [];
      for (const { offer, origin } of pending.values()) {
        check();
        const receipt = distribute(
          offer,
          origin,
          (ref, value) => values.push(selected(ref, value)),
          check,
        );
        if (receipt) transfers.push(receipt);
      }
      return calculated ? values.concat(calculated) : values;
    },
    consume() {
      pending = undefined;
    },
  };
}

// Admission paired each quantity with this receiver. Keep each attempt's
// working copies separate from the pending input and accepted report.
export function reduction<Q, R>(receiver: Pick<Receiver<Q, R>, "receive">) {
  const receive = receiver.receive;
  return (values: readonly unknown[]) => {
    if (!values.length) return undefined;
    return Reflect.apply(receive, receiver, [values as [Q, ...Q[]]]);
  };
}
