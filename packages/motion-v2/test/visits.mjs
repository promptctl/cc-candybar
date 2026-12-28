import { claim, createWorld } from "@promptctl/candymotion";
import assert from "node:assert/strict";

let measurement;
function instrument(Base) {
  class Collection extends Base {
    constructor(items) {
      super(items);
      if (measurement) {
        measurement.collections++;
        if (items) measurement.copied += this.size;
      }
    }
    forEach(fn, receiver) {
      return super.forEach((...args) => {
        if (measurement) measurement.visits++;
        fn.apply(receiver, args);
      });
    }
  }
  for (const key of ["get", "set", "add", "has", "delete"]) {
    if (Base.prototype[key])
      Collection.prototype[key] = function (...args) {
        if (measurement) measurement.operations++;
        return Base.prototype[key].apply(this, args);
      };
  }
  for (const key of ["keys", "values", "entries", Symbol.iterator]) {
    Collection.prototype[key] = function* (...args) {
      for (const value of Base.prototype[key].apply(this, args)) {
        if (measurement) measurement.visits++;
        yield value;
      }
    };
  }
  return Collection;
}
globalThis.Map = instrument(Map);
globalThis.Set = instrument(Set);
function measure(fn) {
  measurement = {
    visits: 0,
    operations: 0,
    copied: 0,
    collections: 0,
    captures: 0,
    acquired: 0,
    rules: 0,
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
function exercise(size) {
  const world = createWorld(Symbol());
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
  return { set, release, plus, group };
}
const base = exercise(0);
for (const size of [32, 64]) assert.deepEqual(exercise(size), base);

function reassign(readers) {
  const world = createWorld(Symbol());
  const seat = ok(world.slot({ id: Symbol(), initial: 1 }));
  for (let i = 0; i < readers; i++) ok(world.connect(["seat"], { seat }));
  const rule = claim("seat");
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
const single = reassign(0);
for (const size of [32, 64]) assert.deepEqual(reassign(size), single);
