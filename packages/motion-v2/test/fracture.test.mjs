import assert from "node:assert/strict";
import test from "node:test";
import {
  acceleratedFlight,
  ballistic,
  centredSites,
  createTimedWorld,
  discs,
  discFlights,
  dividePlate,
  emitter,
  polyline,
  pitchSites,
  Region,
  subtractRegions,
} from "@promptctl/candymotion";
// Use the source contract for type checking and the installed public entry
// point for execution. Both modules issue nominal identities.
const {
  assembly,
  fractureSites,
  loadRapier,
  onCarrier,
  separating,
  captureLoad,
} = /** @type {typeof import("../src/rapier.js")} */ (
  await import("@promptctl/candymotion/rapier")
);

/** @template {string} U @param {U} unit @param {number} value */
const q = (unit, value) => ({ unit, value });
/** @returns {import("../src/index.js").Point<"world">} */
const point = (x, y = 0) => ({ frame: "world", x, y });
/** @returns {import("../src/index.js").Velocity} */
const velocity = (xPerSecond = 0, yPerSecond = 0) => ({
  frame: "world",
  xPerSecond,
  yPerSecond,
});
const zero = q("m/s²", 0);
const law = ballistic({ frame: "world", x: zero, y: zero });
/** @template T @param {import("../src/index.js").Outcome<T>} outcome @returns {T} */
const take = (outcome) => {
  if (!outcome.accepted) throw Error(String(outcome.cause));
  return outcome.result;
};
/** @template T @param {T | undefined} value @returns {T} */
function present(value) {
  assert.ok(value !== undefined);
  return value;
}
const close = (a, b, tolerance = 2e-6) =>
  assert.ok(Math.abs(a - b) <= tolerance, `${a} != ${b}`);
const stock = Symbol("stock");
/** @returns {import("../src/index.js").Point<typeof stock>} */
const mark = (x, y) => ({ frame: stock, x, y });
const rect = (x, y, w, h) => [
  mark(x, y),
  mark(x + w, y),
  mark(x + w, y + h),
  mark(x, y + h),
];
/** @param {"world"} frame @param {import("../src/index.js").Point<"world">} a @param {import("../src/index.js").Point<"world">} b @param {1} [scale] */
const path = (frame, a, b, scale = 1) =>
  polyline(
    frame,
    [
      { id: Symbol(), at: a },
      { id: Symbol(), at: b },
    ],
    scale,
  );
const R = await loadRapier();

test("centred stations skip gaps and use the outgoing path at a join", () => {
  const a = path("world", point(0), point(1));
  const b = path("world", point(3), point(6));
  assert.deepEqual(
    Array.from(centredSites([a, b], 4), (s) => s.at.x),
    [0.5, 3.5, 4.5, 5.5],
  );
  assert.deepEqual(
    Array.from(centredSites([a, b], 2), (s) => s.at.x),
    [3, 5],
  );
  const reverse = [
    path("world", point(6), point(3)),
    path("world", point(1), point(0)),
  ];
  assert.deepEqual(
    Array.from(centredSites(reverse, 2), (s) => s.at.x),
    [5, 1],
  );
  assert.deepEqual(Array.from(centredSites([a], 0)), []);
  assert.throws(() => centredSites([a], -1), RangeError);
  assert.throws(() => centredSites([], 1), RangeError);
});

