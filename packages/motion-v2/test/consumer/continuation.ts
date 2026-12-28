import {
  createWorld,
  accepted,
  current,
  tick,
  Events,
  type Participant,
  type Provider,
  type Cursor,
  type Combine,
  type Outcome,
  type Reference,
  type Reading,
} from "@promptctl/candymotion";
import { equal, value } from "./host.js";

const original = Symbol(),
  branch = Symbol();
const id = Symbol("shared"),
  role = Symbol("slot");
const cell = (initial: number) => ({ id, initial });
const failures = new Events((sample: { at: number }) => ({ ...sample }));
const advance = { kind: "advance", cause: "moving" } as const;
const move: Participant<
  symbol,
  { seed: number; sum: number },
  { load: number },
  readonly [number]
> = {
  id,
  continuation: "exact",
  initial: { seed: 1, sum: 0 },
  capture: (prior) => ({ ...prior }),
  initialNeeds: [advance],
  evolution(state, { load }, time) {
    state.seed = (state.seed * 5 + 3) % 16;
    state.sum += load + state.seed;
    return {
      kind: "advance",
      next: state,
      output: [time.to.value === 1 ? 0 : state.sum],
      needs: [advance],
      events: [{ event: failures.of({ at: state.sum }), offsetNs: 1n }],
    };
  },
};
const release: Participant<symbol, number, {}, readonly [number]> = {
  id,
  continuation: "exact",
  initial: 0,
  initialNeeds: [{ kind: "at", tick: tick(5), cause: "open gate" }],
  evolution(n) {
    return { kind: "advance", next: n + 1, output: [n + 1], needs: [] };
  },
};
const w = createWorld(original);
const saved = value(
  w.edit((d) => {
    const load = d.install(cell(2)),
      sum = d.install(cell(0)),
      double = d.install(cell(0)),
      opened = d.install(cell(0));
    const motor = d.evolve(move, { load: accepted(load) }, [sum]);
    d.evolve(release, {}, [opened]);
    d.derive(id, double, ({ n }: { n: number }) => 2 * n, { n: current(sum) });
    const query = d.bind(id, ([n, m]: readonly [number, number]) => n + m, [
      sum,
      double,
    ]);
    const slot = d.install(cell(3), { capacity: 1 });
    const claim = d.connect({
      id,
      endpoints: { [role]: slot },
      requirements: { [role]: { accepts: (n) => n > 0, claim: true } },
    });
    const request = d.withdrawAt(id, tick(4), claim, "release");
    d.setAt(id, tick(2), load, 3, "earlier");
    d.setAt(id, tick(2), load, 5, "later");
    return { load, sum, double, opened, motor, query, slot, claim, request };
  }),
);
const unread = value(w.observer.occurrences(failures, [saved.motor]));
const { endpoint } = value(
  w.edit((d) => ({
    endpoint: d.bind(
      id,
      ({ hold }: { hold: Reading<typeof saved.claim> }) => hold[role],
      { hold: saved.claim },
    ),
  })),
);
const projected = value(
  value(w.checkpoint("exact", { endpoint, slot: saved.slot })).restore(branch),
);
const target = value(projected.world.evaluate(projected.bindings.endpoint));
equal(target, projected.bindings.slot);
value(projected.world.set(target, 8));
const hold = value(projected.world.read(projected.bindings.endpoint)).hold;
equal(value(projected.world.read(value(projected.world.read(hold))[role])), 8);
if (false) {
  // @ts-expect-error A live query in the saved branch returns its own endpoint.
  w.set(target, 3);
}
value(projected.world.dispose());
value(w.withdraw(endpoint));
const empty = value(w.observer.occurrences(failures, [saved.motor]));
const removed = value(w.install(cell(9)));
const final = value(w.observer.occurrences(failures, [removed]));
const other = value(w.observer.occurrences(failures, [removed]));
value(
  w.edit((d) => {
    d.emit(removed, failures.of({ at: 27 }));
    d.withdraw(removed, "lost");
    return {};
  }),
);
let callbacks = 0;
value(w.observer.trace(() => callbacks++));
value(w.elapse(0n, { rate: { numerator: 1n, denominator: 2n } }));
value(w.elapse(30_000_001n, { paused: true }));
equal(empty.take().length, 1);
equal(w.clock.tick.value, 1);
equal(w.clock.pendingNs.numerator, 10_000_001n);
equal(w.clock.pendingNs.denominator, 2n);
equal(value(w.read(saved.sum)), 0);
const selection = { ...saved, unread, alias: unread, empty, final, other };
const checkpoint = value(w.checkpoint("exact", selection));
const fork = value(checkpoint.restore(branch));
const copy = fork.world,
  r = fork.bindings;
