import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register(new URL("./spatial-loader.mjs", import.meta.url));
const {
  ballistic,
  captureGrainAcceleration,
  cohesion,
  createTimedWorld,
  discs,
  interact,
  interactingFlight,
} = await import("@promptctl/candymotion");
/** @template {string} U @param {U} unit @param {number} value */
const q = (unit, value) => ({ unit, value });
/** @returns {import("../src/index.js").Acceleration} */
const acceleration = (x, y = 0) => ({
  frame: "world",
  x: q("m/s²", x),
  y: q("m/s²", y),
});
const law = ballistic(acceleration(0));
/** @returns {import("../src/index.js").Launch} */
const launch = (number, x, y = 0) => ({
  number,
  at: { frame: "world", x, y },
  velocity: { frame: "world", xPerSecond: 0, yPerSecond: 0 },
});
/** @template T @param {import("../src/index.js").Outcome<T>} outcome @returns {T} */
const take = (outcome) => {
  if (!outcome.accepted) throw Error(outcome.cause);
  return outcome.result;
};
/** @template T @param {() => T} run @returns {[T, {indexVisits: number, candidates: number, evaluations: number, writes: number, cachedPairs: number, networkVisits: number}]} */
function sample(run) {
  const work = {
    indexVisits: 0,
    candidates: 0,
    evaluations: 0,
    writes: 0,
    cachedPairs: 0,
    networkVisits: 0,
  };
  globalThis.__impactWork = work;
  try {
    return [run(), work];
  } finally {
    delete globalThis.__impactWork;
  }
}
function setup(n, linked, triples = false, lowDamping = false) {
  const world = createTimedWorld(Symbol(), q("simulation ms", 125));
  const flight = () =>
    take(
      world.edit((d) =>
        interactingFlight(d, Symbol(), law, { mass: q("kg", 1) }),
      ),
    );
  const a = flight(),
    b = linked ? flight() : a;
  if (linked)
    take(
      world.edit((d) => {
        interact(d, a, b, cohesion());
      }),
    );
  else
    take(
      cohesion(
        world,
        a,
        lowDamping
          ? { pull: q("N/m", triples ? 2 : 4), damping: q("N s/m", 1) }
          : {},
      ),
    );
  const width = triples ? 3 : 2;
  const grains = Array.from({ length: n }, (_, i) =>
    launch(i, triples ? (i % 3) * 0.75 : i % 2, 5 * Math.floor(i / width)),
  );
  take(
    world.set(a[0], {
      kind: "emit",
      grains: linked ? grains.filter((g) => g.number % 2 === 0) : grains,
    }),
  );
  if (linked)
    take(
      world.set(b[0], {
        kind: "emit",
        grains: grains.filter((g) => g.number % 2 === 1),
      }),
    );
  take(world.time.advance(1));
  const read = (f) => take(world.read(f[0]));
  return { world, a, b, read };
}

