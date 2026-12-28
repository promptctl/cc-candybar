import {
  createWorld,
  accepted,
  current,
  Events,
  tick,
  type Interval,
  type Outcome,
  type Participant,
  type Need,
} from "@promptctl/candymotion";

const ms = 1_000_000n;
const cell = (initial: number) => ({ id: Symbol(), initial });
function value<T>(outcome: Outcome<T>) {
  if (!outcome.accepted) throw Error(outcome.cause);
  if (outcome.observationError) throw outcome.observationError;
  return outcome.result;
}
function equal(actual: unknown, expected: unknown) {
  if (actual !== expected)
    throw Error("expected " + String(expected) + " received " + String(actual));
}
const advance = { kind: "advance", cause: "moving" } as const;
const change = {
  kind: "change",
  input: "drive",
  cause: "drive changed",
} as const;
const due = (at: number) => ({
  kind: "at" as const,
  tick: tick(at),
  cause: "emit",
});
const fired = new Events((n: number) => n);
type Motor = Participant<symbol, number, { drive: number }, readonly [number]>;
function alarm(at: number, trace: Interval[]): Motor {
  return {
    id: Symbol(),
    initial: 0,
    initialNeeds: [change, due(at)],
    evolution(n, { drive }, interval) {
      trace.push(interval);
      const trigger = interval.kind === "deadline";
      return {
        kind: "advance",
        next: n + 1,
        output: [drive + n + 1],
        needs: trigger ? [change] : [change, due(at)],
        events: trigger ? [{ event: fired.of(n + 1), offsetNs: 0n }] : [],
      };
    },
  };
}

// A host retains only its own timer. Even a callback for a cancelled
// request can supply elapsed time, never a stored operation.
function host() {
  const lab = createWorld(Symbol());
  const requests: bigint[] = [];
  let pending: bigint | undefined;
  let cancellations = 0;
  function refresh() {
    const delay = lab.wake?.delayNs;
    if (pending === delay) return;
    if (pending !== undefined) cancellations++;
    if (delay !== undefined) requests.push(delay);
    pending = delay;
  }
  function elapsed(
    duration: bigint,
    update?: Parameters<typeof lab.elapse>[1],
  ) {
    value(lab.elapse(duration, update));
    refresh();
  }
  return {
    lab,
    requests,
    elapsed,
    refresh,
    get cancellations() {
      return cancellations;
    },
    get pending() {
      return pending;
    },
  };
}
for (const cancel of [false, true]) {
  const h = host(),
    w = h.lab;
  const calls: Interval[] = [];
  const { early, late, drive, result } = value(
    w.edit((d) => {
      const drive = d.install(cell(0)),
        result = d.install(cell(0));
      const early = d.evolve(alarm(2, calls), { drive: accepted(drive) }, [
        d.install(cell(0)),
      ]);
      const late = d.evolve(alarm(4, calls), { drive: accepted(drive) }, [
        result,
      ]);
      if (cancel) d.withdrawAt(Symbol(), tick(4), late, "cancel");
      return { early, late, drive, result };
    }),
  );
  const cursor = value(w.observer.occurrences(fired, [late]));
  h.refresh();
  equal(h.pending, 20n * ms);
  value(w.withdraw(early));
  h.refresh();
  equal(h.cancellations, 1);
  equal(h.pending, 40n * ms);
  h.elapsed(15n * ms, { paused: true });
  equal(h.pending, undefined);
  h.elapsed(1000n * ms);
  h.elapsed(0n, { paused: false, rate: { numerator: 1n, denominator: 2n } });
  equal(h.pending, 50n * ms);
  h.elapsed(30n * ms);
  equal(h.pending, 20n * ms);
  equal(calls.length, 0);
  h.elapsed(20n * ms);
  equal(h.pending, undefined);
  const events = cursor.take();
  equal(events.length, 1);
  equal(events[0]?.kind, cancel ? "retired" : "event");
  equal(calls.length, cancel ? 0 : 1);
  if (!cancel) {
    equal(calls[0]?.stepNs, 0n);
    equal(calls[0]?.from.value, 4);
    equal(calls[0]?.to.value, 4);
    value(w.withdraw(late));
    equal(cursor.take()[0]?.kind, "retired");
  }
  equal(value(w.read(result)), cancel ? 0 : 1);
  const scheduled = h.requests.length;
  h.elapsed(0n);
  h.elapsed(900n * ms);
  value(w.set(drive, 2));
  h.refresh();
  equal(h.requests.length, scheduled);
  equal(cursor.take().length, 0);
  equal(value(w.read(result)), cancel ? 0 : 1);
}