equal(copy.clock.paused, true);
equal(copy.wake, undefined);
equal(copy.revision, w.revision);
equal(copy.clock.pendingNs.numerator, w.clock.pendingNs.numerator);
equal(copy.clock.pendingNs.denominator, 2n);
equal(r.unread, r.alias);
equal(r.empty.take().length, 0);
equal(r.load.id, r.slot.id);
equal(value(copy.read(r.load)), 2);
const rebound: Reference<typeof branch, symbol, number> = value(
  copy.read(r.claim),
)[role];
equal(rebound, r.slot);
equal(value(copy.read(r.query))[0], r.sum);
equal(
  copy.edit((d) => ({
    claim: d.connect({
      id,
      endpoints: { target: r.slot },
      requirements: { target: { accepts: () => true, claim: true } },
    }),
  })).accepted,
  false,
);
equal(copy.set(r.slot, 0).accepted, false);
const fresh = value(copy.observer.occurrences(failures, [r.motor]));
equal(fresh.take().length, 0);
const [old, last] = r.final.take();
if (
  old?.kind !== "event" ||
  last?.kind !== "retired" ||
  last.subject !== old.producer ||
  last === final.take()[1] ||
  last !== r.other.take()[1] ||
  last.cause !== "lost"
)
  throw Error("retired lifetime");
equal(copy.observer.inspect().members.includes(old.producer), false);
const initial = r.unread.take()[0],
  live = unread.take()[0];
if (
  initial?.kind !== "event" ||
  live?.kind !== "event" ||
  initial.identity !== live.identity ||
  initial.producer !== r.motor ||
  initial.value.at !== 10
)
  throw Error("unread fact");
initial.value.at = -1;
equal(live.value.at, 10);
function batch(cursor: Cursor<{ at: number }>) {
  return cursor
    .take()
    .map((event) => {
      if (event.kind !== "event") throw Error("early retirement");
      return [
        event.tick.value,
        event.revision,
        event.sequence,
        event.offsetNs,
        event.value.at,
      ].join("/");
    })
    .join();
}
value(copy.elapse(0n, { paused: false }));
value(w.elapse(0n, { paused: false }));
equal(w.wake?.delayNs, 9_999_999n);
equal(copy.wake?.delayNs, 9_999_999n);
equal(copy.wake?.tick.value, 2);
for (let step = 2; step <= 6; step++) {
  const before = callbacks;
  const delay = w.wake!.delayNs;
  value(copy.elapse(delay));
  equal(callbacks, before);
  value(w.elapse(delay));
  equal(copy.revision, w.revision);
  equal(copy.clock.tick.value, step);
  equal(copy.wake?.delayNs, w.wake?.delayNs);
  equal(value(copy.read(r.load)), 5);
  equal(value(copy.read(r.sum)), value(w.read(saved.sum)));
  equal(value(copy.read(r.double)), value(w.read(saved.double)));
  equal(value(copy.evaluate(r.query)), value(w.evaluate(saved.query)));
  equal(copy.read(r.claim).accepted, step < 4);
  equal(w.read(saved.claim).accepted, step < 4);
  equal(copy.read(r.request).accepted, step < 4);
  equal(value(copy.read(r.opened)), step < 5 ? 0 : 1);
  equal(batch(r.unread), batch(unread));
}
equal(fresh.take().length, 5);
const left = value(copy.replace(r.slot, cell(22)));
equal(value(copy.read(left)), 22);
equal(value(w.read(saved.slot)), 3);
value(w.dispose());
value(copy.dispose());

