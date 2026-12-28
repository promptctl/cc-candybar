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
function ok(outcome) {
  if (!outcome.accepted) throw Error(outcome.cause);
  return outcome.result;
}
/** @param {Motion} motion */
function exercise(size, motion) {
  const world = motion.createWorld(Symbol());
  function point() {
    return ok(
      world.admit(() => {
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
      }),
    );
  }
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
    const p = point();
    unrelated.set(p, link(p));
  }
  const twice = (n) => {
    if (measurement) measurement.calculations++;
    return n * 2;
  };
  for (const width of unrelated.keys())
    ok(world.bind(twice, ["width"], { width }, (v) => v));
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
  const old = ok(world.connect([rule], { seat }));
  return measure(() =>
    ok(
      world.edit((d) => {
        d.withdraw(old);
        d.connect([rule], { seat });
      }),
    ),
  );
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
export function verifyVisits(motion) {
  const extra = (size) =>
    active(size, true, motion).visits - active(size, false, motion).visits;
  assert.equal(
    extra(32),
    extra(64),
    "one nested change must not rescan every prefix",
  );
  for (const run of [exercise, reassign]) {
    const base = run(0, motion);
    for (const size of [32, 64]) assert.deepEqual(run(size, motion), base);
  }
}