test("punched moving stock uses unique seams and actual side velocities", () => {
  const w = createTimedWorld(Symbol(), q("simulation ms", 10));
  const outer = new Region(stock, [rect(0, 0, 4, 2)]);
  const hole = new Region(stock, [rect(1.5, 0.75, 1, 0.5)]);
  const pane = present(subtractRegions(outer, hole)).region;
  const tile = Symbol();
  const [parts, loads] = take(
    w.edit((d) =>
      assembly(d, R, {
        gravity: { x: 0, y: 0 },
        bodies: [
          {
            id: tile,
            x: 2,
            y: 1,
            shape: { kind: "plate", region: pane, metresPerUnit: 1 },
            motion: { kind: "dynamic", density: 1, vx: 1, vy: -2, spin: 2 },
          },
        ],
      }),
    ),
  );
  const frame = () => take(w.read(parts));
  const id = present(frame().member(tile));
  const division = dividePlate(pane, mark(2, 0), mark(2, 2));
  const split = onCarrier(id, division);
  const shared = Array.from(
    fractureSites(split, 1, 4, {
      kind: "shared",
      carrier: present(frame().get(id)),
    }),
  );
  const motion = {
    kind: /** @type {const} */ ("shared"),
    carrier: present(frame().get(id)),
  };
  const keys = division.seams.map(({ key }) => key);
  /** @param {typeof motion.carrier} pose @param {number} mode */
  const broken = (pose, mode) => {
    const mass = present(pose.mass);
    if (mode === 0)
      return {
        ...pose,
        vx: /** @type {number} */ (/** @type {unknown} */ (undefined)),
      };
    if (mode === 1) return { ...pose, vy: Infinity };
    if (mode === 2) return { ...pose, spin: NaN };
    return {
      ...pose,
      spin: Number.MAX_VALUE,
      mass: { ...mass, centre: { ...mass.centre, x: 4 } },
    };
  };
  for (const mode of [0, 1, 2, 3])
    assert.throws(
      () =>
        Array.from(
          fractureSites(split, 1, 4, {
            kind: "shared",
            carrier: broken(motion.carrier, mode),
          }),
        ),
      RangeError,
    );
  assert.deepEqual(
    Array.from(fractureSites(split, 1, 4, motion, keys.toReversed())),
    shared,
  );
  assert.throws(
    () => fractureSites(split, 1, 4, motion, [Symbol()]),
    RangeError,
  );
  assert.throws(
    () =>
      fractureSites(split, 1, 4, motion, [present(keys[0]), present(keys[0])]),
    RangeError,
  );
  for (const bad of [false, null, 0])
    assert.throws(
      () =>
        fractureSites(
          split,
          1,
          4,
          motion,
          /** @type {readonly symbol[]} */ (/** @type {unknown} */ (bad)),
        ),
      RangeError,
    );
  assert.equal(shared.length, 4);
  for (const [i, y] of [0.1875, 0.5625, 1.4375, 1.8125].entries()) {
    const site = present(shared[i]);
    close(site.at.x, 2);
    close(site.at.y, y);
    close(site.velocity.xPerSecond, 1 - 2 * (y - 1));
    close(site.velocity.yPerSecond, -2);
  }
  const join = Array.from(
    fractureSites(split, 1, 3, {
      kind: "shared",
      carrier: present(frame().get(id)),
    }),
  );
  close(present(join[1]).at.y, 1.25);
  const back = onCarrier(id, dividePlate(pane, mark(2, 2), mark(2, 0)));
  const reverse = Array.from(
    fractureSites(back, 1, 3, {
      kind: "shared",
      carrier: present(frame().get(id)),
    }),
  );
  close(present(reverse[1]).at.y, 0.75);
  take(w.edit((d) => d.submit(loads, "split", separating(split), captureLoad)));
  take(w.time.advance(1));
  const sideFrame = frame();
  for (const mode of [0, 1, 2, 3])
    for (const side of ["a", "b"]) {
      const badFrame = {
        successor: sideFrame.successor,
        get(/** @type {symbol} */ id) {
          const pose = sideFrame.get(id);
          return pose && broken(pose, mode);
        },
      };
      assert.throws(
        () =>
          Array.from(
            fractureSites(split, 1, 4, {
              kind: "sides",
              side: /** @type {"a" | "b"} */ (side),
              frame: badFrame,
            }),
          ),
        RangeError,
      );
    }
  const minimal = {
    successor: sideFrame.successor,
    get(/** @type {symbol} */ id) {
      const pose = present(sideFrame.get(id));
      const { x, y, angle, vx, vy, spin, mass } = pose;
      const centre =
        mass &&
        Object.defineProperties(
          { centre: mass.centre },
          {
            mass: {
              get() {
                throw Error("unused mass");
              },
            },
            inertia: {
              get() {
                throw Error("unused inertia");
              },
            },
          },
        );
      return Object.defineProperty(
        { id: pose.id, x, y, angle, vx, vy, spin, mass: centre },
        "sleeping",
        {
          get() {
            throw Error("unused sleep state");
          },
        },
      );
    },
  };
  /**
   * @template T
   * @param {T & object} value
   * @returns {T & object}
   */
  function narrow(value) {
    return new Proxy(value, {
      get(target, key, receiver) {
        if (!(key in target)) throw Error(`missing ${String(key)}`);
        return Reflect.get(target, key, receiver);
      },
    });
  }
  const originalPose = present(
    sideFrame.get(
      present(sideFrame.member(split.key(present(division.seams[0]).a))),
    ),
  );
  const { id: poseId, x: px, y: py, angle, vx, vy, spin } = originalPose;
  const bare = { id: poseId, x: px, y: py, angle, vx, vy, spin };
  assert.deepEqual(
    [
      ...fractureSites(split, 1, 2, {
        kind: "shared",
        carrier: narrow({ ...bare, id }),
      }),
    ],
    [
      ...fractureSites(split, 1, 2, {
        kind: "shared",
        carrier: { ...bare, id },
      }),
    ],
  );
  for (const side of /** @type {const} */ (["a", "b"])) {
    const projected = {
      successor: sideFrame.successor,
      get(/** @type {symbol} */ id) {
        const pose = sideFrame.get(id);
        if (!pose) return undefined;
        const { x, y, angle, vx, vy, spin, mass } = pose;
        return narrow({
          id: pose.id,
          x,
          y,
          angle,
          vx,
          vy,
          spin,
          mass: mass && {
            centre: narrow({
              frame: mass.centre.frame,
              x: mass.centre.x,
              y: mass.centre.y,
            }),
          },
        });
      },
    };
    assert.deepEqual(
      [
        ...fractureSites(split, 1, 4, {
          kind: "sides",
          side,
          frame: projected,
        }),
      ],
      [
        ...fractureSites(split, 1, 4, {
          kind: "sides",
          side,
          frame: sideFrame,
        }),
      ],
    );
  }
  for (const side of ["a", "b"]) {
    const expected = Array.from(
      fractureSites(split, 1, 4, {
        kind: "sides",
        side: /** @type {"a" | "b"} */ (side),
        frame: sideFrame,
      }),
    );
    assert.deepEqual(
      Array.from(
        fractureSites(split, 1, 4, {
          kind: "sides",
          side: /** @type {"a" | "b"} */ (side),
          frame: minimal,
        }),
      ),
      expected,
    );
    const seam = present(division.seams[0]);
    const other = present(
      sideFrame.member(split.key(seam[side === "a" ? "b" : "a"])),
    );
    assert.throws(
      () =>
        fractureSites(split, 1, 4, {
          kind: "sides",
          side: /** @type {"a" | "b"} */ (side),
          frame: {
            successor: sideFrame.successor,
            get: () => sideFrame.get(other),
          },
        }),
      RangeError,
    );
    let frames = 0;
    const borrowed = fractureSites(split, 1, 4, {
      kind: "sides",
      side: /** @type {"a" | "b"} */ (side),
      get frame() {
        return ++frames === 1 ? sideFrame : opened;
      },
    });
    assert.equal(frames, 1);
    assert.deepEqual(Array.from(borrowed), expected);
  }
  const a = Array.from(
    fractureSites(split, 1, 4, { kind: "sides", side: "a", frame: sideFrame }),
  );
  const b = Array.from(
    fractureSites(split, 1, 4, { kind: "sides", side: "b", frame: sideFrame }),
  );
  for (let i = 0; i < 4; i++) {
    const left = present(a[i]),
      right = present(b[i]),
      original = present(shared[i]);
    close(left.at.x, 2.01 - Math.sin(0.02) * (original.at.y - 1));
    close(left.at.x, right.at.x);
    close(left.at.y, right.at.y);
    close(left.velocity.xPerSecond, right.velocity.xPerSecond, 0.1);
  }
  const child = present(
    sideFrame.member(split.key(present(division.seams[0]).b)),
  );
  const childPose = present(sideFrame.get(child));
  take(
    w.edit((d) =>
      d.submit(
        loads,
        "force on one side",
        {
          target: { id: child, accepts: "N" },
          at: point(childPose.x, childPose.y),
          x: q("N", 250),
          y: q("N", 0),
        },
        captureLoad,
      ),
    ),
  );
  take(w.time.advance(1));
  const opened = frame();
  const fromA = present(
    Array.from(
      fractureSites(split, 1, 1, { kind: "sides", side: "a", frame: opened }),
    )[0],
  );
  const fromB = present(
    Array.from(
      fractureSites(split, 1, 1, { kind: "sides", side: "b", frame: opened }),
    )[0],
  );
  assert.ok(fromB.velocity.xPerSecond - fromA.velocity.xPerSecond > 0.3);
  /** @type {Extract<import("../src/rapier.js").FractureMotion, {kind: "sides"}> & {side: "a" | "b"}} */
  const selection = { kind: "sides", side: "a", frame: opened };
  const captured = fractureSites(split, 1, 1, selection);
  selection.side = "b";
  assert.deepEqual(Array.from(captured)[0], fromA);
  assert.throws(() => {
    // @ts-expect-error A side must be selected for independently moving surfaces.
    fractureSites(split, 1, 1, { kind: "sides", frame: opened });
  }, RangeError);
  assert.ok(
    Object.isFrozen(present(shared[0])) &&
      Object.isFrozen(present(shared[0]).at),
  );
  // Reusing a description key creates a different body, even for identical
  // plate geometry. The original reading remains usable after either edit.
  const seam = present(division.seams[0]);
  const seamKey = split.key(seam.a);
  assert.equal(opened.successor(onCarrier(id, division), seamKey), undefined);
  // @ts-expect-error An unissued split cannot resolve an ordinary body.
  assert.equal(opened.successor({}, seamKey), undefined);
  let identities = 0;
  const borrowedIdentity = /** @type {typeof split} */ ({
    get identity() {
      identities++;
      return split.identity;
    },
  });
  assert.equal(
    opened.successor(borrowedIdentity, seamKey),
    present(opened.member(seamKey)),
  );
  assert.equal(identities, 1);
  const legacy = /** @type {typeof split} */ (
    new Proxy(
      {},
      {
        get(_target, key) {
          if (key === "identity") return undefined;
          const value = Reflect.get(split, key, split);
          return typeof value === "function" ? value.bind(split) : value;
        },
      },
    )
  );
  assert.throws(
    () =>
      fractureSites(legacy, 1, 1, { kind: "sides", side: "a", frame: opened }),
    RangeError,
  );
  for (const side of /** @type {const} */ (["a", "b"])) {
    const key = split.key(seam[side]);
    const old = present(opened.member(key));
    const saved = fractureSites(split, 1, 1, {
      kind: "sides",
      side,
      frame: opened,
    });
    const part = present(division.parts.find(({ id }) => id === seam[side]));
    const body = {
      id: key,
      x: 100,
      y: 45,
      shape: /** @type {const} */ ({
        kind: "plate",
        region: part.region,
        metresPerUnit: 1,
      }),
      motion: /** @type {const} */ ({ kind: "dynamic", density: 1, vx: 14 }),
    };
    if (side === "a") {
      take(w.set(parts, { kind: "remove", id: old }));
      take(w.set(parts, { kind: "add", body }));
    } else take(w.set(parts, { kind: "replace", id: old, body }));
    const replacement = frame();
    assert.notEqual(replacement.member(key), old);
    assert.equal(replacement.successor(split, key), undefined);
    assert.throws(
      () =>
        fractureSites(split, 1, 1, { kind: "sides", side, frame: replacement }),
      RangeError,
    );
    assert.deepEqual(
      [...saved],
      [...fractureSites(split, 1, 1, { kind: "sides", side, frame: opened })],
    );
  }
  take(w.dispose());
});