const h = host(),
  w = h.lab;
const triggered: Interval[] = [];
const s = value(
  w.edit((d) => {
    const drive = d.install(cell(0)),
      result = d.install(cell(0));
    const worker = d.evolve(alarm(60, triggered), { drive: accepted(drive) }, [
      result,
    ]);
    return { drive, result, worker };
  }),
);
h.refresh();
equal(h.pending, 600n * ms);
value(w.set(s.drive, 2));
h.refresh();
equal(h.pending, 10n * ms);
h.elapsed(10n * ms);
equal(value(w.read(s.result)), 3);
equal(h.pending, 590n * ms);
h.elapsed(590n * ms);
equal(value(w.read(s.result)), 4);
equal(h.pending, undefined);
const count = h.requests.length;
const sample = (t: number) => 1 - t / 200;
equal(sample(100), 0.5);
value(w.set(s.drive, 2));
value(w.install(cell(8)));
h.refresh();
h.elapsed(3_600_000n * ms);
equal(h.requests.length, count);
equal(triggered.length, 2);
value(w.set(s.drive, 3));
h.refresh();
equal(h.pending, 10n * ms);

for (const inside of [false, true])
  for (const realtime of [false, true]) {
    const w = createWorld(Symbol()),
      steps: Interval[] = [],
      emissions: Interval[] = [];
    const body: Motor = {
      id: Symbol(),
      initial: 0,
      initialNeeds: [advance],
      evolution(x, { drive }, interval) {
        steps.push(interval);
        const moving = x + 1 < 10 || drive > 0;
        return {
          kind: "advance",
          next: x + 1,
          output: [x + 1],
          needs: moving ? [advance] : [change],
        };
      },
    };
    const { drive, x } = value(
      w.edit((d) => {
        const drive = d.install(cell(0)),
          x = d.install(cell(0));
        d.evolve(body, { drive: accepted(drive) }, [x]);
        if (inside)
          d.evolve(
            alarm(60, emissions),
            { drive: accepted(d.install(cell(0))) },
            [drive],
          );
        return { drive, x };
      }),
    );
    value(w.compute(10));
    equal(steps.length, 10);
    equal(w.wake?.tick.value, inside ? 60 : undefined);
    if (realtime) value(w.elapse(1000n * ms));
    else value(w.compute(100));
    equal(w.clock.tick.value, 110);
    equal(value(w.read(x)), inside ? 60 : 10);
    if (inside) {
      equal(emissions.length, 1);
      equal(emissions[0]?.to.value, 60);
    } else {
      value(w.set(drive, 1));
      value(w.compute());
    }
    equal(steps[10]?.from.value, inside ? 60 : 110);
    equal(steps[10]?.to.value, inside ? 61 : 111);
  }

// A queued edit precedes a response requested by the arriving interval.
const ordered = createWorld(Symbol());
const actions: number[] = [];
const signal = value(ordered.install(cell(0)));
const observation = value(ordered.install(cell(0)));
value(
  ordered.observer.watch([signal], (sample) => {
    if (sample.kind === "value") actions.push(sample.value[0]);
  }),
);
value(
  ordered.observer.watch([observation], (sample) => {
    if (sample.kind === "value" && sample.value[0] === 1)
      void ordered.respond((d) => {
        d.set(signal, 3);
        return {};
      });
  }),
);
value(
  ordered.edit((d) => {
    d.derive(Symbol(), observation, () => 1, {});
    d.setAt(Symbol(), tick(1), signal, 1, "first");
    d.setAt(Symbol(), tick(1), signal, 2, "second");
    return {};
  }),
);
value(ordered.compute());
equal(actions.join(), "0,1,2,3");
equal(ordered.wake, undefined);
const past = ordered.edit((d) => ({
  work: d.setAt(Symbol(), tick(0), signal, 5, "late"),
}));
equal(past.accepted, false);

