import {
  accepted,
  current,
  createWorld,
  Events,
  tick,
  type Participant,
  type Trace,
  type Combine,
} from "@promptctl/candymotion";
import { host, value, equal } from "./host.js";
const cell = (initial: number) => ({ id: Symbol(), initial });
const ms = 1_000_000n;
const h = host(),
  w = h.lab,
  view = w.observer;
let evaluations = 0,
  sleeping = 0;
const advance = { kind: "advance", cause: "carriage moving" } as const;
const load = { kind: "change", input: "speed", cause: "load applied" } as const;
const motor: Participant<symbol, number, { speed: number }, readonly [number]> =
  {
    id: Symbol(),
    initial: 0,
    initialNeeds: [advance],
    evolution(x, { speed }) {
      evaluations++;
      const next = x + speed;
      return { kind: "advance", next, output: [next], needs: [advance] };
    },
  };
const sleeper: typeof motor = {
  ...motor,
  initialNeeds: [load],
  evolution(...args) {
    sleeping++;
    return motor.evolution(...args);
  },
};
const a = Symbol("anchor"),
  b = Symbol("anchor");
const unit = value(
  w.edit((d) => {
    const x = d.install(cell(0)),
      speed = d.install(cell(1)),
      off = d.install(cell(0));
    const drive = d.evolve(motor, { speed: accepted(speed) }, [x]);
    for (let i = 0; i < 100; i++)
      d.evolve(sleeper, { speed: accepted(off) }, [d.install(cell(0))]);
    const link = d.connect({
      id: Symbol(),
      endpoints: { [a]: x, [b]: off },
      requirements: {
        [a]: { accepts: () => true },
        [b]: { accepts: () => true },
      },
    });
    return { x, drive, link, off };
  }),
);
h.refresh();
equal(h.pending, 10n * ms);
h.elapsed(3599990n * ms);
const traces: Trace[] = [];
const stop = value(view.trace((t) => traces.push(t)));
equal(traces.length, 0);
const fired = h.requests.length;
h.elapsed(10n * ms);
const moving = view.inspect();
equal(moving.clock.tick.value, 360000);
equal(moving.revision, w.revision);
equal(evaluations, 360000);
equal(sleeping, 0);
equal(traces.length, 1);
equal(traces[0]?.evaluations[0]?.participant, unit.drive);
equal(traces[0]?.evaluations[0]?.reasons[0]?.cause, advance.cause);
equal(traces[0]?.changed[0]?.read(), 360000);
equal(traces[0]?.changed[0]?.target, unit.x);
equal(moving.ready.length, 1);
equal(moving.ready[0]?.participant, unit.drive);
equal(moving.ready[0]?.reasons[0]?.cause, advance.cause);
equal(moving.computations.length, 101);
equal(moving.members.includes(unit.x), true);
const links = moving.associations.filter(
  (item) => item.connection === unit.link,
);
equal(links.find((edge) => edge.role === a)?.target, unit.x);
equal(links.find((edge) => edge.role === b)?.target, unit.off);
equal(moving.waiting.length, 100);
equal(moving.waiting[0]?.target, unit.off);
equal(moving.waiting[0]?.cause, load.cause);
equal(moving.wake?.tick.value, 360001);
equal(moving.wake?.delayNs, h.pending);
equal(h.requests.length, fired + 1);
value(
  w.edit((d) => {
    d.withdraw(unit.drive, "drive disconnected");
    return {};
  }),
);
h.refresh();
equal(h.pending, undefined);
equal(h.cancellations, 1);
equal(traces[1]?.retirements[0]?.cause, "drive disconnected");
equal(traces[1]?.retirements[0]?.subject, unit.drive);
const quiet = view.inspect();
equal(quiet.ready.length, 0);
equal(quiet.members.includes(unit.x), true);
equal(quiet.members.includes(unit.drive), false);
h.elapsed(3600000n * ms);
const after = view.inspect();
equal(after.clock.tick.value, 720000);
equal(after.revision, quiet.revision);
equal(after.waiting.length, 100);
equal(after.wake, undefined);
equal(h.requests.length, fired + 1);
equal(evaluations, 360000);
equal(sleeping, 0);
equal(traces.length, 2);
stop();
value(w.dispose());