test("actual spring solver work follows changed neighborhoods", (t) => {
  for (const linked of [false, true]) {
    const measurements = [];
    for (const n of [108, 216]) {
      const { world: w, a, b, read } = setup(n, linked);
      const [idle, quiet] = sample(() => w.time.advance(360000));
      take(idle);
      assert.deepEqual(quiet, {
        indexVisits: 0,
        candidates: 0,
        evaluations: 0,
        writes: 0,
        cachedPairs: 0,
        networkVisits: 0,
      });
      const id = read(b).member(1);
      assert.ok(id);
      take(
        w.edit((d) =>
          d.submit(
            b[2],
            "drive",
            { id, value: acceleration(16) },
            captureGrainAcceleration,
          ),
        ),
      );
      const [drive, driveWork] = sample(() => w.time.advance(1));
      take(drive);
      const [guard] = take(
        w.edit((d) => [
          d.connect(
            [
              {
                role: "grain",
                accepts: (
                  /** @type {import("../src/index.js").Flight} */ f,
                ) => {
                  const member = f.member(1);
                  return !!member && f.get(member)?.x === 1.125;
                },
              },
            ],
            { grain: b[0] },
          ),
        ]),
      );
      assert.ok(guard);
      const [refused, vetoWork] = sample(() =>
        w.time.elapse(q("host ms", 142)),
      );
      assert.equal(refused.accepted, false);
      take(w.withdraw(guard));
      const [retry, retryWork] = sample(() => w.time.elapse(q("host ms", 0)));
      take(retry);
      for (const work of [driveWork, vetoWork, retryWork]) {
        assert.ok(
          work.indexVisits < 3000 &&
            work.candidates < 30 &&
            work.evaluations <= 4 &&
            work.writes < 500,
          JSON.stringify(work),
        );
      }
      const first = read(a).member(0);
      assert.ok(first);
      assert.equal(read(a).get(first)?.x, 0.0703125);
      measurements.push([driveWork, vetoWork, retryWork]);
      take(w.dispose());
    }
    for (let i = 0; i < 3; i++) {
      const first = measurements[0]?.[i],
        second = measurements[1]?.[i];
      assert.ok(first && second);
      assert.ok(
        second.indexVisits <= first.indexVisits * 1.2 + 50,
        JSON.stringify(measurements),
      );
    }
    t.diagnostic(
      `${linked ? "linked" : "local"} 108→216: ${JSON.stringify(measurements)}`,
    );
  }
});

test("retirement, admission and balanced neighborhoods avoid distant force work", (t) => {
  const measurements = [];
  for (const n of [108, 216]) {
    const samples = [];
    for (const action of ["retire", "admit", "balanced"]) {
      const {
        world: w,
        a,
        read,
      } = setup(n, false, action === "balanced", true);
      const [, work] = sample(() => {
        const id = read(a).member(1);
        assert.ok(id);
        if (action === "retire") take(w.set(a[0], { kind: "retire", id }));
        if (action === "admit")
          take(w.set(a[0], { kind: "emit", grains: [launch(n, -1.25)] }));
        if (action === "balanced")
          take(
            w.edit((d) =>
              d.submit(
                a[2],
                "drive",
                { id, value: acceleration(16) },
                captureGrainAcceleration,
              ),
            ),
          );
        take(w.time.advance(1));
      });
      assert.ok(
        work.evaluations <= 6 &&
          work.candidates < 40 &&
          work.indexVisits < 4000,
        `${action}: ${JSON.stringify(work)}`,
      );
      samples.push(work);
      take(w.dispose());
    }
    measurements.push(samples);
  }
  for (let i = 0; i < 3; i++) {
    const first = measurements[0]?.[i],
      second = measurements[1]?.[i];
    assert.ok(first && second);
    assert.ok(
      second.indexVisits <= first.indexVisits * 1.2 + 50,
      JSON.stringify(measurements),
    );
  }
  t.diagnostic(
    `retire/admit/balanced 108→216: ${JSON.stringify(measurements)}`,
  );
});

