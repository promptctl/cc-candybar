import assert from "node:assert/strict";

/** @typedef {typeof import("../src/index.js")} Motion */

let measurement;
function allocated(collection, items) {
  if (measurement) {
    measurement.collections++;
    if (items) measurement.copied += collection.size;
  }
}

// Keep the native constructors and their statics intact outside this process.
globalThis.Map = class extends Map {
  constructor(items) {
    super(items);
    allocated(this, items);
  }
};
globalThis.Set = class extends Set {
  constructor(items) {
    super(items);
    allocated(this, items);
  }
};
function instrument(prototype) {
  const base = Object.getPrototypeOf(prototype);
  // Polling a ready queue never visits an entry.
  Object.defineProperty(prototype, "size", {
    get() {
      if (measurement) measurement.sizeReads++;
      return Reflect.get(base, "size", this);
    },
  });
  prototype.forEach = function (fn, receiver) {
    return base.forEach.call(this, (...args) => {
      if (measurement) measurement.visits++;
      fn.apply(receiver, args);
    });
  };
  for (const key of ["get", "set", "add", "has", "delete"]) {
    if (base[key])
      prototype[key] = function (...args) {
        if (measurement) measurement.operations++;
        return base[key].apply(this, args);
      };
  }
  for (const key of ["keys", "values", "entries", Symbol.iterator]) {
    prototype[key] = function* (...args) {
      for (const value of base[key].apply(this, args)) {
        if (measurement) measurement.visits++;
        yield value;
      }
    };
  }
}
instrument(Map.prototype);
instrument(Set.prototype);
/** @template T @param {() => T} fn */
function measured(fn) {
  measurement = {
    visits: 0,
    sizeReads: 0,
    operations: 0,
    copied: 0,
    collections: 0,
    captures: 0,
    acquired: 0,
    rules: 0,
    calculations: 0,
    copies: 0,
    reductions: 0,
    calls: 0,
    selections: 0,
    evaluations: 0,
  };
  try {
    return { result: fn(), cost: measurement };
  } finally {
    measurement = undefined;
  }
}
function measure(fn) {
  return measured(fn).cost;
}
/**
 * @template T
 * @param {import("../src/index.js").Outcome<T>} outcome
 */
function ok(outcome) {
  if (!outcome.accepted) throw Error(outcome.cause);
  return outcome.result;
}
/** @returns {import("../src/index.js").Location<number>} */
function location() {
  if (measurement) measurement.acquired++;
  let held = 3;
  return {
    read() {
      if (measurement) measurement.captures++;
      return held;
    },
    prepare(value) {
      return {
        read() {
          if (measurement) measurement.captures++;
          return value;
        },
        publish() {
          held = value;
        },
      };
    },
    retire() {},
  };
}
/** @param {number} n */
function twice(n) {
  if (measurement) measurement.calculations++;
  return n * 2;
}
/** @param {Motion} motion */
function exercise(size, motion) {
  const world = motion.createWorld(Symbol());
  const point = () => ok(world.admit(location));
  /** @type {import("../src/index.js").Requirement<"pin", number>} */
  const rule = {
    role: "pin",
    accepts(x) {
      if (measurement) measurement.rules++;
      return x > 0;
    },
  };
  const link = (pin) => ok(world.connect([rule], { pin }));
  const unrelated = new Map();
  for (let i = 0; i < size; i++) {
    const width = point();
    unrelated.set(width, link(width));
    ok(world.bind(twice, ["width"], { width }, (v) => v));
  }
  const width = point(),
    label = point();
  const query = ok(world.bind(twice, ["width"], { width, label }, (n) => n));
  const evaluate = measure(() => assert.equal(ok(world.evaluate(query)), 6));
  assert.equal(evaluate.captures, 1);
  assert.equal(evaluate.calculations, 1);
  assert.equal(evaluate.copied, 0);
  const extra = ok(world.bind(twice, ["width"], { width }, (n) => n));
  const pair = measure(() => {
    ok(world.evaluate(query));
    ok(world.evaluate(extra));
  });
  assert.equal(pair.captures, 2);
  assert.equal(pair.calculations, 2);
  const a = point(),
    b = point();
  const set = measure(() => ok(world.set(a, 5)));
  const release = measure(() => ok(world.withdraw(b)));
  const attached = link(a);
  const plus = measure(() => ok(world.set(a, 7)));
  const group = measure(() =>
    ok(
      world.edit((d) => {
        d.withdraw(a);
        d.withdraw(attached);
      }),
    ),
  );
  const control = measure(() => new Map(unrelated));
  assert.equal(control.visits, size);
  assert.equal(control.copied, size);
  assert.equal(control.collections, 1);
  const polls = measure(() => {
    for (let i = 0; i < size; i++) void unrelated.size;
  });
  assert.equal(polls.sizeReads, size);
  assert.equal(polls.visits, 0);
  assert.equal(measure(point).acquired, 1);
  assert.equal(set.rules, 0);
  assert.equal(plus.rules, 1);
  assert.equal(plus.captures, 1);
  return { set, release, plus, group, evaluate, pair };
}
/** @param {Motion} motion */
function reassign(readers, motion) {
  const world = motion.createWorld(Symbol());
  const seat = ok(world.slot({ id: Symbol(), initial: 1 }));
  for (let i = 0; i < readers; i++) ok(world.connect(["seat"], { seat }));
  const rule = motion.claim("seat");
  const other = ok(world.admit(location));
  const old = ok(world.connect([rule, "piece"], { seat, piece: other }));
  const lookup = measure(() => {
    const found = ok(world.claimAt(seat));
    assert.equal(found?.owner, old);
    assert.equal(found?.endpoints[1]?.endpoint, other);
  });
  assert.equal(lookup.captures, 0);
  assert.equal(lookup.visits, 0);
  const swap = measure(() =>
    ok(
      world.edit((d) => {
        d.withdraw(old);
        d.connect([rule], { seat });
      }),
    ),
  );
  return { lookup, swap };
}

