import assert from "node:assert/strict";
import test from "node:test";
import {
  acceleratedFlight,
  accepted,
  ballistic,
  captureGrainAcceleration,
  captureGrainImpulse,
  cohesion,
  createTimedWorld,
  directionalSource,
  discs,
  discFlights,
  emitter,
  flight as passiveFlight,
  interactingFlight,
  linearDrag,
  parallelFan,
  sampleField,
  velocityField,
  wind,
} from "@promptctl/candymotion";

/** @typedef {Parameters<typeof wind>[1]} WindFlight */
/** @template {string} U @param {U} unit @param {number} value @returns {import("../src/index.js").Quantity<U>} */
const q = (unit, value) => ({ unit, value });
/** @returns {import("../src/index.js").Point<"world">} */
const point = (x, y = 0) => ({ frame: "world", x, y });
/** @returns {import("../src/index.js").Velocity} */
const velocity = (xPerSecond, yPerSecond = 0) => ({
  frame: "world",
  xPerSecond,
  yPerSecond,
});
const law = ballistic({ frame: "world", x: q("m/s²", 0), y: q("m/s²", 0) });
const drag = linearDrag(q("kg/s", 1));
/** @template T @param {import("../src/index.js").Outcome<T>} outcome @returns {T} */
function take(outcome) {
  if (!outcome.accepted) throw Error(String(outcome.cause));
  return outcome.result;
}
/** @template T @param {T | undefined} value @returns {T} */
function present(value) {
  assert.ok(value !== undefined);
  return value;
}
function close(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-11, `${actual} != ${expected}`);
}
function fan(id, x, direction, speed = 4) {
  return {
    id,
    field: velocityField(
      parallelFan(
        directionalSource(point(x), [direction, 0]),
        0,
        q("m", 2),
        q("m/s", speed),
      ),
    ),
  };
}
/**
 * @param {ReadonlyArray<import("../src/index.js").AdditiveSource<"m/s">>} sources
 * @param {import("../src/index.js").WindResponse} response
 * @param {"steady" | "varying"} time
 * @returns {import("../src/index.js").WindOptions}
 */
function config(sources, response = drag, time = "steady") {
  return { sources, response, time };
}
function scene(step = 100, mass = 2) {
  const world = createTimedWorld(Symbol(), q("simulation ms", step));
  const flight = take(
    world.edit((d) =>
      acceleratedFlight(d, Symbol(), law, undefined, q("kg", mass)),
    ),
  );
  const read = () => take(world.read(flight[0]));
  const emit = (number, x, vx = 0, vy = 0) =>
    take(
      world.set(flight[0], {
        kind: "emit",
        grains: [{ number, at: point(x), velocity: velocity(vx, vy) }],
      }),
    );
  return { world, flight, read, emit };
}

test("overlapping fans produce one relative force, independent of order and mass", () => {
  const east = fan(Symbol("east"), -1, 1);
  const west = fan(Symbol("west"), 1, -1);
  for (const sources of [[east, west], [west, east], [east], []]) {
    const { world, flight, read, emit } = scene();
    const installed = take(wind(world, flight, config(sources)));
    emit(0, 0, 2);
    const id = present(read().member(0));
    take(world.time.advance(1));
    const frame = read(),
      load = frame.wind?.(id);
    if (sources.length === 2) {
      assert.deepEqual(
        new Set(present(load).wind.sources),
        new Set([east.id, west.id]),
      );
      assert.equal(present(load).wind.value.x.value, 0);
      assert.equal(present(load).force.x.value, -2);
      close(present(frame.velocity(id)).xPerSecond, 1.9);
      close(present(frame.get(id)).x, 0.195);
    } else if (sources.length) {
      assert.equal(present(load).force.x.value, 2);
      close(present(frame.velocity(id)).xPerSecond, 2.1);
      close(present(frame.get(id)).x, 0.205);
    } else {
      assert.equal(load, undefined);
      close(present(frame.velocity(id)).xPerSecond, 2);
      close(present(frame.get(id)).x, 0.2);
    }
    assert.equal(
      sampleField(east.field, point(10), { unit: "simulation tick", value: 0 }),
      undefined,
    );
    take(installed.set(undefined));
    take(world.dispose());
  }
  const { world, flight, read, emit } = scene();
  take(wind(world, flight, config([east, west])));
  emit(0, 5, 2);
  const id = present(read().member(0));
  take(world.time.advance(1));
  assert.equal(read().wind?.(id), undefined);
  close(present(read().velocity(id)).xPerSecond, 2);
  take(world.dispose());
});