// A balanced triangle needs all three edges when one vertex moves, even if
// those edges belong to different installations or independently owned links.
function triangles(n, layout, shortStep = false, switchContact = false) {
  const world = createTimedWorld(
    Symbol(),
    q("simulation ms", shortStep ? 125 : 100),
  );
  const make = () =>
    take(
      world.edit((d) =>
        interactingFlight(d, Symbol(), law, { mass: q("kg", 1) }),
      ),
    );
  const a = make(),
    b = make(),
    c = layout === "three" ? make() : b;
  const contact = switchContact
    ? take(discs(world, a, { radius: q("m", 0.125), restitution: 1 }))
    : undefined;
  /** @type {[ReturnType<typeof make>, ReturnType<typeof make>, ReturnType<typeof make>]} */
  const owners =
    layout === "ab" ? [a, a, b] : layout === "ac" ? [a, b, a] : [a, b, c];
  const options = {
    pull: q("N/m", 2),
    push: q("N/m", 4),
    damping: q("N s/m", shortStep ? 1 : 2),
  };
  const local =
    layout === "three" ? undefined : take(cohesion(world, a, options));
  const links = [];
  function link(first, second) {
    links.push(
      take(
        world.edit((d) => [interact(d, first, second, cohesion(options))]),
      )[0],
    );
  }
  link(a, b);
  if (layout === "three") {
    link(b, c);
    link(a, c);
  }
  for (const owner of new Set(owners)) {
    const grains = Array.from({ length: n }, (_, i) =>
      launch(i, (i % 3) * 0.75, Math.floor(i / 3) * 6),
    ).filter((_, i) => owners[i % 3] === owner);
    take(world.set(owner[0], { kind: "emit", grains }));
  }
  const read = (i) => {
    const owner = owners[i % 3];
    assert.ok(owner);
    return take(world.read(owner[0]));
  };
  const id = (i) => {
    const result = read(i).member(i);
    assert.ok(result);
    return result;
  };
  function motion(i, x, vx) {
    const point = read(i).get(id(i)),
      velocity = read(i).velocity(id(i));
    assert.ok(point && velocity);
    const actual = point.x,
      speed = velocity.xPerSecond;
    assert.ok(
      Math.abs(actual - x) < 1e-10,
      `${layout} position ${i}: ${actual} != ${x}`,
    );
    assert.ok(
      Math.abs(speed - vx) < 1e-10,
      `${layout} velocity ${i}: ${speed} != ${vx}`,
    );
  }
  const count = (report) =>
    report.transfers.filter((t) => t.source === "grain interaction").length;
  const first = world.time.advance(1);
  take(first);
  assert.equal(count(first), n);
  if (contact) {
    take(contact.stop());
    take(world.time.advance(1));
  }
  take(world.time.advance(360000));
  return { world, owners, local, links, read, id, motion, count };
}

test("connected spring components wake across three owners and mixed installations", (t) => {
  for (const layout of ["ab", "ac", "three"]) {
    const measurements = [];
    for (const n of [108, 216]) {
      const s = triangles(n, layout);
      const id = s.id(1);
      take(
        s.world.edit((d) =>
          d.submit(
            s.owners[1][2],
            "drive",
            { id, value: acceleration(4) },
            captureGrainAcceleration,
          ),
        ),
      );
      const [drive, driveWork] = sample(() => s.world.time.advance(1));
      take(drive);
      s.motion(1, 0.77, 0.4);
      const [guard] = take(
        s.world.edit((d) => [
          d.connect(
            [
              {
                role: "grain",
                accepts: (/** @type {import("../src/index.js").Flight} */ f) =>
                  f.get(id)?.x === 0.77,
              },
            ],
            { grain: s.owners[1][0] },
          ),
        ]),
      );
      assert.ok(guard);
      const [refused, vetoWork] = sample(() =>
        s.world.time.elapse(q("host ms", 113)),
      );
      assert.equal(refused.accepted, false);
      assert.equal(s.count(refused), 0);
      take(s.world.withdraw(guard));
      const [retry, retryWork] = sample(() =>
        s.world.time.elapse(q("host ms", 0)),
      );
      take(retry);
      assert.equal(s.count(retry), 3);
      s.motion(0, 0.0088, 0.088);
      s.motion(1, 0.7924, 0.224);
      s.motion(2, 1.5088, 0.088);
      for (let i = 3; i < n; i++) s.motion(i, (i % 3) * 0.75, 0);
      for (const work of [driveWork, vetoWork, retryWork]) {
        assert.ok(
          work.cachedPairs <= 3 && work.networkVisits <= 3,
          JSON.stringify(work),
        );
        assert.ok(
          work.indexVisits < 6000 && work.evaluations <= 6,
          JSON.stringify(work),
        );
      }
      measurements.push([driveWork, vetoWork, retryWork]);
      take(s.world.dispose());
    }
    for (let i = 0; i < 3; i++) {
      const first = measurements[0]?.[i],
        second = measurements[1]?.[i];
      assert.ok(first && second);
      assert.ok(
        second.indexVisits <= first.indexVisits * 1.2 + 100,
        JSON.stringify(measurements),
      );
    }
    t.diagnostic(`${layout} 108→216: ${JSON.stringify(measurements)}`);
  }
});