test("one world burst spans disconnected authored paths without placing in the gap", () => {
  const w = createTimedWorld(Symbol(), q("simulation ms", 10));
  const source = take(emitter(w));
  const lines = [
    path("world", point(0), point(1)),
    path("world", point(3), point(6)),
  ];
  const local = polyline(
    stock,
    [
      { id: Symbol(), at: mark(0, 0) },
      { id: Symbol(), at: mark(1, 0) },
    ],
    1,
  );
  // @ts-expect-error Material coordinates need a body pose.
  assert.equal(source.along(local, 1).accepted, false);
  for (const bad of [false, null, 0])
    assert.equal(
      source.along(
        lines,
        4,
        /** @type {import("../src/index.js").Spray<"world">} */ (
          /** @type {unknown} */ (bad)
        ),
      ).accepted,
      false,
    );
  take(source.along(lines, 4));
  lines.reverse();
  take(w.time.advance(1));
  const frame = take(w.read(source.grains.state));
  assert.deepEqual(
    [0, 1, 2, 3].map((n) => present(frame.get(present(frame.member(n)))).x),
    [0.5, 3.5, 4.5, 5.5],
  );
  take(w.dispose());
});

test("path admission captures each supplied path once before queuing", () => {
  for (const paired of [false, true])
    for (const limit of [0, 4]) {
      const w = createTimedWorld(Symbol(), q("simulation ms", 125));
      const pair =
        paired &&
        take(
          discFlights(
            w,
            { scope: Symbol(), law, mass: q("kg", 1) },
            { scope: Symbol(), law, mass: q("kg", 1) },
            { radius: q("m", 0.125), restitution: 1 },
          ),
        );
      const flight = pair
        ? pair.first
        : take(
            w.edit((d) =>
              acceleratedFlight(d, Symbol(), law, undefined, q("kg", 1)),
            ),
          );
      const source = take(
        emitter(w, flight, { lifetime: q("simulation ms", 125), limit }),
      );
      const a = path("world", point(0), point(1));
      const b = path("world", point(3), point(6));
      let reads = 0;
      const supplied = [a, b];
      Object.defineProperty(supplied, 1, {
        get() {
          if (++reads > 1) throw Error("path read twice");
          return b;
        },
      });
      take(source.along(supplied, 4));
      assert.equal(reads, 1);
      const invalid = [
        a,
        /** @type {typeof b} */ (
          /** @type {unknown} */ (
            polyline(
              stock,
              [
                { id: Symbol(), at: mark(3, 0) },
                { id: Symbol(), at: mark(6, 0) },
              ],
              1,
            )
          )
        ),
      ];
      assert.equal(source.along(invalid, 4).accepted, false);
      take(w.time.advance(1));
      const frame = take(w.read(flight[0]));
      const xs = [0, 1, 2, 3].flatMap((n) => {
        const id = frame.member(n);
        return id ? [present(frame.get(id)).x] : [];
      });
      assert.deepEqual(xs, limit ? [0.5, 3.5, 4.5, 5.5] : []);
      assert.equal(take(source.read()).unserved, limit ? 0n : 4n);
      take(w.dispose());
    }
});