/** @param {Motion} motion */
function active(size, nested, motion) {
  const world = motion.createWorld(Symbol());
  const value = () => ok(world.install({ id: Symbol(), initial: 3 }));
  const other = value();
  const source = value();
  ok(
    world.edit((d) => {
      for (let i = 0; i < size; i++) {
        const target = d.install({ id: Symbol(), initial: 0 });
        d.derive(
          target,
          /** @param {number} n */ (n) => {
            if (i === 0 && nested) ok(world.set(other, 99));
            if (measurement) measurement.calculations++;
            return n + 1;
          },
          ["source"],
          { source: motion.accepted(source) },
          (n) => n,
        );
      }
    }),
  );
  const costs = measure(() => ok(world.calculate()));
  assert.equal(costs.calculations, size);
  assert.equal(ok(world.read(other)), nested ? 99 : 3);
  return costs;
}

/** @param {Motion} motion */
function incremental(size, motion) {
  const world = motion.createWorld(Symbol());
  const source = ok(world.admit(location));
  const input = motion.accepted(source);
  const first = ok(world.install({ id: Symbol(), initial: 0 }));
  const second = ok(world.install({ id: Symbol(), initial: 0 }));
  const copied = world.edit((d) => {
    d.derive(first, twice, [0], [structuredClone(input)], (n) => n);
  });
  assert.ok(!copied.accepted && copied.cause === "inactive endpoint");
  assert.equal(copied.role, 0);
  ok(
    world.edit((d) => {
      d.derive(first, twice, [0], [input], (n) => n);
      for (let i = 0; i < size; i++) {
        const target = d.install({ id: Symbol(), initial: 0 });
        const other = d.admit(location);
        d.derive(target, twice, [0], [motion.accepted(other)], (n) => n);
      }
    }),
  );
  function round(expected) {
    assert.equal(world.needsCalculation, expected !== 0);
    const cost = measure(() => ok(world.calculate()));
    assert.equal(cost.calculations, expected);
    assert.equal(cost.captures, expected);
    assert.equal(world.needsCalculation, false);
    return cost;
  }
  const edit = (n) => measure(() => ok(world.set(source, n)));
  const ready = edit(4);
  round(size + 1);
  assert.equal(ok(world.read(first)), 8);
  const idle = round(0);
  const settled = edit(5);
  const one = round(1);
  assert.equal(ok(world.read(first)), 10);

  // Rebuilding the order is a distinct cost from using the installed graph.
  const topology = measure(() =>
    ok(
      world.edit((d) => {
        d.derive(second, twice, [0], [input], (n) => n);
      }),
    ),
  );
  assert.equal(topology.calculations, 0);
  const added = round(1);
  assert.equal(ok(world.read(second)), 10);
  const shared = edit(6);
  const both = round(2);
  assert.equal(ok(world.read(first)), 12);
  assert.equal(ok(world.read(second)), 12);
  return { ready, idle, settled, one, added, shared, both };
}