test("spring topology changes during refusal wake untouched rows", () => {
  for (const layout of ["ab", "ac", "three"]) {
    const s = triangles(9, layout);
    const id = s.id(1);
    take(
      s.world.edit((d) =>
        d.submit(
          s.owners[1][2],
          "drive",
          { id, value: acceleration(4) },
          captureGrainAcceleration,
        ),
      ),
    );
    take(s.world.time.advance(1));
    const [guard] = take(
      s.world.edit((d) => [
        d.connect(
          [
            {
              role: "grain",
              accepts: (/** @type {import("../src/index.js").Flight} */ f) =>
                f.get(id)?.x === 0.77,
            },
          ],
          {
            grain: s.owners[1][0],
          },
        ),
      ]),
    );
    assert.ok(guard);
    assert.equal(s.world.time.elapse(q("host ms", 100)).accepted, false);
    take(s.world.withdraw(guard));
    const link = s.links[0];
    assert.ok(link);
    take(s.world.withdraw(link));
    const retry = s.world.time.elapse(q("host ms", 0));
    take(retry);
    if (layout === "three") {
      s.motion(3, 0.01, 0.1);
      s.motion(4, 0.74, -0.1);
      s.motion(5, 1.5, 0);
    } else if (layout === "ab") {
      s.motion(3, -0.01, -0.1);
      s.motion(4, 0.76, 0.1);
      s.motion(5, 1.5, 0);
    } else {
      s.motion(3, 0.01, 0.1);
      s.motion(4, 0.75, 0);
      s.motion(5, 1.49, -0.1);
    }
    take(s.world.dispose());
  }
});

test("a third linked edge contributes when only the middle grain moves", () => {
  for (const layout of ["ab", "ac", "three"]) {
    const s = triangles(9, layout, true);
    const id = s.id(1);
    take(
      s.world.edit((d) =>
        d.submit(
          s.owners[1][2],
          "drive",
          { id, value: acceleration(16) },
          captureGrainAcceleration,
        ),
      ),
    );
    take(s.world.time.advance(1));
    s.motion(1, 0.875, 2);
    const [next, work] = sample(() => s.world.time.advance(1));
    take(next);
    assert.equal(s.count(next), 3);
    assert.ok(
      work.cachedPairs <= 3 && work.networkVisits === 3,
      JSON.stringify(work),
    );
    s.motion(0, 0.0390625, 0.3125);
    s.motion(1, 1.046875, 1.375);
    s.motion(2, 1.5390625, 0.3125);
    for (let i = 3; i < 9; i++) s.motion(i, (i % 3) * 0.75, 0);
    take(s.world.dispose());
  }
});

test("switching off disc contact restores sparse spring work", () => {
  for (const layout of ["ab", "ac", "three"]) {
    const s = triangles(12, layout, false, true);
    const id = s.id(1);
    take(
      s.world.edit((d) =>
        d.submit(
          s.owners[1][2],
          "drive",
          { id, value: acceleration(4) },
          captureGrainAcceleration,
        ),
      ),
    );
    const [drive, first] = sample(() => s.world.time.advance(1));
    take(drive);
    assert.equal(s.count(drive), 0);
    const [next, second] = sample(() => s.world.time.advance(1));
    take(next);
    assert.equal(s.count(next), 3);
    assert.ok(
      first.cachedPairs <= 3 &&
        second.cachedPairs <= 3 &&
        second.networkVisits === 3,
      JSON.stringify({ first, second }),
    );
    for (let i = 3; i < 12; i++) s.motion(i, (i % 3) * 0.75, 0);
    take(s.world.dispose());
  }
});