test("path bursts keep ordinals through occupied sites and capacity in either flight", () => {
  for (const paired of [false, true])
    for (const limit of [2, 4]) {
      const w = createTimedWorld(Symbol(), q("simulation ms", 125));
      const pair =
        paired &&
        take(
          discFlights(
            w,
            { scope: Symbol(), law, mass: q("kg", 1) },
            { scope: Symbol(), law, mass: q("kg", 1) },
            { radius: q("m", 0.125), restitution: 1 },
          ),
        );
      const flight = pair
        ? pair.first
        : take(
            w.edit((d) =>
              acceleratedFlight(d, Symbol(), law, undefined, q("kg", 1)),
            ),
          );
      if (!pair)
        take(discs(w, flight, { radius: q("m", 0.125), restitution: 1 }));
      const source = take(
        emitter(w, flight, { lifetime: q("simulation ms", 125), limit }),
      );
      if (pair)
        take(take(emitter(w, pair.second)).emit(point(0.5), 1, velocity()));
      else
        take(
          w.set(flight[0], {
            kind: "emit",
            grains: [{ number: 99, at: point(0.5), velocity: velocity() }],
          }),
        );
      take(w.time.advance(1));
      const line = path("world", point(0), point(4));
      take(
        source.along(line, 4, {
          aim: "world",
          speed: q("m/s", 1),
          directions: [
            [1, 0],
            [0, 1],
            [-1, 0],
            [0, -1],
          ],
        }),
      );
      take(w.time.advance(1));
      const f = take(w.read(flight[0]));
      const ids = [0, 1, 2].flatMap((n) => {
        const id = f.member(n);
        return id ? [id] : [];
      });
      assert.equal(ids.length, limit === 2 ? 2 : 3);
      const xs = ids.map((id) => present(f.get(id)).x);
      assert.deepEqual(xs, limit === 2 ? [1.5, 2.5] : [1.5, 2.5, 3.5]);
      assert.deepEqual(
        ids.map((id) => present(f.velocity(id)).xPerSecond),
        limit === 2 ? [0, -1] : [0, -1, 0],
      );
      assert.deepEqual(take(source.read()), {
        live: ids.length,
        served: BigInt(ids.length),
        unserved: BigInt(4 - ids.length),
      });
      take(w.dispose());
    }
});

test("disc admission skips covered spans without walking a huge request", () => {
  for (const paired of [false, true]) {
    const w = createTimedWorld(Symbol(), q("simulation ms", 125));
    const pair =
      paired &&
      take(
        discFlights(
          w,
          { scope: Symbol(), law, mass: q("kg", 1) },
          { scope: Symbol(), law, mass: q("kg", 1) },
          { radius: q("m", 0.125), restitution: 1 },
        ),
      );
    const flight = pair
      ? pair.first
      : take(
          w.edit((d) =>
            acceleratedFlight(d, Symbol(), law, undefined, q("kg", 1)),
          ),
        );
    if (!pair)
      take(discs(w, flight, { radius: q("m", 0.125), restitution: 1 }));
    const source = take(
      emitter(w, flight, { lifetime: q("simulation ms", 125), limit: 2 }),
    );
    const station = Symbol.for("@promptctl/candymotion/path-station");
    let samples = 0;
    /** @param {ReturnType<typeof path>} line */
    function watched(line) {
      const sampler = Reflect.get(line, station);
      return /** @type {typeof line} */ (
        Object.create(line, {
          [station]: {
            value: {
              ...sampler,
              at(/** @type {readonly [bigint, bigint]} */ distance) {
                if (++samples > 500) throw Error("walked blocked ordinals");
                return sampler.at(distance);
              },
            },
          },
        })
      );
    }
    const first = watched(path("world", point(0), point(0.125)));
    const other = watched(path("world", point(10), point(10.125)));
    take(source.along([first, other, first], 1_000_000_000));
    take(w.time.advance(1));
    const frame = take(w.read(flight[0]));
    const xs = [0, 1].map(
      (n) => present(frame.get(present(frame.member(n)))).x,
    );
    close(xs[0], 0, 1e-8);
    close(xs[1], 10, 1e-8);
    assert.deepEqual(take(source.read()), {
      live: 2,
      served: 2n,
      unserved: 999_999_998n,
    });
    assert.ok(samples < 500);
    take(w.dispose());
  }
});