const lab = createWorld(Symbol());
const coverage = ({ width }: { width: number }) => 2 * width;
const pair = value(
  lab.edit((d) => {
    const width = d.install(cell(2)),
      prior = d.install(cell(0)),
      now = d.install(cell(0));
    const plus = d.derive(Symbol(), width, ({ x }: { x: number }) => x + 1, {
      x: accepted(width),
    });
    const first = d.derive(Symbol(), prior, coverage, {
      width: accepted(width),
    });
    const second = d.derive(Symbol(), now, coverage, { width: current(width) });
    return { width, prior, now, plus, first, second };
  }),
);
const captured: Trace[] = [];
const end = value(lab.observer.trace((trace) => captured.push(trace)));
value(lab.compute());
const at = captured[0]!;
const before = at.evaluations.find((row) => row.participant === pair.first)!;
const same = at.evaluations.find((row) => row.participant === pair.second)!;
const change = at.changed.find((item) => item.target === pair.now);
if (change?.kind !== "evaluation" || change.participant !== pair.second)
  throw Error("unattributed coverage");
equal(at.revision, lab.revision);
equal(before.inputs[0]?.target, pair.width);
equal(before.inputs[0]?.timing, "accepted");
equal(same.inputs[0]?.timing, "current");
value(lab.compute());
equal(
  captured[1]?.evaluations.find((row) => row.participant === pair.second)
    ?.reasons[0]?.cause,
  "input changed",
);
value(lab.set(pair.now, 80));
equal(captured[2]?.changed[0]?.kind, "input");
value(lab.set(pair.now, 80));
equal(captured[3]?.changed.length, 0);
equal(
  lab.edit((d) => {
    d.set(pair.now, 9);
    d.set(pair.now, 10);
    return {};
  }).accepted,
  false,
);
equal(captured.length, 4);
end();
value(lab.dispose());
equal(before.inputs[0]?.read(), 2);
equal(before.outputs[0]?.read(), 4);
equal(same.inputs[0]?.read(), 3);
equal(same.outputs[0]?.read(), 6);

const source = createWorld(Symbol());
const event = new Events((n: number) => n);
const pulse: typeof motor = {
  id: Symbol(),
  initial: 0,
  initialNeeds: [{ kind: "at", tick: tick(8), cause: "pulse" }],
  evolution(n, { speed }) {
    return {
      kind: "advance",
      next: n + 1,
      output: [speed],
      needs: [],
      events: [{ event: event.of(speed), offsetNs: 0n }],
    };
  },
};
const parts = value(
  source.edit((d) => {
    const speed = d.install(cell(0)),
      x = d.install(cell(0));
    const alarm = d.evolve(pulse, { speed: accepted(speed) }, [x]);
    const command = d.setAt(Symbol(), tick(5), speed, 3, "provide load");
    return { alarm, x, command };
  }),
);
const facts = value(source.observer.occurrences(event, [parts.alarm]));
value(source.elapse(0n, { paused: true }));
const paused = source.observer.inspect();
equal(paused.scheduled[0]?.owner, parts.command);
equal(paused.scheduled[1]?.cause, "pulse");
equal(paused.wake, undefined);
value(source.elapse(0n, { paused: false }));
equal(source.observer.inspect().wake?.tick.value, 5);
const emitted: Trace[] = [];
value(
  source.observer.trace((t) => {
    emitted.push(t);
    if (t.origin.kind === "deadline")
      void source.respond((d) => {
        d.set(parts.x, 4);
        return {};
      });
  }),
);
value(source.compute(8));
equal(emitted[0]?.origin.kind, "set");
const trigger = emitted[1]!;
equal(trigger.origin.kind, "deadline");
equal(trigger.evaluations[0]?.reasons[0]?.cause, "pulse");
equal(trigger.changed[0]?.read(), 3);
equal(emitted[2]?.revision, trigger.revision + 1);
const response = emitted[2]?.origin;
if (response?.kind !== "response" || response.revision !== trigger.revision)
  throw Error("lost observed cause");
equal(emitted[2]?.changed[0]?.read(), 4);
const signal = facts.take()[0];
if (
  signal?.kind !== "event" ||
  signal.identity !== trigger.occurrences[0]?.identity ||
  signal.producer !== parts.alarm
)
  throw Error("unrelated occurrence");