// A changed current input propagates within the same interval. An unrelated
// input and constant upstream output are silent.
const moving = createWorld(Symbol());
const matches: number[] = [];
type Watcher = Participant<
  symbol,
  number,
  { drive: number; other: number },
  readonly [number]
>;
const watcher: Watcher = {
  id: Symbol(),
  initial: 0,
  initialNeeds: [change],
  evolution(n, { drive }) {
    matches.push(drive);
    return { kind: "advance", next: n + 1, output: [drive], needs: [change] };
  },
};
const source: Motor = {
  id: Symbol(),
  initial: 0,
  initialNeeds: [advance],
  evolution(n, { drive }) {
    return { kind: "advance", next: n + 1, output: [drive], needs: [advance] };
  },
};
const links = value(
  moving.edit((d) => {
    const speed = d.install(cell(0)),
      a = d.install(cell(0)),
      b = d.install(cell(0)),
      other = d.install(cell(0));
    d.evolve(watcher, { drive: current(a), other: accepted(other) }, [b]);
    const writer = d.evolve(source, { drive: accepted(speed) }, [a]);
    return { speed, a, b, other, writer };
  }),
);
value(moving.set(links.other, 9));
value(moving.compute(6));
equal(matches.length, 0);
value(moving.set(links.speed, 5));
value(moving.compute(3));
equal(matches.join(), "5");
equal(value(moving.read(links.b)), 5);

let refuse = true;
const retry = createWorld(Symbol());
const later: Motor = {
  id: Symbol(),
  initial: 0,
  initialNeeds: [due(2)],
  evolution(n, { drive }) {
    if (refuse) return { kind: "refuse", cause: "busy" };
    return {
      kind: "advance",
      next: n + 1,
      output: [n + 1],
      needs: drive ? [due(2)] : [],
    };
  },
};
const task = value(
  retry.edit((d) => {
    const drive = d.install(cell(1)),
      n = d.install(cell(0));
    d.evolve(later, { drive: accepted(drive) }, [n]);
    return { drive, n };
  }),
);
equal(retry.elapse(50n * ms).accepted, false);
equal(retry.clock.tick.value, 2);
equal(retry.wake?.delayNs, 0n);
refuse = false;
const immediate = retry.elapse(0n);
if (immediate.accepted || immediate.requirement !== "future tick")
  throw Error("immediate loop");
equal(value(retry.read(task.n)), 0);
value(retry.set(task.drive, 0));
value(retry.elapse(0n));
equal(retry.clock.tick.value, 5);
equal(value(retry.read(task.n)), 1);
equal(retry.wake, undefined);

function controls() {
  // @ts-expect-error The deadline must give an instant.
  const missing: Need<"drive"> = { kind: "at", cause: "when" };
  const wrong: Need<"drive"> = {
    kind: "change",
    // @ts-expect-error An input wait must select an existing input.
    input: "wrong",
    cause: "other",
  };
  ordered.edit((d) => {
    // @ts-expect-error Only a number can be submitted to this destination.
    d.setAt(Symbol(), tick(2), signal, "str", "wrong");
    return {};
  });
}

class First {
  get kind() {
    return "advance" as const;
  }
  get cause() {
    return "run once";
  }
}
const once = createWorld(Symbol());
const stopped = value(
  once.edit((d) => {
    const drive = d.install(cell(0));
    const finished = d.evolve(
      { ...later, initialNeeds: [new First()] },
      { drive: accepted(drive) },
      [d.install(cell(0))],
      {
        providers: [
          {
            name: "sink",
            prepare(retain) {
              retain(() => {
                throw Error("close failed");
              });
            },
          },
        ],
      },
    );
    const cancel = d.withdrawAt(Symbol(), tick(2), finished, "release");
    return { finished, cancel };
  }),
);
equal(once.wake?.tick.value, 1);
const closed = once.compute(5);
if (
  !closed.accepted ||
  closed.releaseError?.errors[0]?.message !== "close failed" ||
  once.read(stopped.finished).accepted ||
  once.wake
)
  throw Error("lost release on timed withdrawal");