test("skipping covered spans agrees with individual diagonal stations", () => {
  const first = path("world", point(0, 0), point(2, 2));
  const second = path("world", point(7, -1), point(6, 2));
  const paths = [first, second, first];
  const count = 216;
  const directions = /** @type {const} */ ([
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
  ]);
  const expected = [];
  for (const [ordinal, { at }] of Array.from(
    centredSites(paths, count),
  ).entries()) {
    if (expected.some((s) => Math.hypot(at.x - s.at.x, at.y - s.at.y) < 0.25))
      continue;
    expected.push({ at, ordinal });
    if (expected.length === 16) break;
  }
  assert.equal(expected.length, 16);
  for (const paired of [false, true]) {
    const w = createTimedWorld(Symbol(), q("simulation ms", 125));
    const pair =
      paired &&
      take(
        discFlights(
          w,
          { scope: Symbol(), law, mass: q("kg", 1) },
          { scope: Symbol(), law, mass: q("kg", 1) },
          { radius: q("m", 0.125), restitution: 1 },
        ),
      );
    const flight = pair
      ? pair.first
      : take(
          w.edit((d) =>
            acceleratedFlight(d, Symbol(), law, undefined, q("kg", 1)),
          ),
        );
    if (!pair)
      take(discs(w, flight, { radius: q("m", 0.125), restitution: 1 }));
    const source = take(
      emitter(w, flight, { lifetime: q("simulation ms", 125), limit: 16 }),
    );
    take(
      source.along(paths, count, {
        aim: "world",
        speed: q("m/s", 1),
        directions,
      }),
    );
    take(w.time.advance(1));
    const frame = take(w.read(flight[0]));
    for (const [number, { at, ordinal }] of expected.entries()) {
      const id = present(frame.member(number));
      const position = present(frame.get(id));
      const speed = present(frame.velocity(id));
      const direction = present(directions[ordinal % directions.length]);
      close(position.x, at.x);
      close(position.y, at.y);
      close(speed.xPerSecond, direction[0]);
      close(speed.yPerSecond, direction[1]);
    }
    assert.equal(take(source.read()).unserved, BigInt(count - expected.length));
    take(w.dispose());
  }
});

test("a path without a straight span declaration is sampled individually", () => {
  const base = path("world", point(0), point(4));
  const station = Symbol.for("@promptctl/candymotion/path-station");
  const original = Reflect.get(base, station);
  const curved = /** @type {typeof base} */ (
    Object.create(base, {
      [station]: {
        value: {
          kind: "open",
          extent: original.extent,
          at(/** @type {readonly [bigint, bigint]} */ distance) {
            const sample = original.at(distance);
            const metres = Number(distance[0]) / Number(distance[1]);
            return {
              at: point(Math.sin((metres * Math.PI) / 2)),
              tangent: sample.tangent,
              get span() {
                throw Error("unused span");
              },
            };
          },
        },
      },
    })
  );
  const expected = [];
  for (const { at } of centredSites([curved], 216)) {
    if (expected.some((p) => Math.abs(p.x - at.x) < 0.25)) continue;
    expected.push(at);
    if (expected.length === 4) break;
  }
  assert.equal(expected.length, 4);
  const w = createTimedWorld(Symbol(), q("simulation ms", 125));
  const flight = take(
    w.edit((d) => acceleratedFlight(d, Symbol(), law, undefined, q("kg", 1))),
  );
  take(discs(w, flight, { radius: q("m", 0.125), restitution: 1 }));
  const source = take(
    emitter(w, flight, { lifetime: q("simulation ms", 125), limit: 4 }),
  );
  take(source.along(curved, 216));
  take(w.time.advance(1));
  const frame = take(w.read(flight[0]));
  for (const [number, at] of expected.entries())
    close(present(frame.get(present(frame.member(number)))).x, at.x);
  take(w.dispose());
});

test("disc search never samples a later path before its first requested site", () => {
  for (const paired of [false, true]) {
    const w = createTimedWorld(Symbol(), q("simulation ms", 125));
    const pair =
      paired &&
      take(
        discFlights(
          w,
          { scope: Symbol(), law, mass: q("kg", 1) },
          { scope: Symbol(), law, mass: q("kg", 1) },
          { radius: q("m", 0.125), restitution: 1 },
        ),
      );
    const flight = pair
      ? pair.first
      : take(
          w.edit((d) =>
            acceleratedFlight(d, Symbol(), law, undefined, q("kg", 1)),
          ),
        );
    if (!pair)
      take(discs(w, flight, { radius: q("m", 0.125), restitution: 1 }));
    const source = take(
      emitter(w, flight, { lifetime: q("simulation ms", 125), limit: 2 }),
    );
    const base = path("world", point(5), point(9));
    const station = Symbol.for("@promptctl/candymotion/path-station");
    const original = Reflect.get(base, station);
    let reads = 0;
    const later = /** @type {typeof base} */ (
      Object.create(base, {
        [station]: {
          value: {
            kind: "open",
            extent: original.extent,
            at(/** @type {readonly [bigint, bigint]} */ distance) {
              reads++;
              if (distance[0] !== 0n) throw Error("sampled unused path");
              return original.at(distance);
            },
          },
        },
      })
    );
    take(source.along([path("world", point(0), point(4)), later], 128));
    take(w.time.advance(1));
    const frame = take(w.read(flight[0]));
    assert.deepEqual(
      [0, 1].map((n) => present(frame.get(present(frame.member(n)))).x),
      [0.03125, 0.28125],
    );
    assert.equal(reads, 1);
    take(w.dispose());
  }
});

