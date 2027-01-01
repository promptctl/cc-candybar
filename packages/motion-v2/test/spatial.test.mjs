import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register(new URL("./spatial-loader.mjs", import.meta.url));
const {
  ballistic,
  captureGrainAcceleration,
  cohesion,
  createTimedWorld,
  interact,
  interactingFlight,
} = await import("@promptctl/candymotion");
/** @template {string} U @param {U} unit @param {number} value */
const q = (unit, value) => ({ unit, value });
/** @returns {import("@promptctl/candymotion").Acceleration} */
const acceleration = (x, y = 0) => ({
  frame: "world",
  x: q("m/s²", x),
  y: q("m/s²", y),
});
const law = ballistic(acceleration(0));
/** @returns {import("@promptctl/candymotion").Launch} */
const launch = (number, x, y = 0) => ({
  number,
  at: { frame: "world", x, y },
  velocity: { frame: "world", xPerSecond: 0, yPerSecond: 0 },
});
/** @template T @param {import("@promptctl/candymotion").Outcome<T>} outcome @returns {T} */
const take = (outcome) => {
  if (!outcome.accepted) throw Error(outcome.cause);
  return outcome.result;
};
/** @template T @param {() => T} run @returns {[T, {indexVisits: number, candidates: number, evaluations: number, writes: number}]} */
function sample(run) {
  const work = { indexVisits: 0, candidates: 0, evaluations: 0, writes: 0 };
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
                  /** @type {import("@promptctl/candymotion").Flight} */ f,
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