const again = value(checkpoint.restore(original));
const second = again.world,
  s = again.bindings;
equal(second.set(saved.slot, 99).accepted, false);
equal(second.withdraw(saved.claim).accepted, false);
equal(second.read(s.claim).accepted, true);
equal(value(second.read(s.slot)), 3);
equal(s.unread.take().length, 1);
value(second.elapse(0n, { paused: false }));
value(second.compute(5));
equal(value(second.read(s.load)), 5);
equal(second.read(s.claim).accepted, false);
const newClaim = value(
  second.edit((d) => ({
    claim: d.connect({
      id,
      endpoints: { slot: s.slot },
      requirements: { slot: { accepts: () => true, claim: true } },
    }),
  })),
);
equal(value(second.read(newClaim.claim)).slot, s.slot);
if (false) {
  // @ts-expect-error An original-world reference cannot address the new scope.
  copy.set(saved.slot, 9);
  const sample = { x: 3, y: 2, frame: original };
  // @ts-expect-error A sampled geometry value has no continuation.
  sample.restore(branch);
  // @ts-expect-error Exact continuation requires an explicit request.
  second.checkpoint({ slot: s.slot });
}

const incapable = createWorld(original);
const unsupported = value(
  incapable.edit((d) => ({
    solver: d.evolve({ ...release, continuation: undefined }, {}, [
      d.install(cell(0)),
    ]),
  })),
);
const denied = incapable.checkpoint("exact", {});
if (
  denied.accepted ||
  denied.target !== unsupported.solver ||
  denied.requirement !== "exact"
)
  throw Error("missing history not identified");
value(incapable.withdraw(unsupported.solver));
const unavailable = value(
  incapable.install(cell(1), { providers: [{ name: "opaque", prepare() {} }] }),
);
const blocked = incapable.checkpoint("exact", {});
if (
  blocked.accepted ||
  blocked.target !== unavailable ||
  !blocked.cause.includes("opaque")
)
  throw Error("no provider diagnostic");
value(incapable.withdraw(unavailable));
equal(incapable.checkpoint("exact", { unavailable }).accepted, false);
equal(incapable.checkpoint("exact", { foreign: s.slot }).accepted, false);
equal(incapable.checkpoint("exact", { unread }).accepted, false);
const listener = value(
  incapable.observer.occurrences(failures, [value(incapable.install(cell(9)))]),
);
listener.unsubscribe();
equal(incapable.checkpoint("exact", { listener }).accepted, false);

let fail = false;
const calls: string[] = [];
function resource(name: string): Provider {
  return {
    name,
    continuation: "exact",
    prepare(retain) {
      calls.push("+" + name);
      retain(() => calls.push("-" + name));
      if (fail && name === "B") return "no capacity";
      return undefined;
    },
  };
}
const managed = createWorld(Symbol());
const managedRef = value(
  managed.install(cell(0), { providers: [resource("A"), resource("B")] }),
);
const resume = value(managed.checkpoint("exact", {}));
fail = true;
const refused = resume.restore(Symbol());
if (
  refused.accepted ||
  refused.target !== managedRef ||
  refused.requirement !== "B"
)
  throw Error("unidentified failed preparation");
equal(calls.join(), "+A,+B,+A,+B,-B,-A");
fail = false;
const recovered = value(resume.restore(Symbol()));
value(managed.dispose());
equal(recovered.world.size, 1);
value(recovered.world.dispose());
equal(calls.join(), "+A,+B,+A,+B,-B,-A,+A,+B,-B,-A,-B,-A");