test("unavailable speculative sites do not reject earlier admitted births", () => {
  const base = path("world", point(0), point(4));
  const station = Symbol.for("@promptctl/candymotion/path-station");
  const original = Reflect.get(base, station);
  const guarded = /** @type {typeof base} */ (
    Object.create(base, {
      [station]: {
        value: {
          kind: "open",
          linear: true,
          extent: original.extent,
          at(/** @type {readonly [bigint, bigint]} */ distance) {
            if (distance[0] > distance[1]) throw Error("site unavailable");
            return original.at(distance);
          },
        },
      },
    })
  );
  for (const limit of [2, 5]) {
    const w = createTimedWorld(Symbol(), q("simulation ms", 125));
    const flight = take(
      w.edit((d) => acceleratedFlight(d, Symbol(), law, undefined, q("kg", 1))),
    );
    take(discs(w, flight, { radius: q("m", 0.125), restitution: 1 }));
    const source = take(
      emitter(w, flight, { lifetime: q("simulation ms", 125), limit }),
    );
    take(source.along(guarded, 64));
    const step = w.time.advance(1);
    assert.equal(step.accepted, limit === 2);
    if (step.accepted) assert.equal(take(source.read()).served, 2n);
    take(w.dispose());
  }
});

test("station methods retain their provider and optional hints are read only when used", () => {
  const station = Symbol.for("@promptctl/candymotion/path-station");
  class Measure {
    #path;
    constructor(path) {
      this.#path = path;
      this.kind = path.kind;
      this.extent = path.extent;
    }
    at(distance) {
      return this.#path.at(distance);
    }
  }
  for (const proxy of [false, true]) {
    let reads = 0;
    const paths = [
      path("world", point(0), point(1)),
      path("world", point(5), point(7)),
    ].map((base) => {
      const measure = new Measure(Reflect.get(base, station));
      const narrow = {
        kind: measure.kind,
        extent: measure.extent,
        at: measure.at.bind(measure),
      };
      const provider = proxy
        ? new Proxy(narrow, {
            get(target, key, receiver) {
              if (!(key in target)) throw Error(`missing ${String(key)}`);
              if (key === "at") reads++;
              return Reflect.get(target, key, receiver);
            },
          })
        : measure;
      return /** @type {typeof base} */ ({ ...base, [station]: provider });
    });
    assert.deepEqual(
      [
        ...pitchSites(present(paths[0]), {
          origin: q("m", 0.5),
          pitch: q("m", 1),
          end: "exclude",
        }),
        ...pitchSites(present(paths[1]), {
          origin: q("m", 0.5),
          pitch: q("m", 1),
          end: "exclude",
        }),
      ].map(({ sample }) => sample.at.x),
      [0.5, 5.5, 6.5],
    );
    reads = 0;
    assert.deepEqual(
      [...centredSites(paths, 3)].map((s) => s.at.x),
      [0.5, 5.5, 6.5],
    );
    if (proxy) assert.equal(reads, 2);
    for (const mode of ["plain", "local disc", "paired disc"]) {
      const w = createTimedWorld(Symbol(), q("simulation ms", 125));
      const pair =
        mode === "paired disc" &&
        take(
          discFlights(
            w,
            { scope: Symbol(), law, mass: q("kg", 1) },
            { scope: Symbol(), law, mass: q("kg", 1) },
            { radius: q("m", 0.125), restitution: 1 },
          ),
        );
      const flight = pair
        ? pair.first
        : take(
            w.edit((d) =>
              acceleratedFlight(d, Symbol(), law, undefined, q("kg", 1)),
            ),
          );
      if (mode === "local disc")
        take(discs(w, flight, { radius: q("m", 0.125), restitution: 1 }));
      const source = take(emitter(w, flight, { lifetime: "manual", limit: 3 }));
      take(source.along(paths, 3));
      take(w.time.advance(1));
      const frame = take(w.read(flight[0]));
      assert.deepEqual(
        [0, 1, 2].map((n) => present(frame.get(present(frame.member(n)))).x),
        [0.5, 5.5, 6.5],
      );
      assert.deepEqual(
        [take(source.read()).served, take(source.read()).unserved],
        [3n, 0n],
      );
      take(w.dispose());
    }
  }
});