/** @param {Motion} motion */
function advance(size, motion) {
  const world = motion.createTimedWorld(Symbol(), {
    unit: "simulation ms",
    value: 10,
  });
  const destination = () => ok(world.admit(location));
  const input = motion.accepted(destination());
  const target = destination();
  /** @type {import("../src/index.js").Evolution<number,number,readonly [number]>} */
  const integrator = {
    initial: 0,
    evolve(previous, value) {
      if (measurement) measurement.calculations++;
      const next = previous + value;
      return {
        next,
        output: [next],
        needs: next < 9 ? [{ kind: "advance", cause: "moving" }] : [],
      };
    },
  };
  const resting = Array.from({ length: size }, destination);
  ok(
    world.edit((d) => {
      d.evolve([target], integrator, [0], [input], (n) => n);
      for (const other of resting)
        d.evolve(
          [other],
          { ...integrator, initial: 6 },
          [0],
          [input],
          (n) => n,
        );
    }),
  );
  ok(world.time.advance(1));
  const active = measure(() => ok(world.time.advance(2)));
  assert.equal(active.calculations, 2);
  assert.equal(ok(world.read(target)), 9);
  const idle = measure(() => ok(world.time.advance(360000)));
  assert.equal(idle.calculations, 0);
  assert.equal(idle.visits, 0);
  assert.equal(idle.captures, 0);
  return { active, idle };
}

/** @param {Motion} motion */
function transfers(size, motion) {
  const world = motion.createTimedWorld(Symbol(), {
    unit: "simulation ms",
    value: 10,
  });
  /** @typedef {{ value: number }} Load */
  /** @param {Load} load */
  function copy(load) {
    if (measurement) measurement.copies++;
    return { ...load };
  }
  /** @type {import("../src/index.js").Receiver<Load, number>} */
  const receiver = {
    receive(batch) {
      if (measurement) measurement.reductions++;
      return batch.reduce((sum, load) => sum + load.value, 0);
    },
  };
  /** @type {import("../src/index.js").Evolution<number, number | undefined, readonly [number]>} */
  const body = {
    initial: 0,
    evolve(previous, total) {
      if (measurement) measurement.calls++;
      const next = previous + (total ?? 0);
      return { next, output: [next], needs: [] };
    },
  };
  const target = ok(world.admit(location));
  const [port, ...others] = ok(
    world.edit(
      (d) =>
        /** @type {const} */ ([
          d.receive([target], receiver, body),
          ...Array.from({ length: size }, () =>
            d.receive([d.admit(location)], receiver, body),
          ),
        ]),
    ),
  );
  /** @param {typeof others} ports */
  function contribute(ports) {
    ok(
      world.edit((d) => {
        for (const to of ports)
          d.contribute(
            to,
            { source: "wind", decide: () => "once" },
            /** @param {number} value */ (value) => ({ value: twice(value) }),
            [0],
            [motion.accepted(d.admit(location))],
            (n) => n,
            copy,
          );
      }),
    );
  }
  contribute(others);
  function submit() {
    const cost = measure(() =>
      ok(world.edit((d) => d.submit(port, "push", { value: 1 }, copy))),
    );
    assert.ok(cost.copies > 0);
    assert.equal(cost.calculations, 0);
    assert.equal(cost.calls, 0);
    assert.equal(cost.reductions, 0);
    return cost;
  }
  function interval(senders, receivers) {
    const cost = measure(() => {
      const step = world.time.advance(1);
      ok(step);
      assert.equal(step.transfers.length, senders + 1);
    });
    assert.equal(cost.calculations, senders);
    assert.equal(cost.captures, senders);
    assert.equal(cost.calls, receivers);
    assert.equal(cost.reductions, receivers);
    return cost;
  }
  // Ready senders owe real work on advance, never on submission.
  const ready = submit();
  interval(size, size + 1);
  const asleep = submit();
  // Only the sleeping receiver needs a new entry in the ready queue.
  assert.deepEqual(asleep, { ...ready, operations: ready.operations + 1 });
  const one = interval(0, 1);
  assert.equal(ok(world.read(target)), 2);
  const topology = measure(() => contribute([port]));
  assert.equal(topology.acquired, 1);
  assert.equal(topology.calculations, 0);
  const added = submit();
  const both = interval(1, 1);
  assert.ok(both.copies > one.copies);
  assert.equal(ok(world.read(target)), 9);
  const idle = measure(() => ok(world.time.advance(360000)));
  assert.equal(idle.visits, 0);
  assert.equal(idle.calculations, 0);
  assert.equal(idle.captures, 0);
  assert.equal(idle.calls, 0);
  assert.equal(idle.reductions, 0);
  assert.equal(idle.copies, 0);
  return { ready, asleep, one, added, both, idle };
}