// A repairable request remains due now. Installing the original edit
// afresh would reject its formerly future tick or replay previous work.
const retry = createWorld(Symbol());
const waiting = value(
  retry.edit((d) => {
    const held = d.install(cell(5));
    const lock = d.bind(id, ({ n }: { n: number }) => n, { n: held });
    d.withdrawAt(id, tick(2), held, "done");
    return { held, lock };
  }),
);
equal(retry.elapse(35_000_000n).accepted, false);
const due = value(value(retry.checkpoint("exact", waiting)).restore(Symbol()));
equal(due.world.wake?.delayNs, 0n);
value(due.world.withdraw(due.bindings.lock));
value(due.world.elapse(0n));
equal(due.world.clock.tick.value, 3);
equal(due.world.clock.pendingNs.numerator, 5_000_000n);
equal(due.world.read(due.bindings.held).accepted, false);
equal(retry.read(waiting.held).accepted, true);

// Save only the newly invalidated input. A fresh installation would
// also run the other branch, and dropping the invalidation would run none.
const graph = createWorld(Symbol());
const roots = value(
  graph.edit((d) => {
    const x = d.install(cell(1)),
      y = d.install(cell(2)),
      a = d.install(cell(0)),
      b = d.install(cell(0)),
      out = d.install(cell(0));
    const double = ({ n }: { n: number }) => 2 * n;
    const join = d.derive(
      id,
      out,
      ([x, y]: readonly [number, number]) => x + y,
      [current(a), current(b)],
    );
    const first = d.derive(id, a, double, { n: accepted(x) });
    d.derive(id, b, double, { n: accepted(y) });
    return { x, y, a, b, out, first, join };
  }),
);
value(graph.compute());
value(graph.set(roots.x, 3));
const restored = value(value(graph.checkpoint("exact", roots)).restore(branch));
const why = restored.world.observer.inspect().ready;
equal(why.length, 1);
equal(why[0]?.participant, restored.bindings.first);
const reason = why[0]?.reasons[0];
if (reason?.kind !== "change" || reason.target !== restored.bindings.x)
  throw Error("old input in scheduler");
const ran: unknown[] = [];
value(
  restored.world.observer.trace((t) =>
    ran.push(...t.evaluations.map((row) => row.participant)),
  ),
);
value(restored.world.compute());
equal(ran.length, 2);
equal(ran[1], restored.bindings.join);
equal(value(restored.world.read(restored.bindings.out)), 10);
equal(value(graph.read(roots.out)), 6);
equal(restored.world.wake, undefined);

// A separately declared selection keeps the receiving capability and its
// unit in the new scope. Only the new branch accounts for this transfer.
const add: Combine<number, "kg"> = (prior, changes) => ({
  kind: "keep",
  value: changes.reduce((n, item) => n + item.amount.value, prior),
});
const stores = value(
  graph.edit((d) => ({
    from: d.receiver(cell(3), add),
    to: d.receiver(cell(2), add),
  })),
);
interface Stores {
  from: typeof stores.from;
  to: typeof stores.to;
}
const selectionOfStores: Stores = stores;
const stock = value(
  value(graph.checkpoint("exact", selectionOfStores)).restore(branch),
);
const { from, to } = stock.bindings;
value(
  stock.world.edit((d) => {
    if (false) {
      // @ts-expect-error The original unit survives restoration.
      d.transfer({ amount: { unit: "N", value: 1 } }, from, to);
    }
    d.transfer({ amount: { unit: "kg", value: 1 } }, from, to);
    return {};
  }),
);
equal(value(stock.world.read(from)), 2);
equal(value(stock.world.read(to)), 3);
equal(value(graph.read(stores.from)), 3);
equal(value(graph.read(stores.to)), 2);