const sameEdit = once.edit((d) => {
  d.setAt(Symbol(), tick(7), d.install(cell(0)), 1, "test local");
  return {};
});
value(sameEdit);
const removed = value(once.install(cell(0)));
equal(
  once.edit((d) => {
    d.withdrawAt(Symbol(), tick(6), removed, "later");
    d.withdraw(removed);
    return {};
  }).accepted,
  false,
);

// Replacing the set consumes the old deadline even when the change and
// the deadline would otherwise both run before the end of this call.
const rescheduled = createWorld(Symbol());
const firedAt: number[] = [];
const interrupt: Motor = {
  id: Symbol(),
  initial: 0,
  initialNeeds: [change, due(6)],
  evolution(n, { drive }, when) {
    firedAt.push(when.to.value);
    return {
      kind: "advance",
      next: n + 1,
      output: [drive],
      needs: n === 0 ? [due(9)] : [],
    };
  },
};
const command = value(
  rescheduled.edit((d) => {
    const drive = d.install(cell(0));
    d.evolve(interrupt, { drive: accepted(drive) }, [d.install(cell(0))]);
    return {
      raise: d.setAt(Symbol(), tick(2), drive, 1, "raise"),
      cancel: d.setAt(Symbol(), tick(5), drive, 2, "unused"),
    };
  }),
);
value(rescheduled.withdraw(command.cancel));
value(rescheduled.compute(10));
equal(firedAt.join(), "3,9");
equal(rescheduled.wake, undefined);
equal(rescheduled.read(command.raise).accepted, false);

const retired = createWorld(Symbol());
const owner = value(
  retired.edit((d) => {
    const source = d.install(cell(1));
    const removal = d.withdrawAt(Symbol(), tick(4), source, "stop");
    const extra = d.setAt(Symbol(), tick(6), source, 2, "old input");
    const deferred = d.withdrawAt(Symbol(), tick(8), removal, "cancel stop");
    return { source, removal, extra, deferred };
  }),
);
const replacement = value(retired.replace(owner.source, cell(7)));
for (const ref of [owner.removal, owner.extra, owner.deferred])
  equal(retired.read(ref).accepted, false);
equal(retired.wake, undefined);
value(retired.compute(10));
equal(value(retired.read(replacement)), 7);

for (const dispose of [false, true]) {
  const repair = createWorld(Symbol());
  const { signal, bound, arrival } = value(
    repair.edit((d) => {
      const signal = d.install(cell(0)),
        arrival = d.install(cell(0)),
        held = d.install(cell(5));
      const bound = d.bind(Symbol(), ({ n }: { n: number }) => n, { n: held });
      d.derive(Symbol(), arrival, () => 1, {});
      d.withdrawAt(Symbol(), tick(1), held, "stop");
      d.setAt(Symbol(), tick(1), signal, 2, "queued");
      return { signal, bound, arrival };
    }),
  );
  const values: number[] = [];
  const pending: Array<Promise<Outcome<unknown>>> = [];
  const stop = value(
    repair.observer.watch([arrival], (s) => {
      if (s.kind === "value" && s.value[0] === 1)
        pending.push(
          repair.respond((d) => {
            d.set(signal, 3);
            return {};
          }),
        );
    }),
  );
  value(
    repair.observer.watch([signal], (s) => {
      if (s.kind === "value") values.push(s.value[0]);
    }),
  );
  const refused = repair.compute(2);
  if (refused.accepted || refused.cause !== "missing endpoint")
    throw Error("lost veto");
  equal(values.join(), "0");
  stop();
  if (dispose) value(repair.dispose());
  else {
    value(repair.withdraw(bound));
    equal(values.join(), "0");
    value(repair.compute(0));
    equal(values.join(), "0,2,3");
  }
  equal(pending.length, 1);
  equal((await pending[0])?.accepted, !dispose);
}