/** @param {Motion} motion */
function observations(size, motion) {
  const world = motion.createTimedWorld(Symbol(), {
    unit: "simulation ms",
    value: 10,
  });
  const point = () => ok(world.admit(location));
  /** @param {ReturnType<typeof point>} subject */
  function watch(subject, samples) {
    const input = motion.accepted(subject, (n) => {
      if (measurement) measurement.selections++;
      return n;
    });
    return ok(
      world.watch(
        [input],
        (n) => {
          if (measurement) measurement.evaluations++;
          return n > 3;
        },
        (sample) => {
          if (measurement) measurement.calls++;
          samples.push(sample.result);
        },
      ),
    );
  }
  const unrelated = [];
  for (let i = 0; i < size; i++) watch(point(), unrelated);
  assert.deepEqual(unrelated, Array(size).fill(false));
  const width = point();
  const a = [],
    b = [];
  const first = watch(width, a);
  assert.deepEqual(a, [false]);
  function check(readers, run, calculations = 0) {
    const cost = measure(run);
    assert.equal(cost.calculations, calculations);
    assert.equal(cost.evaluations, readers);
    assert.equal(cost.calls, readers);
    if (readers) assert.ok(cost.captures > 0 && cost.selections > 0);
    return cost;
  }
  const one = check(1, () => ok(world.set(width, 5)));
  const equal = check(0, () => ok(world.set(width, 5)));
  const second = watch(width, b);
  assert.deepEqual(b, [true]);
  const both = check(2, () => ok(world.set(width, 3)));

  // A real interval owes one physical evaluation regardless of audience.
  const signal = ok(world.install({ id: Symbol(), initial: 5 }));
  /** @type {import("../src/index.js").Evolution<number, number, readonly [number]>} */
  const drive = {
    initial: 3,
    evolve(_, next) {
      if (measurement) measurement.calculations++;
      return { next, output: [next], needs: [] };
    },
  };
  ok(
    world.edit((d) => {
      d.evolve([width], drive, [0], [motion.accepted(signal)], (n) => n);
    }),
  );
  const step = () => ok(world.time.advance(1));
  const active = check(2, step, 1);
  const idle = check(0, () => ok(world.time.advance(360000)));
  assert.equal(idle.visits, 0);
  assert.equal(idle.captures, 0);
  assert.equal(idle.selections, 0);
  const cancel = check(0, () => first.unsubscribe());
  ok(world.set(signal, 3));
  const remaining = check(1, step, 1);
  const last = check(0, () => second.unsubscribe());
  ok(world.set(signal, 5));
  const detached = check(0, step, 1);
  assert.equal(detached.captures, 0);
  assert.equal(detached.selections, 0);
  assert.equal(detached.copied, 0);
  assert.equal(ok(world.read(width)), 5);
  assert.deepEqual(a, [false, true, false, true]);
  assert.deepEqual(b, [true, false, true, false]);
  assert.equal(unrelated.length, size);
  return {
    attached: { one, equal, both, active, idle, cancel, remaining, last },
    detached,
  };
}