test("disc admission respects each occurrence of a repeated straight segment", () => {
  const knots = [0, 1.5, 2, 0, 1.5, 0, -0.5, 0].map((x) => ({
    id: Symbol(),
    at: point(x),
  }));
  const rail = polyline("world", knots);
  const station = Symbol.for("@promptctl/candymotion/path-station");
  const original = Reflect.get(rail, station);
  const xs = new Map(knots.map(({ id, at }) => [id, at.x]));
  const spans = new Map();
  function adapted(cached) {
    return /** @type {typeof rail} */ ({
      ...rail,
      [station]: {
        kind: "open",
        extent: original.extent,
        linear: true,
        at(/** @type {readonly [bigint, bigint]} */ distance) {
          const sample = original.at(distance);
          const from = xs.get(sample.span.from),
            to = xs.get(sample.span.to);
          const key = `${from}:${to}`;
          if (!spans.has(key)) spans.set(key, Object.freeze({ from, to }));
          return { ...sample, span: cached ? spans.get(key) : { from, to } };
        },
      },
    });
  }
  for (const count of [108, 128, 216]) {
    const expected = [];
    for (const { at } of centredSites([rail], count)) {
      if (expected.some((x) => Math.abs(x - at.x) < 0.25)) continue;
      expected.push(at.x);
      if (expected.length === 20) break;
    }
    for (const provider of [rail, adapted(false), adapted(true)])
      for (const mode of ["local", "first", "second"]) {
        const w = createTimedWorld(Symbol(), q("simulation ms", 125));
        const pair =
          mode !== "local" &&
          take(
            discFlights(
              w,
              { scope: Symbol(), law, mass: q("kg", 1) },
              { scope: Symbol(), law, mass: q("kg", 1) },
              { radius: q("m", 0.125), restitution: 1 },
            ),
          );
        const flight = pair
          ? pair[mode === "first" ? "first" : "second"]
          : take(
              w.edit((d) =>
                acceleratedFlight(d, Symbol(), law, undefined, q("kg", 1)),
              ),
            );
        if (!pair)
          take(discs(w, flight, { radius: q("m", 0.125), restitution: 1 }));
        const source = take(
          emitter(w, flight, { lifetime: "manual", limit: 20 }),
        );
        take(source.along(provider, count));
        take(w.time.advance(1));
        const frame = take(w.read(flight[0]));
        assert.deepEqual(
          expected.map(
            (_, n) => present(frame.get(present(frame.member(n)))).x,
          ),
          expected,
        );
        assert.deepEqual(take(source.read()), {
          live: expected.length,
          served: BigInt(expected.length),
          unserved: BigInt(count - expected.length),
        });
        take(w.dispose());
      }
  }
});

test("straight run queries may reuse the station's output", () => {
  const base = path("world", point(0), point(4));
  const station = Symbol.for("@promptctl/candymotion/path-station");
  const original = Reflect.get(base, station);
  const row = { ...original.at([0n, 1n]) };
  let queries = 0;
  const sampler = {
    kind: "open",
    extent: original.extent,
    at(/** @type {readonly [bigint, bigint]} */ distance) {
      return Object.assign(row, original.at(distance));
    },
    straightUntil() {
      queries++;
      this.at([0n, 1n]);
      return this.extent;
    },
  };
  const reused = /** @type {typeof base} */ ({ ...base, [station]: sampler });
  const withoutHint = /** @type {typeof base} */ ({
    ...base,
    [station]: {
      kind: "open",
      extent: original.extent,
      at: original.at,
      get straightUntil() {
        throw Error("unused straight run");
      },
    },
  });
  assert.deepEqual(
    Array.from(centredSites([reused], 4), ({ at }) => at.x),
    [0.5, 1.5, 2.5, 3.5],
  );
  assert.deepEqual(
    Array.from(centredSites([withoutHint], 2), ({ at }) => at.x),
    [1, 3],
  );
  for (const mode of ["local", "first", "second"]) {
    const w = createTimedWorld(Symbol(), q("simulation ms", 125));
    const pair =
      mode !== "local" &&
      take(
        discFlights(
          w,
          { scope: Symbol(), law, mass: q("kg", 1) },
          { scope: Symbol(), law, mass: q("kg", 1) },
          { radius: q("m", 0.125), restitution: 1 },
        ),
      );
    const flight = pair
      ? pair[mode === "first" ? "first" : "second"]
      : take(
          w.edit((d) =>
            acceleratedFlight(d, Symbol(), law, undefined, q("kg", 1)),
          ),
        );
    if (!pair)
      take(discs(w, flight, { radius: q("m", 0.125), restitution: 1 }));
    const source = take(emitter(w, flight, { lifetime: "manual", limit: 4 }));
    take(source.along(withoutHint, 4));
    const blocked = take(emitter(w, flight, { lifetime: "manual", limit: 4 }));
    take(blocked.along(withoutHint, 4));
    take(w.time.advance(1));
    const frame = take(w.read(flight[0]));
    assert.deepEqual(
      [0, 1, 2, 3].map((n) => present(frame.get(present(frame.member(n)))).x),
      [0.5, 1.5, 2.5, 3.5],
    );
    assert.deepEqual(take(blocked.read()), {
      live: 0,
      served: 0n,
      unserved: 4n,
    });
    take(w.dispose());
  }
  for (const count of [32, 33, 34])
    for (const mode of ["local", "first", "second"]) {
      const w = createTimedWorld(Symbol(), q("simulation ms", 125));
      const pair =
        mode !== "local" &&
        take(
          discFlights(
            w,
            { scope: Symbol(), law, mass: q("kg", 1) },
            { scope: Symbol(), law, mass: q("kg", 1) },
            { radius: q("m", 0.125), restitution: 1 },
          ),
        );
      const flight = pair
        ? pair[mode === "first" ? "first" : "second"]
        : take(
            w.edit((d) =>
              acceleratedFlight(d, Symbol(), law, undefined, q("kg", 1)),
            ),
          );
      if (!pair)
        take(discs(w, flight, { radius: q("m", 0.125), restitution: 1 }));
      const source = take(emitter(w, flight, { lifetime: "manual", limit: 2 }));
      take(source.emit(point(0), 1, velocity()));
      take(w.time.advance(1));
      take(source.along(count <= 33 ? withoutHint : reused, count));
      const before = queries;
      take(w.time.advance(1));
      assert.equal(queries - before, count === 34 ? 1 : 0);
      const frame = take(w.read(flight[0]));
      close(present(frame.get(present(frame.member(1)))).x, 10 / count);
      take(w.dispose());
    }
  for (const mode of ["free", "local", "first", "second"]) {
    const w = createTimedWorld(Symbol(), q("simulation ms", 125));
    const pair =
      (mode === "first" || mode === "second") &&
      take(
        discFlights(
          w,
          { scope: Symbol(), law, mass: q("kg", 1) },
          { scope: Symbol(), law, mass: q("kg", 1) },
          { radius: q("m", 0.125), restitution: 1 },
        ),
      );
    const flight = pair
      ? pair[mode === "first" ? "first" : "second"]
      : take(
          w.edit((d) =>
            acceleratedFlight(d, Symbol(), law, undefined, q("kg", 1)),
          ),
        );
    if (mode === "local")
      take(discs(w, flight, { radius: q("m", 0.125), restitution: 1 }));
    const source = take(emitter(w, flight, { lifetime: "manual", limit: 4 }));
    if (mode !== "free") {
      const blocker = take(
        emitter(w, flight, { lifetime: "manual", limit: 1 }),
      );
      take(blocker.emit(point(0), 1, velocity()));
      take(w.time.advance(1));
    }
    take(
      source.along(
        mode === "free" ? withoutHint : reused,
        mode === "free" ? 4 : 128,
      ),
    );
    const before = queries;
    take(w.time.advance(1));
    if (mode === "free") assert.equal(queries, before);
    const frame = take(w.read(flight[0]));
    const offset = mode === "free" ? 0 : 1;
    assert.deepEqual(
      [0, 1, 2, 3].map(
        (n) => present(frame.get(present(frame.member(n + offset)))).x,
      ),
      mode === "free"
        ? [0.5, 1.5, 2.5, 3.5]
        : [0.265625, 0.515625, 0.765625, 1.015625],
    );
    take(w.dispose());
  }
});