test("a replaceable response wakes stationary cancellation and new lives", () => {
  let samples = 0;
  const east = fan(Symbol("east"), -1, 1),
    west = fan(Symbol("west"), 1, -1);
  const counted = (source) => ({
    id: source.id,
    field: {
      sample(at, when) {
        samples++;
        return source.field.sample(at, when);
      },
    },
  });
  const { world, flight, read, emit } = scene();
  const installed = take(
    wind(world, flight, config([counted(east), counted(west)])),
  );
  emit(0, 0);
  const id = present(read().member(0));
  take(world.time.advance(1));
  assert.equal(present(read().wind?.(id)).wind.sources.length, 2);
  assert.equal(present(read().wind?.(id)).force.x.value, 0);
  assert.equal(read().needsFlight, false);
  const before = samples;
  take(world.time.advance(360000));
  assert.equal(samples, before);
  emit(1, 0);
  const second = present(read().member(1));
  take(world.time.advance(1));
  assert.equal(present(read().wind?.(second)).force.x.value, 0);
  const moved = fan(east.id, 10, 1);
  take(installed.set(config([moved, west])));
  take(world.time.advance(1));
  assert.equal(present(read().wind?.(id)).force.x.value, -4);
  close(present(read().velocity(id)).xPerSecond, -0.2);
  take(
    installed.set(
      config([east], () => ({ frame: "world", x: q("N", 6), y: q("N", 0) })),
    ),
  );
  take(world.time.advance(1));
  close(present(read().velocity(id)).xPerSecond, 0.1);
  take(installed.set(undefined));
  assert.equal(installed.set(config([east])).accepted, false);
  take(world.dispose());
});

test("temporal fields wake at the accepted tick and cease with the last life", () => {
  const { world, flight, read, emit } = scene();
  const id = Symbol("time");
  const source = {
    id,
    field: velocityField({
      sample(_at, when) {
        return when.value >= 3 ? velocity(4) : undefined;
      },
    }),
  };
  take(wind(world, flight, config([source], drag, "varying")));
  emit(0, 0);
  const grain = present(read().member(0));
  take(world.time.advance(3));
  assert.equal(read().wind?.(grain), undefined);
  assert.equal(read().needsFlight, true);
  take(world.time.advance(1));
  assert.equal(present(read().wind?.(grain)).wind.when.value, 3);
  close(present(read().velocity(grain)).xPerSecond, 0.2);
  take(world.set(flight[0], { kind: "retire", id: grain }));
  assert.equal(read().needsFlight, false);
  take(world.dispose());
});

test("mass belongs to each life and a borrowed velocity is captured before reuse", () => {
  const world = createTimedWorld(Symbol(), q("simulation ms", 100));
  const flight = take(
    world.edit((d) =>
      interactingFlight(d, Symbol(), law, {
        mass: (launch) => q("kg", launch.number + 1),
      }),
    ),
  );
  const row = {
    frame: /** @type {const} */ ("world"),
    xPerSecond: 4,
    yPerSecond: 0,
  };
  const source = {
    id: Symbol(),
    field: velocityField({
      sample(at) {
        row.xPerSecond = at.x === 0 ? 4 : 2;
        return row;
      },
    }),
  };
  take(wind(world, flight, config([source])));
  take(
    world.set(flight[0], {
      kind: "emit",
      grains: [
        { number: 0, at: point(0), velocity: velocity(0) },
        { number: 1, at: point(1), velocity: velocity(0) },
      ],
    }),
  );
  take(world.time.advance(1));
  const frame = take(world.read(flight[0]));
  const a = present(frame.member(0)),
    b = present(frame.member(1));
  assert.equal(present(frame.wind?.(a)).wind.value.x.value, 4);
  assert.equal(present(frame.wind?.(b)).wind.value.x.value, 2);
  close(present(frame.velocity(a)).xPerSecond, 0.4);
  close(present(frame.velocity(b)).xPerSecond, 0.1);
  take(world.dispose());
});

test("invalid installations and extreme relative drag have explicit results", () => {
  const world = createTimedWorld(Symbol(), q("simulation ms", 100));
  const flight = take(
    world.edit((d) => passiveFlight(d, Symbol(), law, undefined, q("kg", 1))),
  );
  assert.equal(
    Reflect.apply(wind, undefined, [world, flight, config([])]).accepted,
    false,
  );
  const { world: w, flight: f } = scene();
  assert.equal(
    Reflect.apply(wind, undefined, [w, f, undefined]).accepted,
    false,
  );
  assert.equal(
    wind(
      w,
      f,
      config([fan(Symbol.for("same"), -1, 1), fan(Symbol.for("same"), 1, -1)]),
    ).accepted,
    false,
  );
  assert.throws(() => linearDrag(q("kg/s", -1)));
  const huge = Number.MAX_VALUE;
  const response = linearDrag(q("kg/s", 0.25));
  const force = response(
    {
      at: point(0),
      when: { unit: "simulation tick", value: 0 },
      sources: [Symbol()],
      value: { frame: "world", x: q("m/s", huge), y: q("m/s", 0) },
    },
    velocity(-huge),
    q("kg", 1),
  );
  assert.equal(force.x.value, huge / 2);
  take(w.dispose());
  take(world.dispose());
});