/** @param {Motion} motion */
function continuation(size, motion) {
  const world = motion.createTimedWorld(Symbol(), {
    unit: "simulation ms",
    value: 10,
  });
  const version = "widths";
  /**
   * @param {import("../src/index.js").Additions<symbol>} d
   * @param {import("../src/index.js").InputAt<symbol, number>} input
   */
  function reader(d, input) {
    const output = d.install(
      { id: Symbol(), initial: { value: 0 } },
      {
        exact(sample) {
          if (measurement) measurement.copies++;
          return { ...sample };
        },
      },
    );
    const job = d.derive(
      motion.whole(output, (a, b) => a.value === b.value),
      (n) => ({ value: twice(n) }),
      [0],
      [input],
      (n) => n,
    );
    return /** @type {const} */ ([output, job]);
  }
  /** @param {import("../src/index.js").Additions<symbol>} d */
  function row(d) {
    const width = d.admit(() => ({
      ...location(),
      continuation: { exact: (n) => n },
    }));
    return /** @type {const} */ ([width, ...reader(d, motion.accepted(width))]);
  }
  const count = size + 1;
  const rows = Array.from({ length: count }, () =>
    ok(world.edit((d) => row(d))),
  );
  ok(world.calculate());
  const { result: ticket, cost: save } = measured(() =>
    ok(world.checkpoint({ guarantee: "exact", version })),
  );
  ok(world.dispose());
  const { result, cost: restore } = measured(() =>
    ok(
      motion.restore(ticket, Symbol(), version, (d, pair) => {
        const [first] = rows.map(([source, target, owner]) => {
          const [width, output, job] = row(d);
          pair(source, width);
          pair(target, output);
          pair(owner, job);
          return /** @type {const} */ ([width, output]);
        });
        assert.ok(first);
        return first;
      }),
    ),
  );
  assert.equal(save.captures, count);
  assert.equal(save.copies, count);
  assert.equal(restore.acquired, count);
  assert.equal(restore.copies, count);
  assert.equal(restore.captures, 0);
  assert.equal(save.calculations + restore.calculations, 0);

  const {
    world: branch,
    bindings: [width, output],
  } = result;
  assert.equal(branch.needsCalculation, false);
  assert.equal(ok(branch.read(output)).value, 6);
  const idle = measure(() => ok(branch.time.advance(1)));
  assert.deepEqual(
    measure(() => ok(branch.time.advance(360000))),
    idle,
  );
  assert.equal(
    idle.visits + idle.captures + idle.copies + idle.calculations,
    0,
  );
  function calculate(readers) {
    const cost = measure(() => ok(branch.calculate()));
    assert.equal(cost.calculations, readers);
    assert.equal(cost.captures, readers);
    assert.equal(cost.copies, readers);
    return cost;
  }
  const edit = measure(() => ok(branch.set(width, 4)));
  const one = calculate(1);
  assert.equal(ok(branch.read(output)).value, 8);

  // Isolate the cost of changing the graph from using its new reader.
  const {
    result: [extra],
    cost: topology,
  } = measured(() => ok(branch.edit((d) => reader(d, motion.accepted(width)))));
  assert.equal(topology.calculations, 0);
  const added = calculate(1);
  assert.equal(ok(branch.read(extra)).value, 8);
  const shared = measure(() => ok(branch.set(width, 5)));
  assert.equal(edit.calculations + shared.calculations, 0);
  const both = calculate(2);
  assert.equal(ok(branch.read(extra)).value, 10);
  assert.equal(ok(branch.read(output)).value, 10);
  ok(branch.dispose());
  return {
    save,
    restore,
    topology,
    local: { idle, edit, one, added, shared, both },
  };
}

/** @returns {import("../src/index.js").Tick} */
const tick = (value) => ({ unit: "simulation tick", value });