test("retirement and reuse during refusal preserve the other spring lives", () => {
  for (const layout of ["ab", "ac", "three"]) {
    const s = triangles(9, layout);
    const driven = s.id(1);
    take(
      s.world.edit((d) =>
        d.submit(
          s.owners[1][2],
          "drive",
          { id: driven, value: acceleration(4) },
          captureGrainAcceleration,
        ),
      ),
    );
    take(s.world.time.advance(1));
    const [guard] = take(
      s.world.edit((d) => [
        d.connect(
          [
            {
              role: "grain",
              accepts: (/** @type {import("../src/index.js").Flight} */ f) =>
                f.get(driven)?.x === 0.77,
            },
          ],
          { grain: s.owners[1][0] },
        ),
      ]),
    );
    assert.ok(guard);
    assert.equal(s.world.time.elapse(q("host ms", 100)).accepted, false);
    take(s.world.withdraw(guard));
    const retired = s.id(7),
      owner = s.owners[1];
    take(s.world.set(owner[0], { kind: "retire", id: retired }));
    take(s.world.set(owner[0], { kind: "emit", grains: [launch(7, 10, 12)] }));
    assert.notEqual(s.id(7), retired);
    const retry = s.world.time.elapse(q("host ms", 0));
    take(retry);
    s.motion(6, 0.01, 0.1);
    s.motion(7, 10, 0);
    s.motion(8, 1.49, -0.1);
    for (let i = 3; i < 6; i++) s.motion(i, (i % 3) * 0.75, 0);
    take(s.world.dispose());
  }
});

test("cohesion rejects supplied nulls and missing installation endpoints", () => {
  const world = createTimedWorld(Symbol(), q("simulation ms", 100));
  const flight = take(
    world.edit((d) =>
      interactingFlight(d, Symbol(), law, { mass: q("kg", 1) }),
    ),
  );
  const before = take(world.read(flight[0]));
  const wake = world.time.wake;
  for (const options of [
    null,
    ...["spacing", "reach", "pull", "push", "damping"].map((key) => ({
      [key]: null,
    })),
  ]) {
    assert.throws(
      () => Reflect.apply(cohesion, undefined, [options]),
      TypeError,
    );
    const refused = Reflect.apply(cohesion, undefined, [
      world,
      flight,
      options,
    ]);
    assert.equal(refused.accepted, false);
    assert.equal(take(world.read(flight[0])), before);
    assert.equal(world.time.wake, wake);
  }
  for (const args of [
    [world, undefined],
    [world, undefined, {}],
  ]) {
    assert.equal(Reflect.apply(cohesion, undefined, args).accepted, false);
    assert.equal(take(world.read(flight[0])), before);
    assert.equal(world.time.wake, wake);
  }
  assert.ok(cohesion());
  assert.ok(cohesion(undefined));
  const reads = new Map();
  const options = Object.fromEntries(
    ["spacing", "reach", "pull", "push", "damping"].map((key) => [
      key,
      undefined,
    ]),
  );
  const observed = new Proxy(options, {
    get(target, key, receiver) {
      reads.set(key, (reads.get(key) ?? 0) + 1);
      return Reflect.get(target, key, receiver);
    },
  });
  assert.ok(cohesion(observed));
  assert.deepEqual([...reads.values()], [1, 1, 1, 1, 1]);
  const installed = take(cohesion(world, flight, undefined));
  take(installed.stop());
  take(world.dispose());
});

test("dense local batches do not depend on the function argument limit", () => {
  const n = 512;
  for (const spring of [false, true]) {
    const world = createTimedWorld(Symbol(), q("simulation ms", 10));
    /** @type {import("../src/index.js").GrainInteraction} */
    const interaction = {
      range: q("m", 1.25),
      impulse() {
        return { frame: "world", unit: "N s", x: 1e-8, y: 0 };
      },
    };
    const flight = take(
      world.edit((d) =>
        interactingFlight(d, Symbol(), law, {
          mass: q("kg", 1),
          interaction: spring ? undefined : interaction,
        }),
      ),
    );
    if (spring)
      take(
        cohesion(world, flight, {
          reach: q("m", 1.25),
          pull: q("N/m", 1),
          push: q("N/m", 1),
          damping: q("N s/m", 0),
        }),
      );
    take(
      world.set(flight[0], {
        kind: "emit",
        grains: Array.from({ length: n }, (_, i) => launch(i, i / 1024)),
      }),
    );
    const tick = world.time.advance(1);
    take(tick);
    assert.equal(
      tick.transfers.filter((t) => t.source === "grain interaction").length,
      (n * (n - 1)) / 2,
    );
    take(world.dispose());
  }
});