test("wind and an independent paired impulse survive a veto exactly once", () => {
  const { world, flight, read, emit } = scene();
  const other = take(
    world.edit((d) =>
      acceleratedFlight(d, Symbol(), law, undefined, q("kg", 1)),
    ),
  );
  const east = fan(Symbol("east"), -1, 1),
    west = fan(Symbol("west"), 1, -1);
  take(wind(world, flight, config([east, west])));
  emit(0, 0, 2, -1);
  take(
    world.set(other[0], {
      kind: "emit",
      grains: [{ number: 0, at: point(0.3, 0.4), velocity: velocity(0) }],
    }),
  );
  const a = present(read().member(0)),
    b = present(take(world.read(other[0])).member(0));
  take(
    world.edit((d) => {
      d.transferEach(
        { from: flight[3], to: other[3] },
        { source: "pair", decide: () => "once" },
        () => [
          captureGrainImpulse({
            from: a,
            to: b,
            frame: "world",
            unit: "N s",
            x: 0.3,
            y: 0.4,
          }),
        ],
        [0, 1],
        [
          accepted(flight[0], (f) => f, Object.is),
          accepted(other[0], (f) => f, Object.is),
        ],
        (first, second) => [first, second],
        captureGrainImpulse,
      );
    }),
  );
  const guard = take(
    world.connect(
      [
        {
          role: "other",
          accepts: (/** @type {ReturnType<typeof read>} */ f) =>
            present(f.get(b)).x === 0.3,
        },
      ],
      { other: other[0] },
    ),
  );
  const refused = world.time.elapse(q("host ms", 113));
  assert.equal(refused.accepted, false);
  assert.equal(refused.transfers.length, 0);
  assert.equal(read().wind?.(a), undefined);
  take(world.withdraw(guard));
  const retry = world.time.elapse(q("host ms", 0));
  take(retry);
  assert.equal(retry.transfers.length, 2);
  const windTransfer = present(retry.transfers.find((t) => t.kind === "load"));
  const windAmount = /** @type {import("../src/index.js").WindReceipt} */ (
    windTransfer.amount
  );
  assert.equal(windTransfer.member, a);
  assert.equal(windAmount.force.x.value, -2);
  assert.deepEqual(
    new Set(windAmount.wind.sources),
    new Set([east.id, west.id]),
  );
  close(present(read().get(a)).x, 0.18);
  close(present(read().get(a)).y, -0.1175);
  close(present(read().velocity(a)).xPerSecond, 1.75);
  close(present(read().velocity(a)).yPerSecond, -1.15);
  assert.equal(present(read().wind?.(a)).force.x.value, -2);
  close(present(take(world.read(other[0])).get(b)).x, 0.33);
  take(world.dispose());
});

test("the contact solver uses the same wind acceleration before impact", () => {
  const world = createTimedWorld(Symbol(), q("simulation ms", 125));
  const pair = take(
    discFlights(
      world,
      { scope: Symbol(), law, mass: q("kg", 2) },
      { scope: Symbol(), law, mass: q("kg", 1) },
      { radius: q("m", 0.125), restitution: 0.5 },
    ),
  );
  const sources = [fan(Symbol("east"), -1, 1), fan(Symbol("west"), 1, -1)];
  take(wind(world, pair.first, config(sources)));
  take(wind(world, pair.second, config(sources)));
  const emit = (flight, x, vx) =>
    take(
      world.set(flight[0], {
        kind: "emit",
        grains: [{ number: 0, at: point(x), velocity: velocity(vx) }],
      }),
    );
  emit(pair.first, 0, 2);
  emit(pair.second, 191 / 512, 0);
  const read = (f) => take(world.read(f[0]));
  const a = present(read(pair.first).member(0)),
    b = present(read(pair.second).member(0));
  const impact = world.time.advance(1);
  take(impact);
  assert.equal(impact.transfers.length, 2);
  assert.equal(impact.transfers.filter((t) => t.kind === "load").length, 1);
  close(present(read(pair.second).get(b)).x, 253 / 512);
  close(present(read(pair.second).velocity(b)).xPerSecond, 31 / 16);
  assert.equal(present(read(pair.first).wind?.(a)).force.x.value, -2);
  take(world.time.advance(1));
  close(present(read(pair.second).velocity(b)).xPerSecond, 217 / 128);
  take(world.dispose());
});

test("accepted load receipts cover every interval and the retiring life", () => {
  const world = createTimedWorld(Symbol(), q("simulation ms", 125));
  const flight = take(
    world.edit((d) =>
      interactingFlight(d, Symbol(), law, { mass: q("kg", 2) }),
    ),
  );
  const source = take(
    emitter(world, flight, { lifetime: q("simulation ms", 125), limit: 1 }),
  );
  const east = fan(Symbol("east"), -1, 1),
    west = fan(Symbol("west"), 1, -1);
  take(wind(world, flight, config([east, west])));
  take(source.emit(point(0), 1, velocity(2)));
  take(world.time.advance(1));
  const frame = () => take(world.read(flight[0]));
  const old = present(frame().member(0));
  const expired = world.time.elapse(q("host ms", 125));
  take(expired);
  assert.equal(frame().member(0), undefined);
  assert.equal(present(frame().wind?.(old)).force.x.value, -2);
  const receipt = present(expired.transfers.find((t) => t.kind === "load"));
  const amount = /** @type {import("../src/index.js").WindReceipt} */ (
    receipt.amount
  );
  assert.equal(receipt.member, old);
  assert.equal(amount.grain, old);
  assert.equal(receipt.interval.start.value, 1);
  assert.equal(receipt.interval.end.value, 2);
  assert.deepEqual(new Set(amount.wind.sources), new Set([east.id, west.id]));
  take(source.setLimit(2));
  take(source.emit(point(0), 1, velocity(2)));
  take(world.time.advance(1));
  const fresh = present(frame().member(0));
  assert.notEqual(fresh, old);
  assert.equal(frame().wind?.(fresh), undefined);
  take(world.dispose());

  const s = scene(125, 2);
  take(wind(s.world, s.flight, config([east, west])));
  s.emit(0, 0, 2);
  const report = s.world.time.elapse(q("host ms", 375));
  take(report);
  const loads = report.transfers.filter((t) => t.kind === "load");
  assert.deepEqual(
    loads.map(
      (t) =>
        /** @type {import("../src/index.js").WindReceipt} */ (t.amount).force.x
          .value,
    ),
    [-2, -1.875, -1.7578125],
  );
  assert.deepEqual(
    loads.map((t) => t.interval.start.value),
    [0, 1, 2],
  );
  take(s.world.dispose());
});