/** @param {Motion} motion */
function deadlines(size, motion, shared = false) {
  const world = motion.createTimedWorld(Symbol(), {
    unit: "simulation ms",
    value: 10,
  });
  const { time } = world;
  const width = ok(world.admit(location));
  const period = 600000;
  /** @returns {import("../src/index.js").Evolution<number, number, readonly [number], never, "width">} */
  const rule = (delay) => ({
    initial: 0,
    evolve(_, next, { end }) {
      if (measurement) measurement.calculations++;
      return {
        next,
        output: [next],
        needs: [
          { kind: "change", input: "width", cause: "resize" },
          { kind: "at", tick: tick(end.value + delay), cause: "refresh" },
        ],
      };
    },
  });
  /**
   * @param {import("../src/index.js").TimedEdit<symbol>} d
   * @param {import("../src/index.js").InputAt<symbol, number>} input
   */
  function reader(d, input, delay = period) {
    d.evolve(
      [d.admit(location)],
      rule(delay),
      ["width"],
      { width: input },
      (n) => n,
    );
  }
  /** @param {number} value */
  function increment(value) {
    if (measurement) measurement.calls++;
    return value + 1;
  }
  ok(
    world.edit((d) => {
      reader(d, motion.accepted(width));
      for (let i = 0; i < size; i++) {
        const other = d.admit(location);
        reader(d, motion.accepted(other), 2000000);
        d.at(tick(2000000 + i), "later", shared ? width : other, increment);
      }
    }),
  );
  function run(count, readers, sources = 0) {
    const cost = measure(() => ok(time.advance(count)));
    assert.equal(cost.calculations, readers);
    assert.equal(cost.calls, sources);
    return cost;
  }
  // An explicit snapshot lists all jobs. It must not read their storage,
  // run them or affect the cost of a subsequent local update.
  function inspect(readers, trigger) {
    const revision = world.revision;
    const cost = measure(() => {
      const { work, scheduled } = ok(world.inspect());
      assert.equal(work.length, size + readers);
      const local = work.filter((job) => job.inputs[0]?.endpoint === width);
      assert.equal(local.length, readers);
      assert.equal(local.find((job) => job.trigger)?.trigger?.kind, trigger);
      assert.equal(scheduled.length, size * 2 + 1);
    });
    assert.equal(world.revision, revision);
    assert.equal(cost.captures, 0);
    assert.equal(cost.calls, 0);
    assert.equal(cost.calculations, 0);
    return cost;
  }
  run(1, size + 1);
  const edit = measure(() => ok(world.set(width, 4)));
  assert.equal(edit.calculations, 0);
  const active = run(1, 1);
  inspect(1, undefined);
  assert.deepEqual(
    measure(() => ok(world.set(width, 5))),
    edit,
  );
  const single = inspect(1, "input");
  assert.deepEqual(run(1, 1), active);
  const schedule = (after) =>
    ok(
      world.edit(
        (d) =>
          /** @type {const} */ ([
            d.at(tick(time.tick.value + after), "resize", width, increment),
          ]),
      ),
    )[0];
  const source = schedule(10);
  assert.equal(time.wake?.delay.value, 100);
  const cancel = measure(() => ok(world.withdraw(source)));
  assert.equal(cancel.calls, 0);
  assert.equal(time.wake?.tick.value, time.tick.value + period);
  const idle = run(360000, 0);
  assert.equal(idle.visits, 0);
  assert.equal(idle.captures, 0);
  assert.deepEqual(run(1, 0), idle);

  const topology = measure(() =>
    ok(
      world.edit((d) => {
        reader(d, motion.accepted(width));
      }),
    ),
  );
  assert.equal(topology.acquired, 1);
  assert.equal(topology.calculations, 0);
  assert.ok(inspect(2, "installed").visits > single.visits);
  run(1, 1);
  const add = measure(() => schedule(180000));
  assert.equal(add.calls, 0);
  const quiet = run(360000, 2, 1);
  assert.equal(ok(world.read(width)), 6);
  // Keep one idle span on each side of the dispatch and shorten both.
  schedule(1);
  assert.deepEqual(run(3, 2, 1), quiet);
  assert.equal(ok(world.read(width)), 7);

  // One idle tick elapsed since both readers replaced their deadlines.
  assert.equal(time.wake?.tick.value, time.tick.value + period - 1);
  const due = run(period - 1, 0);
  assert.equal(due.captures, 0);
  assert.equal(time.wake?.tick.value, time.tick.value + 1);
  const refresh = run(1, 2);
  assert.equal(time.wake?.tick.value, time.tick.value + period);
  return { edit, active, cancel, idle, add, quiet, due, refresh };
}

