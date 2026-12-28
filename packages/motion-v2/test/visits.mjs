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
function measure(fn) {
  measurement = {
    visits: 0,
    operations: 0,
    copied: 0,
    collections: 0,
    captures: 0,
    acquired: 0,
    rules: 0,
    calculations: 0,
  };
  try {
    fn();
    return measurement;
  } finally {
    measurement = undefined;
  }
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
export function verifyVisits(motion) {
  const extra = (size) =>
    active(size, true, motion).visits - active(size, false, motion).visits;
  assert.equal(
    extra(32),
    extra(64),
    "one nested change must not rescan every prefix",
  );
  for (const run of [exercise, reassign, incremental, advance]) {
    const base = run(0, motion);
    for (const size of [32, 64]) assert.deepEqual(run(size, motion), base);
  }
}