test("a short path does not request a run bound for later paths", () => {
  const station = Symbol.for("@promptctl/candymotion/path-station");
  const short = path("world", point(0), point(0.25));
  const original = Reflect.get(short, station);
  const guarded = /** @type {typeof short} */ ({
    ...short,
    [station]: {
      kind: "open",
      extent: original.extent,
      at: original.at,
      get straightUntil() {
        throw Error("unused short path bound");
      },
    },
  });
  for (const mode of ["local", "first", "second"]) {
    const w = createTimedWorld(Symbol(), q("simulation ms", 125));
    const pair =
      mode !== "local" &&
      take(
        discFlights(
          w,
          { scope: Symbol(), law, mass: q("kg", 1) },
          { scope: Symbol(), law, mass: q("kg", 1) },
          { radius: q("m", 0.125), restitution: 1 },
        ),
      );
    const flight = pair
      ? pair[mode === "first" ? "first" : "second"]
      : take(
          w.edit((d) =>
            acceleratedFlight(d, Symbol(), law, undefined, q("kg", 1)),
          ),
        );
    if (!pair)
      take(discs(w, flight, { radius: q("m", 0.125), restitution: 1 }));
    const source = take(emitter(w, flight, { lifetime: "manual", limit: 2 }));
    take(source.along([guarded, path("world", point(2), point(5.75))], 64));
    take(w.time.advance(1));
    const frame = take(w.read(flight[0]));
    assert.deepEqual(
      [0, 1].map((n) => present(frame.get(present(frame.member(n)))).x),
      [0.03125, 2.03125],
    );
    assert.deepEqual(take(source.read()), {
      live: 2,
      served: 2n,
      unserved: 62n,
    });
    take(w.dispose());
  }
});

test("path extent is captured before reading or validating the station method", () => {
  const station = Symbol.for("@promptctl/candymotion/path-station");
  const base = path("world", point(0), point(4));
  const original = Reflect.get(base, station);
  const boundary = original.straightUntil([1n, 1n]);
  assert.ok(Object.isFrozen(boundary));
  assert.throws(() => {
    boundary[0] = 0n;
  }, TypeError);
  assert.equal(base.sample(q("m", 2)).at.x, 2);
  function borrowed() {
    const extent = [4n, 1n];
    return /** @type {typeof base} */ ({
      ...base,
      [station]: {
        kind: "open",
        extent,
        get at() {
          extent[0] = 1n;
          return (/** @type {readonly [bigint, bigint]} */ distance) => {
            extent[0] = 0n;
            return original.at(distance);
          };
        },
      },
    });
  }
  assert.deepEqual(
    Array.from(centredSites([borrowed()], 4), ({ at }) => at.x),
    [0.5, 1.5, 2.5, 3.5],
  );
  for (const mode of ["free", "disc"]) {
    const w = createTimedWorld(Symbol(), q("simulation ms", 125));
    const flight = take(
      w.edit((d) => acceleratedFlight(d, Symbol(), law, undefined, q("kg", 1))),
    );
    if (mode === "disc")
      take(discs(w, flight, { radius: q("m", 0.125), restitution: 1 }));
    const source = take(emitter(w, flight, { lifetime: "manual", limit: 4 }));
    take(source.along([borrowed(), path("world", point(5), point(7))], 6));
    take(w.time.advance(1));
    const frame = take(w.read(flight[0]));
    assert.deepEqual(
      [0, 1, 2, 3].map((n) => present(frame.get(present(frame.member(n)))).x),
      [0.5, 1.5, 2.5, 3.5],
    );
    assert.deepEqual(take(source.read()), {
      live: 4,
      served: 4n,
      unserved: 2n,
    });
    take(w.dispose());
  }
});