/** @param {Motion} motion */
function alarms(size, motion) {
  const world = motion.createTimedWorld(Symbol(), {
    unit: "simulation ms",
    value: 10,
  });
  const { time } = world;
  const alarm = (at) =>
    ok(
      world.edit(
        (d) => /** @type {const} */ ([d.emitAt(tick(at), "contact", "tap")]),
      ),
    )[0];
  for (let i = 0; i < size; i++) ok(world.subscribe(alarm(1000000 + i)));
  const skip = alarm(1);
  const cancelled = ok(world.subscribe(skip));
  const add = measure(() => alarm(360002));
  const cancel = measure(() => ok(world.withdraw(skip)));
  assert.deepEqual(
    cancelled.read().map((e) => e.kind),
    ["retirement"],
  );
  assert.equal(time.wake?.tick.value, 360002);
  const idle = measure(() => ok(time.advance(360000)));
  assert.equal(idle.visits, 0);
  assert.deepEqual(
    measure(() => ok(time.advance(1))),
    idle,
  );

  /** @param {import("../src/index.js").Cursor<"tap">[]} readers */
  function dispatch(...readers) {
    // Reading a cursor is a separate consumer cost.
    const events = [];
    const cost = measure(() => {
      const report = time.advance(1);
      ok(report);
      events.push(...report.occurrences);
    });
    assert.equal(events.length, 1);
    let retirement;
    for (const reader of readers) {
      const records = reader.read();
      assert.equal(records.length, 2);
      assert.equal(records[0], events[0]);
      assert.equal(records[1]?.kind, "retirement");
      retirement ??= records[1];
      assert.equal(records[1], retirement);
    }
    return cost;
  }
  const none = dispatch();
  const one = dispatch(ok(world.subscribe(alarm(time.tick.value + 1))));
  const next = alarm(time.tick.value + 1);
  const two = dispatch(ok(world.subscribe(next)), ok(world.subscribe(next)));
  assert.ok(two.visits > one.visits && one.visits > none.visits);
  assert.equal(time.wake?.tick.value, size ? 1000000 : undefined);
  return { add, cancel, idle, none, one, two };
}

// The installed examples resolve against the archive. The repo checks this
// probe before the archive exists, using the same source types as Motion.
/**
 * @import {Assembly, Evolution, InputAt, Local, Point, Quantity, Receiver, Reference, Supply, Tick} from "../src/index.js"
 * @typedef {{at: Point<"world">, x: Quantity<"N">, y: Quantity<"N">}} Load
 * @typedef {{at: Point<"world">, projectedArea: Quantity<"m²">}} Surface
 * @typedef {{sample: (point: Point<"world">, time: Tick) => Quantity<"W/m²">}} Beam
 * @typedef {Load & {readonly sampledAt: number | undefined}} Exposure
 * @typedef {{tick: Local<Reference<symbol, Tick>>, load: Local<Reference<symbol, Exposure>>, force: InputAt<symbol, Exposure, "current">}} Light
 * @typedef {{exposure: (d: Assembly<symbol, true>, s: Surface, beam: Beam, at: Tick) => Light, sameExposure: (a: Exposure, b: Exposure) => boolean, light: Supply<Load>, deliver: (f: Load) => Load}} Pressure
 * @typedef {{receiver: Receiver<Load, number>, motion: Evolution<number, number | undefined, readonly [number, number]>}} Body
 * @typedef {{guidedBody: (initial: number) => Body, copyLoad: (f: Load) => Load}} Mechanics
 */

