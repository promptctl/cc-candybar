import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { register } from "node:module";
import test from "node:test";

// The packed-consumer runner copies the measurement loader next to this file.
// Local runs use the same loader from the package's engineering tests.
const local = new URL("./spatial-loader.mjs", import.meta.url);
register(
  existsSync(local)
    ? local
    : new URL("../../test/spatial-loader.mjs", import.meta.url),
);
const {
  ballistic,
  captureGrainAcceleration,
  cohesion,
  createTimedWorld,
  discs,
  interactingFlight,
} = await import("@promptctl/candymotion");

function take(outcome) {
  assert.ok(outcome.accepted, outcome.cause);
  return outcome.result;
}

function measure(run) {
  const spatial = {
    indexVisits: 0,
    candidates: 0,
    evaluations: 0,
    writes: 0,
    cachedPairs: 0,
    networkVisits: 0,
  };
  const copies = { bytes: 0 },
    discs = [];
  globalThis.__impactWork = spatial;
  globalThis.__impactCopyWork = copies;
  globalThis.__impactDiscWork = discs;
  try {
    return { result: run(), spatial, copies, discs };
  } finally {
    delete globalThis.__impactWork;
    delete globalThis.__impactCopyWork;
    delete globalThis.__impactDiscWork;
  }
}

// Exhaustive linear sweep is the independent control for these zero gravity
// samples. Count each pair once, including contacts exactly at the end.
function exhaustive(rows, seconds, diameter) {
  let tested = 0,
    hits = 0;
  for (let i = 0; i < rows.length; i++)
    for (let j = i + 1; j < rows.length; j++) {
      tested++;
      const a = rows[i],
        b = rows[j];
      const x = b.x - a.x,
        y = b.y - a.y,
        vx = b.vx - a.vx,
        vy = b.vy - a.vy;
      const speed2 = vx * vx + vy * vy;
      const t = speed2
        ? Math.max(0, Math.min(seconds, -(x * vx + y * vy) / speed2))
        : 0;
      if ((x + t * vx) ** 2 + (y + t * vy) ** 2 <= diameter ** 2) hits++;
    }
  return { tested, hits };
}

test("installed sparse and dense contact work agrees with an exhaustive sweep", (t) => {
  const results = [];
  for (const n of [108, 216])
    for (const dense of [false, true]) {
      const world = createTimedWorld(Symbol(), {
        unit: "simulation ms",
        value: 10,
      });
      const zero = { unit: "m/s²", value: 0 };
      const law = ballistic({ frame: "world", x: zero, y: zero });
      try {
        const ports = take(
          world.edit((d) =>
            interactingFlight(d, Symbol(), law, {
              mass: { unit: "kg", value: 1 },
            }),
          ),
        );
        take(
          discs(world, ports, {
            radius: { unit: "m", value: 0.055 },
            restitution: 1,
          }),
        );
        const rows = Array.from({ length: n }, (_, i) => ({
          x: (i % 2) * (dense ? 0.115 : 0.5),
          y: 3 * Math.floor(i / 2),
          vx: i % 2 ? -1 : 1,
          vy: 0,
        }));
        take(
          world.set(ports[0], {
            kind: "emit",
            grains: rows.map((r, number) => ({
              number,
              at: { frame: "world", x: r.x, y: r.y },
              velocity: { frame: "world", xPerSecond: r.vx, yPerSecond: r.vy },
            })),
          }),
        );
        const control = exhaustive(rows, 0.01, 0.11);
        const work = measure(() => world.time.advance(1));
        const report = work.result;
        assert.ok(report.accepted, report.cause);
        const impacts = report.transfers.filter(
          (t) => t.source === "disc impact",
        ).length;
        assert.equal(impacts, control.hits);
        assert.equal(control.hits, dense ? n / 2 : 0);
        assert.ok(work.discs.length > 0);
        const swept = work.discs.reduce((sum, w) => sum + w.sweptPairs, 0);
        const candidates = work.discs.reduce(
          (sum, w) => sum + w.candidatePairs,
          0,
        );
        assert.ok(swept < control.tested && candidates < control.tested);
        results.push({
          n,
          dense,
          control,
          impacts,
          swept,
          candidates,
          spatial: work.spatial,
          copiedPositionBytes: work.copies.bytes,
          solver: work.discs,
        });
      } finally {
        take(world.dispose());
      }
    }
  t.diagnostic(JSON.stringify(results));
});

test("an unrelated sleeping population does not become active neighborhood work", (t) => {
  const results = [];
  for (const n of [108, 216]) {
    const world = createTimedWorld(Symbol(), {
      unit: "simulation ms",
      value: 10,
    });
    const zero = { unit: "m/s²", value: 0 };
    try {
      const ports = take(
        world.edit((d) =>
          interactingFlight(
            d,
            Symbol(),
            ballistic({ frame: "world", x: zero, y: zero }),
            { mass: { unit: "kg", value: 1 } },
          ),
        ),
      );
      take(
        cohesion(world, ports, {
          spacing: { unit: "m", value: 0.2 },
          reach: { unit: "m", value: 0.65 },
          pull: { unit: "N/m", value: 2 },
          push: { unit: "N/m", value: 4 },
          damping: { unit: "N s/m", value: 0.4 },
        }),
      );
      take(
        world.set(ports[0], {
          kind: "emit",
          grains: Array.from({ length: n }, (_, number) => ({
            number,
            at: {
              frame: "world",
              x: number < 2 ? number * 0.2 : 100 + 3 * number,
              y: 0,
            },
            velocity: { frame: "world", xPerSecond: 0, yPerSecond: 0 },
          })),
        }),
      );
      assert.ok(world.time.advance(1).accepted);
      const quiet = measure(() => world.time.advance(360000));
      assert.ok(quiet.result.accepted);
      assert.deepEqual(quiet.spatial, {
        indexVisits: 0,
        candidates: 0,
        evaluations: 0,
        writes: 0,
        cachedPairs: 0,
        networkVisits: 0,
      });
      const flight = take(world.read(ports[0])),
        driven = flight.member(0),
        sleeper = flight.member(n - 1);
      assert.ok(driven && sleeper);
      const still = flight.get(sleeper);
      take(
        world.edit((d) =>
          d.submit(
            ports[2],
            "drive",
            {
              id: driven,
              value: {
                frame: "world",
                x: { unit: "m/s²", value: 16 },
                y: zero,
              },
            },
            captureGrainAcceleration,
          ),
        ),
      );
      const first = measure(() => world.time.advance(1));
      const next = measure(() => world.time.advance(1));
      assert.ok(first.result.accepted && next.result.accepted);
      const after = take(world.read(ports[0]));
      assert.deepEqual(after.get(sleeper), still);
      assert.ok(after.get(driven).x > flight.get(driven).x);
      assert.ok(next.spatial.evaluations > 0 && next.spatial.evaluations < n);
      results.push({
        n,
        quiet: quiet.spatial,
        first: first.spatial,
        next: next.spatial,
        copiedPositionBytes: first.copies.bytes + next.copies.bytes,
      });
    } finally {
      take(world.dispose());
    }
  }
  assert.equal(results[0].next.evaluations, results[1].next.evaluations);
  t.diagnostic(JSON.stringify(results));
});