test("response methods retain their provider and invalid async replies stay inside the refusal", async () => {
  class Rule {
    #b = 3;
    time = /** @type {const} */ ("steady");
    sources = [fan(Symbol("east"), -1, 1)];
    get unrelated() {
      throw Error("unrelated getter");
    }
    response(wind, v) {
      return {
        frame: /** @type {const} */ ("world"),
        x: q("N", this.#b * (wind.value.x.value - v.xPerSecond)),
        y: q("N", 0),
      };
    }
  }
  const { world, flight, read, emit } = scene(125, 2);
  const rule = new Rule();
  const installed = take(wind(world, flight, rule));
  emit(0, 0, 2);
  const id = present(read().member(0));
  take(world.time.advance(1));
  assert.equal(present(read().wind?.(id)).force.x.value, 6);
  take(
    installed.set(
      config([
        {
          id: Symbol(),
          field: Reflect.apply(velocityField, undefined, [
            {
              async sample() {
                throw Error("velocity");
              },
            },
          ]),
        },
      ]),
    ),
  );
  const badSample = world.time.elapse(q("host ms", 135));
  assert.equal(badSample.accepted, false);
  assert.equal(badSample.transfers.length, 0);
  const invalidResponse = Reflect.apply(config, undefined, [
    rule.sources,
    async () => {
      throw Error("force");
    },
  ]);
  take(installed.set(invalidResponse));
  assert.equal(world.time.elapse(q("host ms", 0)).accepted, false);
  take(installed.set(rule));
  const retry = world.time.elapse(q("host ms", 0));
  take(retry);
  assert.equal(retry.transfers.filter((t) => t.kind === "load").length, 1);
  close(present(read().velocity(id)).xPerSecond, 2.6796875);
  await new Promise((resolve) => setImmediate(resolve));
  take(world.dispose());
});

test("wind and cohesion keep their separate motion and evidence when forces cancel", () => {
  for (const windFirst of [false, true]) {
    const { world, flight, read, emit } = scene(100, 2);
    const source = {
      id: Symbol("outward air"),
      field: velocityField({ sample: (at) => velocity(at.x < 0.75 ? -2 : 2) }),
    };
    const spring = () =>
      take(
        cohesion(world, flight, {
          spacing: q("m", 1),
          reach: q("m", 2),
          pull: q("N/m", 4),
          push: q("N/m", 0),
          damping: q("N s/m", 0),
        }),
      );
    const air = () => take(wind(world, flight, config([source])));
    let installed;
    if (windFirst) {
      installed = air();
      spring();
    } else {
      spring();
      installed = air();
    }
    emit(0, 0);
    emit(1, 1.5);
    const a = present(read().member(0)),
      b = present(read().member(1));
    const step = world.time.advance(1);
    take(step);
    assert.equal(step.transfers.filter((t) => t.kind === "load").length, 2);
    assert.equal(
      step.transfers.filter((t) => t.source === "grain interaction").length,
      1,
    );
    close(present(read().velocity(a)).xPerSecond, 0);
    close(present(read().velocity(b)).xPerSecond, 0);
    close(present(read().get(a)).x, 0.005);
    close(present(read().get(b)).x, 1.495);
    const last = present(read().wind?.(a));
    take(installed.set(undefined));
    assert.equal(read().wind?.(a), last);
    take(world.dispose());
  }
});

test("a newly stopped grain keeps its wind wake when another moving life retires", () => {
  for (const kind of [
    "accelerated",
    "interacting",
    "disc first",
    "disc second",
  ]) {
    for (const veto of [false, true]) {
      const world = createTimedWorld(Symbol(), q("simulation ms", 500));
      /** @type {WindFlight} */
      const flight = (() => {
        if (kind === "accelerated")
          return take(
            world.edit((d) =>
              acceleratedFlight(d, Symbol(), law, undefined, q("kg", 1)),
            ),
          );
        if (kind === "interacting")
          return take(
            world.edit((d) =>
              interactingFlight(d, Symbol(), law, { mass: q("kg", 1) }),
            ),
          );
        const pair = take(
          discFlights(
            world,
            { scope: Symbol(), law, mass: q("kg", 1) },
            { scope: Symbol(), law, mass: q("kg", 1) },
            { radius: q("m", 0.125), restitution: 0.5 },
          ),
        );
        return kind === "disc first" ? pair.first : pair.second;
      })();
      const field = {
        id: Symbol("east of the boundary"),
        field: velocityField({
          sample: (at) => (at.x >= 0.5 ? velocity(4) : undefined),
        }),
      };
      take(wind(world, flight, config([field], linearDrag(q("kg/s", 2)))));
      const read = () => take(world.read(flight[0]));
      for (const [number, x, vx] of /** @type {const} */ ([
        [7, 0, 2],
        [5, -5, 1],
      ])) {
        take(
          world.set(flight[0], {
            kind: "emit",
            grains: [{ number, at: point(x), velocity: velocity(vx) }],
          }),
        );
      }
      const stopped = present(read().member(7));
      const retired = present(read().member(5));
      take(
        world.edit((d) =>
          d.submit(
            flight[2],
            "stop this grain",
            {
              id: stopped,
              value: { frame: "world", x: q("m/s²", -4), y: q("m/s²", 0) },
            },
            captureGrainAcceleration,
          ),
        ),
      );
      take(world.time.advance(1));
      close(present(read().get(stopped)).x, 0.5);
      close(present(read().velocity(stopped)).xPerSecond, 0);
      take(world.set(flight[0], { kind: "retire", id: retired }));
      if (veto) {
        const guard = take(
          world.connect(
            [
              {
                role: "flight",
                accepts: (/** @type {import("../src/index.js").Flight} */ f) =>
                  present(f.get(stopped)).x === 0.5,
              },
            ],
            { flight: flight[0] },
          ),
        );
        const refused = world.time.elapse(q("host ms", 500));
        assert.equal(refused.accepted, false);
        assert.equal(refused.transfers.length, 0);
        assert.equal(read().wind?.(stopped), undefined);
        take(world.withdraw(guard));
      }
      const step = world.time.elapse(q("host ms", veto ? 0 : 500));
      take(step);
      close(present(read().get(stopped)).x, 1.5);
      close(present(read().velocity(stopped)).xPerSecond, 4);
      assert.equal(present(read().wind?.(stopped)).force.x.value, 8);
      assert.equal(step.transfers.filter((t) => t.kind === "load").length, 1);
      take(world.dispose());
    }
  }
});

test("ballistic motion retains independent acceleration terms through cancellation", () => {
  for (const kind of [
    "accelerated",
    "interacting",
    "disc first",
    "disc second",
  ]) {
    for (const axis of ["x", "y"]) {
      for (const [base, drive, air, position, speed] of [
        [-(2 ** 54), 2 ** 54, 1, 0.125, 0.5],
        [-1, 1, 2 ** -54, 2 ** -57, 2 ** -55],
        [
          -Number.MAX_VALUE,
          Number.MAX_VALUE,
          Number.MAX_VALUE,
          Number.MAX_VALUE / 8,
          Number.MAX_VALUE / 2,
        ],
        [
          Number.MAX_VALUE,
          -Number.MAX_VALUE,
          Number.MAX_VALUE,
          Number.MAX_VALUE / 8,
          Number.MAX_VALUE / 2,
        ],
      ]) {
        /** @returns {import("../src/index.js").Acceleration} */
        const vector = (n) => ({
          frame: "world",
          x: q("m/s²", axis === "x" ? n : 0),
          y: q("m/s²", axis === "y" ? n : 0),
        });
        const motion = ballistic(vector(base));
        const world = createTimedWorld(Symbol(), q("simulation ms", 500));
        /** @type {WindFlight} */
        const flight = (() => {
          if (kind === "accelerated")
            return take(
              world.edit((d) =>
                acceleratedFlight(d, Symbol(), motion, undefined, q("kg", 1)),
              ),
            );
          if (kind === "interacting")
            return take(
              world.edit((d) =>
                interactingFlight(d, Symbol(), motion, { mass: q("kg", 1) }),
              ),
            );
          const pair = take(
            discFlights(
              world,
              { scope: Symbol(), law: motion, mass: q("kg", 1) },
              { scope: Symbol(), law: motion, mass: q("kg", 1) },
              { radius: q("m", 0.125), restitution: 1 },
            ),
          );
          return kind === "disc first" ? pair.first : pair.second;
        })();
        const source = {
          id: Symbol(),
          field: velocityField({
            sample: () =>
              velocity(axis === "x" ? air : 0, axis === "y" ? air : 0),
          }),
        };
        take(wind(world, flight, config([source])));
        take(
          world.set(flight[0], {
            kind: "emit",
            grains: [{ number: 0, at: point(0), velocity: velocity(0) }],
          }),
        );
        const read = () => take(world.read(flight[0]));
        const id = present(read().member(0));
        take(
          world.edit((d) =>
            d.submit(
              flight[2],
              "authored drive",
              { id, value: vector(drive) },
              captureGrainAcceleration,
            ),
          ),
        );
        const step = world.time.advance(1);
        take(step);
        assert.equal(
          present(read().get(id))[axis],
          position,
          kind + " " + axis,
        );
        assert.equal(
          present(read().velocity(id))[axis + "PerSecond"],
          speed,
          kind + " " + axis,
        );
        assert.equal(step.transfers.filter((t) => t.kind === "load").length, 1);
        take(world.dispose());
      }
    }
  }
});

test("wind rejects malformed source lists and mismatched ports without replacing a working policy", () => {
  const { world, flight, read, emit } = scene();
  const source = fan(Symbol(), -1, 1);
  const installed = take(wind(world, flight, config([source])));
  emit(0, 0);
  const id = present(read().member(0));
  for (const sources of [
    source,
    new Set([source]),
    false,
    null,
    { length: 0 },
  ]) {
    const rejected = Reflect.apply(installed.set, installed, [
      { ...config([]), sources },
    ]);
    assert.equal(rejected.accepted, false);
  }
  for (const drive of [flight[1], flight[3]]) {
    assert.equal(
      Reflect.apply(wind, undefined, [
        world,
        [flight[0], flight[1], drive],
        config([]),
      ]).accepted,
      false,
    );
  }
  const step = world.time.advance(1);
  take(step);
  assert.equal(present(read().wind?.(id)).force.x.value, 4);
  take(world.dispose());
});

test("ordinary evolutions do not inspect the private load protocol", () => {
  const world = createTimedWorld(Symbol(), q("simulation ms", 125));
  const state = take(world.install({ id: Symbol(), initial: 0 }));
  take(
    world.edit((d) => {
      d.evolve(
        [state],
        {
          initial: 0,
          evolve(n) {
            return new Proxy(
              {
                next: n + 1,
                output: [n + 1],
                needs: [{ kind: "advance", cause: "tick" }],
              },
              {
                get(target, key, receiver) {
                  if (typeof key === "symbol")
                    throw Error("unexpected private read");
                  return Reflect.get(target, key, receiver);
                },
                has(target, key) {
                  if (typeof key === "symbol")
                    throw Error("unexpected private check");
                  return Reflect.has(target, key);
                },
                getOwnPropertyDescriptor(target, key) {
                  if (typeof key === "symbol")
                    throw Error("unexpected private descriptor");
                  return Reflect.getOwnPropertyDescriptor(target, key);
                },
              },
            );
          },
        },
        [],
        [],
        () => undefined,
      );
    }),
  );
  take(world.time.elapse(q("host ms", 140)));
  assert.equal(take(world.read(state)), 1);
  take(world.dispose());
});

test("a disc returning to rest after impacts retains its wind wake", () => {
  for (const kind of ["local", "disc first", "disc second"]) {
    for (const retireLeft of [false, true]) {
      const world = createTimedWorld(Symbol(), q("simulation ms", 500));
      /** @type {WindFlight} */
      let flight;
      if (kind === "local") {
        flight = take(
          world.edit((d) =>
            acceleratedFlight(d, Symbol(), law, undefined, q("kg", 1)),
          ),
        );
        take(discs(world, flight, { radius: q("m", 0.125), restitution: 1 }));
      } else {
        const pair = take(
          discFlights(
            world,
            { scope: Symbol(), law, mass: q("kg", 1) },
            { scope: Symbol(), law, mass: q("kg", 1) },
            { radius: q("m", 0.125), restitution: 1 },
          ),
        );
        flight = kind === "disc first" ? pair.first : pair.second;
        const other = kind === "disc first" ? pair.second : pair.first;
        assert.equal(
          Reflect.apply(wind, undefined, [
            world,
            [flight[0], flight[1], other[2]],
            config([]),
          ]).accepted,
          false,
        );
      }
      const field = {
        id: Symbol(),
        field: velocityField({
          sample: (at) =>
            at.x >= 0.5 && at.x < 0.75 ? velocity(4) : undefined,
        }),
      };
      take(wind(world, flight, config([field], linearDrag(q("kg/s", 2)))));
      const read = () => take(world.read(flight[0]));
      for (const [number, x, vx] of /** @type {const} */ ([
        [0, -0.5, 2],
        [1, 0, 0],
        [2, 0.75, 0],
      ]))
        take(
          world.set(flight[0], {
            kind: "emit",
            grains: [{ number, at: point(x), velocity: velocity(vx) }],
          }),
        );
      const left = present(read().member(0)),
        middle = present(read().member(1)),
        right = present(read().member(2));
      take(world.time.advance(1));
      close(present(read().get(middle)).x, 0.5);
      close(present(read().velocity(middle)).xPerSecond, 0);
      take(world.set(flight[0], { kind: "retire", id: right }));
      if (retireLeft) take(world.set(flight[0], { kind: "retire", id: left }));
      const step = world.time.advance(1);
      take(step);
      close(present(read().get(middle)).x, 1.5);
      close(present(read().velocity(middle)).xPerSecond, 4);
      assert.equal(present(read().wind?.(middle)).force.x.value, 8);
      assert.equal(step.transfers.filter((t) => t.kind === "load").length, 1);
      take(world.dispose());
    }
  }
});

test("custom trajectories retain their own seven-argument acceleration call", () => {
  let calls = 0;
  let policyProbes = 0;
  const custom = new Proxy(
    {
      accelerates: false,
      sample(t, x, y, vx, vy) {
        return { x: x + t * vx, y: y + t * vy, vx, vy };
      },
      acceleratedSample(...args) {
        assert.equal(this, custom);
        assert.equal(args.length, 7);
        const [t, x, y, vx, vy, ax, ay = 0] = args;
        calls++;
        return {
          x: x + t * (vx + (t * ax) / 2),
          y: y + t * (vy + (t * ay) / 2),
          vx: vx + t * ax,
          vy: vy + t * ay,
        };
      },
    },
    {
      getOwnPropertyDescriptor(target, key) {
        policyProbes++;
        if (typeof key === "symbol")
          throw Error("private capability unavailable");
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    },
  );
  const world = createTimedWorld(Symbol(), q("simulation ms", 500));
  const flight = take(
    world.edit((d) =>
      acceleratedFlight(d, Symbol(), custom, undefined, q("kg", 1)),
    ),
  );
  take(
    wind(
      world,
      flight,
      config([
        { id: Symbol(), field: velocityField({ sample: () => velocity(1) }) },
      ]),
    ),
  );
  take(
    world.set(flight[0], {
      kind: "emit",
      grains: [{ number: 0, at: point(0), velocity: velocity(0) }],
    }),
  );
  const read = () => take(world.read(flight[0]));
  const id = present(read().member(0));
  take(
    world.edit((d) =>
      d.submit(
        flight[2],
        "drive",
        {
          id,
          value: { frame: "world", x: q("m/s²", 2), y: q("m/s²", 0) },
        },
        captureGrainAcceleration,
      ),
    ),
  );
  take(world.time.advance(1));
  assert.ok(calls > 0);
  assert.equal(policyProbes, 0);
  close(present(read().get(id)).x, 0.375);
  close(present(read().velocity(id)).xPerSecond, 1.5);
  take(world.dispose());
});

test("ballistic cancellation retains the final velocity after independent loads", () => {
  const world = createTimedWorld(Symbol(), q("simulation ms", 1000));
  const motion = ballistic({
    frame: "world",
    x: q("m/s²", 2 ** 54),
    y: q("m/s²", 0),
  });
  const flight = take(
    world.edit((d) =>
      acceleratedFlight(d, Symbol(), motion, undefined, q("kg", 1)),
    ),
  );
  take(
    wind(
      world,
      flight,
      config(
        [{ id: Symbol(), field: velocityField({ sample: () => velocity(0) }) }],
        () => ({ frame: "world", x: q("N", 1), y: q("N", 0) }),
      ),
    ),
  );
  take(
    world.set(flight[0], {
      kind: "emit",
      grains: [{ number: 0, at: point(0), velocity: velocity(-(2 ** 54)) }],
    }),
  );
  const read = () => take(world.read(flight[0]));
  const id = present(read().member(0));
  take(
    world.edit((d) =>
      d.submit(
        flight[2],
        "drive",
        {
          id,
          value: { frame: "world", x: q("m/s²", 2), y: q("m/s²", 0) },
        },
        captureGrainAcceleration,
      ),
    ),
  );
  take(world.time.advance(1));
  assert.equal(present(read().velocity(id)).xPerSecond, 3);
  take(world.dispose());
});

test("wrapped ballistic methods retain their own acceleration behavior", () => {
  for (const proxy of [false, true]) {
    let calls = 0;
    const original = law.acceleratedSample;
    const wrap = (t, x, y, vx, vy, ax, ay) => {
      calls++;
      return original(t, x, y, vx, vy, 2 * ax, 2 * ay);
    };
    const acceleratedSample = proxy
      ? new Proxy(original, {
          apply(_target, _receiver, args) {
            return Reflect.apply(wrap, undefined, args);
          },
        })
      : wrap;
    const world = createTimedWorld(Symbol(), q("simulation ms", 500));
    const flight = take(
      world.edit((d) =>
        acceleratedFlight(
          d,
          Symbol(),
          { ...law, acceleratedSample },
          undefined,
          q("kg", 1),
        ),
      ),
    );
    take(
      wind(
        world,
        flight,
        config([
          { id: Symbol(), field: velocityField({ sample: () => velocity(1) }) },
        ]),
      ),
    );
    take(
      world.set(flight[0], {
        kind: "emit",
        grains: [{ number: 0, at: point(0), velocity: velocity(0) }],
      }),
    );
    const read = () => take(world.read(flight[0]));
    const id = present(read().member(0));
    take(
      world.edit((d) =>
        d.submit(
          flight[2],
          "drive",
          {
            id,
            value: { frame: "world", x: q("m/s²", 2), y: q("m/s²", 0) },
          },
          captureGrainAcceleration,
        ),
      ),
    );
    take(world.time.advance(1));
    assert.ok(calls > 0);
    close(present(read().get(id)).x, 0.75);
    close(present(read().velocity(id)).xPerSecond, 3);
    take(world.dispose());
  }
});

test("unrepresentable wind acceleration refuses before publishing and can be retried", () => {
  const { world, flight, read, emit } = scene(4000, 2);
  const source = (speed) => ({
    id: Symbol(),
    field: velocityField({ sample: () => velocity(speed) }),
  });
  const installed = take(
    wind(world, flight, config([source(Number.MIN_VALUE)])),
  );
  emit(0, 0);
  const id = present(read().member(0));
  const refused = world.time.elapse(q("host ms", 4000));
  assert.equal(refused.accepted, false);
  assert.equal(refused.transfers.length, 0);
  assert.equal(read().wind?.(id), undefined);
  assert.equal(present(read().get(id)).x, 0);
  take(installed.set(config([source(2)])));
  const retry = world.time.elapse(q("host ms", 0));
  take(retry);
  assert.equal(retry.transfers.filter((t) => t.kind === "load").length, 1);
  close(present(read().get(id)).x, 8);
  close(present(read().velocity(id)).xPerSecond, 4);
  take(world.dispose());
});

test("the wind owner can stop after either flight port is withdrawn", () => {
  for (const port of /** @type {const} */ ([1, 2])) {
    for (const coupled of [false, true]) {
      const world = createTimedWorld(Symbol(), q("simulation ms", 100));
      const flight = coupled
        ? take(
            discFlights(
              world,
              { scope: Symbol(), law, mass: q("kg", 1) },
              { scope: Symbol(), law, mass: q("kg", 1) },
              { radius: q("m", 0.125), restitution: 1 },
            ),
          ).first
        : take(
            world.edit((d) =>
              acceleratedFlight(d, Symbol(), law, undefined, q("kg", 1)),
            ),
          );
      const options = config(
        [{ id: Symbol(), field: velocityField({ sample: () => velocity(0) }) }],
        drag,
        "varying",
      );
      const installed = take(wind(world, flight, options));
      take(
        world.set(flight[0], {
          kind: "emit",
          grains: [{ number: 0, at: point(0), velocity: velocity(0) }],
        }),
      );
      take(world.time.advance(1));
      take(world.withdraw(flight[port]));
      assert.equal(installed.set(options).accepted, false);
      take(installed.set(undefined));
      assert.equal(installed.set(undefined).accepted, false);
      take(world.dispose());
    }
  }
});

test("wind samples the supplied traversal coordinates without looking up each row again", () => {
  for (const count of [108, 216]) {
    let lookups = 0;
    class ScanningRows {
      rows;
      constructor(rows = new Map()) {
        this.rows = rows;
      }
      copy() {
        return new ScanningRows(new Map(this.rows));
      }
      get(name, into) {
        lookups++;
        const row = this.rows.get(name);
        if (!row) return;
        if (!into) return { ...row };
        into.x = row.x;
        into.y = row.y;
        return into;
      }
      visit(read) {
        for (const [name, { x, y }] of this.rows) read(name, x, y);
      }
      put(name, x, y) {
        this.rows.set(name, { x, y });
      }
      remove(name) {
        this.rows.delete(name);
      }
    }
    const world = createTimedWorld(Symbol(), q("simulation ms", 100));
    const flight = take(
      world.edit((d) =>
        acceleratedFlight(d, Symbol(), law, new ScanningRows(), q("kg", 1)),
      ),
    );
    take(
      wind(
        world,
        flight,
        config([
          { id: Symbol(), field: velocityField({ sample: () => velocity(0) }) },
        ]),
      ),
    );
    take(
      world.set(flight[0], {
        kind: "emit",
        grains: Array.from({ length: count }, (_, number) => ({
          number,
          at: point(number),
          velocity: velocity(0),
        })),
      }),
    );
    lookups = 0;
    take(world.time.advance(1));
    assert.equal(lookups, 0);
    take(world.dispose());
  }
});

test("contact support uses the same three acceleration terms as free flight", () => {
  for (const coupled of [false, true]) {
    const world = createTimedWorld(Symbol(), q("simulation ms", 125));
    const motion = ballistic({
      frame: "world",
      x: q("m/s²", 2 ** 54),
      y: q("m/s²", 0),
    });
    /** @type {WindFlight} */
    let first;
    /** @type {WindFlight} */
    let second;
    if (coupled) {
      const pair = take(
        discFlights(
          world,
          { scope: Symbol(), law: motion, mass: q("kg", 1) },
          { scope: Symbol(), law: motion, mass: q("kg", 1) },
          { radius: q("m", 0.125), restitution: 1 },
        ),
      );
      first = pair.first;
      second = pair.second;
    } else {
      first = take(
        world.edit((d) =>
          acceleratedFlight(d, Symbol(), motion, undefined, q("kg", 1)),
        ),
      );
      take(discs(world, first, { radius: q("m", 0.125), restitution: 1 }));
      second = first;
    }
    const source = {
      id: Symbol(),
      field: velocityField({ sample: (at) => velocity(at.x === 0 ? 1 : -1) }),
    };
    take(wind(world, first, config([source])));
    if (coupled) take(wind(world, second, config([source])));
    const emit = (flight, number, x) =>
      take(
        world.set(flight[0], {
          kind: "emit",
          grains: [{ number, at: point(x), velocity: velocity(0) }],
        }),
      );
    emit(first, 0, 0);
    emit(second, 1, 0.25);
    const a = present(take(world.read(first[0])).member(0));
    const b = present(take(world.read(second[0])).member(1));
    take(
      world.edit((d) => {
        for (const [flight, id] of /** @type {const} */ ([
          [first, a],
          [second, b],
        ]))
          d.submit(
            flight[2],
            "cancel base",
            {
              id,
              value: {
                frame: "world",
                x: q("m/s²", -(2 ** 54)),
                y: q("m/s²", 0),
              },
            },
            captureGrainAcceleration,
          );
      }),
    );
    const step = world.time.advance(1);
    take(step);
    assert.equal(step.transfers.filter((t) => t.kind === "load").length, 2);
    const support = present(
      step.transfers.find((t) => t.source === "disc support"),
    );
    const payment = /** @type {import("../src/index.js").DiscImpulse} */ (
      support.amount
    );
    assert.equal(Math.hypot(payment.x, payment.y), 0.125);
    close(present(take(world.read(first[0])).get(a)).x, 0);
    close(present(take(world.read(second[0])).get(b)).x, 0.25);
    take(world.dispose());
  }
});