const add: Combine<number, "kg"> = (prior, changes) => {
  const total = changes.reduce((n, item) => n + item.amount.value, prior);
  return total
    ? { kind: "keep", value: total }
    : { kind: "retire", cause: "absorbed" };
};
const { sender, receiver } = value(
  source.edit((d) => ({
    sender: d.receiver(cell(1), add),
    receiver: d.receiver(cell(2), add),
  })),
);
value(
  source.edit((d) => {
    d.transfer({ amount: { unit: "kg", value: 1 } }, sender, receiver);
    return {};
  }),
);
const transfer = emitted.at(-1)!;
const movement = transfer.accounting[0];
if (
  movement?.kind !== "transfer" ||
  movement.from !== sender ||
  movement.to !== receiver ||
  movement.revision !== transfer.revision
)
  throw Error("lost transfer");
equal(transfer.changed[0]?.kind, "contribution");
equal(transfer.changed[0]?.read(), 3);
equal(transfer.retirements[0]?.subject, sender);
equal(transfer.retirements[0]?.cause, "absorbed");

// Contributions can change a receiver in the same edit that installs it.
const installed = value(
  source.edit((d) => {
    const batch = d.receiver(cell(0), add);
    d.external({ amount: { value: 2, unit: "kg" } }, batch, {
      kind: "source",
      cause: "new material",
    });
    return { batch };
  }),
);
const fresh = emitted.at(-1)!;
equal(fresh.added[0], installed.batch);
equal(fresh.changed[0]?.target, installed.batch);
equal(fresh.changed[0]?.kind, "contribution");
equal(fresh.changed[0]?.read(), 2);

const joined = createWorld(Symbol());
const sum = value(
  joined.edit((d) => {
    const left = d.install(cell(0)),
      right = d.install(cell(0)),
      total = d.install(cell(0));
    const add = d.derive(
      Symbol(),
      total,
      ([a, b]: readonly [number, number]) => a + b,
      [accepted(left), accepted(right)],
    );
    return { left, right, total, add };
  }),
);
value(joined.compute());
value(joined.set(sum.left, 2));
value(joined.set(sum.right, 1));
value(joined.set(sum.left, 3));
const demand = joined.observer.inspect().ready;
equal(demand.length, 1);
equal(demand[0]?.reasons.length, 2);
const log: Trace[] = [];
value(joined.observer.trace((t) => log.push(t)));
value(joined.compute());
const causes = log[0]?.evaluations[0]?.reasons ?? [];
equal(causes.length, 2);
for (const target of [sum.left, sum.right])
  equal(
    causes.some(
      (reason) => reason.kind === "change" && reason.target === target,
    ),
    true,
  );
equal(value(joined.read(sum.total)), 4);
equal(joined.observer.inspect().ready.length, 0);

const limit = createWorld(Symbol(), { stepNs: 1n });
const last = tick(Number.MAX_SAFE_INTEGER);
value(limit.compute(last.value - 1));
value(limit.elapse(0n, { rate: { numerator: 2n, denominator: 1n } }));
const final = value(
  limit.edit((d) => {
    const x = d.install(cell(0));
    const change = d.setAt(Symbol(), last, x, 7, "final sample");
    return { x, change };
  }),
);
const pending = limit.observer.inspect();
equal(pending.scheduled[0]?.owner, final.change);
equal(pending.wakeError, "delay exceeds tick range");
value(limit.compute());
equal(value(limit.read(final.x)), 7);

const repeated = createWorld(Symbol());
const input = value(repeated.install(cell(0)));
const aliases: Participant<
  symbol,
  number,
  Record<string, number>,
  readonly [number]
> = {
  id: Symbol(),
  initial: 0,
  initialNeeds: Array.from({ length: 100 }, (_, i) => ({
    kind: "change",
    input: String(i),
    cause: "role " + i,
  })),
  evolution(n) {
    return { kind: "advance", next: n + 1, output: [n + 1], needs: [] };
  },
};
value(
  repeated.edit((d) => {
    const slots = Object.fromEntries(
      Array.from({ length: 100 }, (_, i) => [i, accepted(input)]),
    );
    d.evolve(aliases, slots, [d.install(cell(0))]);
    return {};
  }),
);
value(repeated.set(input, 1));
equal(repeated.observer.inspect().ready[0]?.reasons.length, 100);
const terminal: Trace[] = [];
value(repeated.observer.trace((t) => terminal.push(t)));
value(repeated.dispose());
equal(terminal.length, 1);
equal(terminal[0]?.origin.kind, "dispose");