/** @param {Motion} motion @param {Pressure} pressure @param {Mechanics} mechanics @param {Beam} sunlight */
function illuminate(size, motion, pressure, mechanics, sunlight) {
  const world = motion.createTimedWorld(Symbol(), {
    unit: "simulation ms",
    value: 100,
  });
  const surface = /** @type {const} */ ({
    at: { frame: "world", x: 1, y: 2 },
    projectedArea: { unit: "m²", value: 5 },
  });
  /** @type {typeof sunlight} */
  const beam = {
    sample(at, time) {
      measurement.calculations++;
      // Hold intensity steady across two distinct exposures at ticks 4 and 5.
      return sunlight.sample(at, time.value > 4 ? tick(4) : time);
    },
  };
  /**
   * @param {Assembly<symbol, true>} d
   * @param {InputAt<symbol, Exposure, "current">} force
   */
  function attach(d, force) {
    const body = mechanics.guidedBody(0);
    const speed = d.install({ id: Symbol(), initial: 0 });
    const impulse = d.install({ id: Symbol(), initial: 0 });
    const port = d.receive(
      [speed, impulse],
      {
        ...body.receiver,
        receive(loads) {
          measurement.reductions += loads.length;
          return body.receiver.receive(loads);
        },
      },
      {
        ...body.motion,
        evolve(prior, input, interval) {
          measurement.evaluations++;
          return body.motion.evolve(prior, input, interval);
        },
      },
    );
    d.contribute(
      port,
      pressure.light,
      (load) => {
        measurement.calls++;
        return pressure.deliver(load);
      },
      [0],
      [force],
      (v) => v,
      (load) => {
        measurement.copies++;
        return mechanics.copyLoad(load);
      },
    );
    return /** @type {const} */ ([speed, impulse]);
  }
  const {
    result: [sample, load, speed, impulse],
    cost: install,
  } = measured(() =>
    ok(
      world.edit((d) => {
        function add() {
          const light = pressure.exposure(d, surface, beam, tick(0));
          return /** @type {const} */ ([
            light.tick,
            light.load,
            ...attach(d, light.force),
          ]);
        }
        const first = add();
        for (let i = 0; i < size; i++) add();
        return first;
      }),
    ),
  );
  function advance(ticks, samples, deliveries) {
    const { result, cost } = measured(() => world.time.advance(ticks));
    ok(result);
    assert.equal(cost.calculations, samples);
    assert.equal(cost.calls, deliveries);
    assert.equal(cost.evaluations, deliveries);
    assert.equal(cost.reductions, deliveries);
    assert.equal(result.transfers.length, deliveries);
    return cost;
  }
  const startup = advance(1, size + 1, size + 1);
  assert.equal(ok(world.read(impulse)), 2);
  const edit = measure(() => ok(world.set(sample, tick(2))));
  assert.equal(
    edit.calculations + edit.calls + edit.evaluations + edit.reductions,
    0,
  );
  const one = advance(1, 1, 1);
  assert.equal(ok(world.read(impulse)), 3);
  const input = motion.current(load, (f) => f, pressure.sameExposure);
  const {
    result: [otherSpeed, other],
    cost: topology,
  } = measured(() => ok(world.edit((d) => attach(d, input))));
  const added = advance(1, 0, 1);
  assert.equal(ok(world.read(other)), 3);
  assert.deepEqual(
    measure(() => ok(world.set(sample, tick(4)))),
    edit,
  );
  const both = advance(1, 1, 2);
  assert.equal(ok(world.read(impulse)), 4);
  assert.equal(ok(world.read(other)), 4);
  ok(world.set(sample, tick(5)));
  const steady = advance(1, 1, 2);
  assert.equal(ok(world.read(speed)), 2 + 3 + 4 + 4);
  assert.equal(ok(world.read(otherSpeed)), 3 + 4 + 4);
  const idle = advance(1, 0, 0);
  assert.deepEqual(advance(360000, 0, 0), idle);
  assert.equal(
    idle.visits +
      idle.operations +
      idle.copies +
      idle.copied +
      idle.collections,
    0,
  );
  ok(world.dispose());
  return {
    install,
    startup,
    topology,
    local: { edit, one, added, both, steady, idle },
  };
}

/** @param {Motion} motion @param {Pressure} pressure @param {Mechanics} mechanics @param {Beam} sunlight */
export function verifyVisits(motion, pressure, mechanics, sunlight) {
  const light = (size) =>
    illuminate(size, motion, pressure, mechanics, sunlight);
  const baseLight = light(0);
  for (const size of [32, 64])
    assert.deepEqual(light(size).local, baseLight.local);
  let previous = continuation(0, motion);
  for (const size of [32, 64]) {
    const next = continuation(size, motion);
    assert.ok(next.save.visits > previous.save.visits);
    assert.ok(next.restore.visits > previous.restore.visits);
    assert.deepEqual(next.local, previous.local);
    previous = next;
  }
  const extra = (size) =>
    active(size, true, motion).visits - active(size, false, motion).visits;
  assert.equal(
    extra(32),
    extra(64),
    "one nested change must not rescan every prefix",
  );
  for (const run of [
    exercise,
    reassign,
    incremental,
    advance,
    transfers,
    alarms,
    deadlines,
    (size, motion) => deadlines(size, motion, true),
  ]) {
    const base = run(0, motion);
    for (const size of [32, 64]) assert.deepEqual(run(size, motion), base);
  }
  // Once both local readers leave, an entirely empty index skips the lookup.
  const local = observations(0, motion);
  const shared = observations(32, motion);
  assert.deepEqual(shared.attached, local.attached);
  assert.deepEqual(observations(64, motion), shared);
}
