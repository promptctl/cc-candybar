import { livePlate } from "./build/live.js";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { loadRapier } from "@promptctl/candymotion/rapier";
import { check, near } from "./build/measure.js";
import { movingJoint, neonStar, sleepingWork } from "./build/rigid-controls.js";
import {
  costProof,
  fieldAndThresholdControls,
  pairControl,
} from "./build/particle-controls.js";
import { replayStudy } from "./build/replay.js";
import { stockOf } from "./build/stock.js";
import { createStudy } from "./build/study.js";

const R = await loadRapier();
mkdirSync("evidence", { recursive: true });
const write = (name, data, pretty = false) =>
  writeFileSync(
    `evidence/${name}.json`,
    JSON.stringify(data, null, pretty ? 2 : undefined) + "\n",
  );

function hostClock() {
  let time = 0;
  let timer;
  return {
    now: () => time,
    schedule(delay, wake) {
      assert.equal(timer, undefined, "only one physical deadline");
      timer = { at: time + delay, wake };
      return () => {
        timer = undefined;
      };
    },
    runTo(predicate) {
      for (let n = 0; !predicate(); n++) {
        assert.ok(
          n < 3000 && timer,
          "clock stopped before the expected witness",
        );
        const due = timer;
        timer = undefined;
        time = due.at;
        due.wake();
      }
    },
  };
}

test("the live host preserves physics across the view lifetime and rate", () => {
  let baseline;
  for (const speed of [1, 0.045]) {
    const host = hostClock();
    const draws = [];
    const reports = [];
    const app = livePlate(R, "ring", host, (status) => {
      reports.push(status.tick);
      if (status.tick === 1) throw Error("broken status observer");
    });
    app.setRate(speed);
    const close = app.observe((read) => draws.push([read.tick, read.revision]));
    const error = Error("broken optional view");
    const bad = app.observe((read) => {
      if (read.tick === 1) throw error;
    });
    app.play(true);
    host.runTo(() => app.status().tick >= 2);
    assert.equal(bad.failure, error);
    assert.equal(reports.at(-1), 1);
    close.unsubscribe();
    const before = draws.length;
    assert.ok(
      before >= 3,
      "the attached view missed advancing accepted frames",
    );
    host.runTo(() => !!app.status().failure);
    assert.equal(app.status().tick, 3);
    assert.equal(app.status().backlog, 1);
    assert.equal(app.status().repair, "split");
    app.retry();
    host.runTo(() => app.status().tick >= 8);
    assert.equal(draws.length, before);
    const current = app.study.snapshot();
    assert.equal(current.tick, 8);
    const physical = app.study.life.normalize(current);
    if (baseline) assert.deepEqual(physical, baseline);
    else baseline = physical;
    assert.ok(
      current.dust.rows.some(
        (row) => row.id === app.study.world.read(app.study.a).result.member(9),
      ),
    );
    const reopened = app.observe((read) =>
      draws.push([read.tick, read.revision]),
    );
    assert.deepEqual(draws.at(-1), [current.tick, current.revision]);
    host.runTo(() => !!app.status().failure);
    assert.equal(app.status().tick, 8);
    assert.equal(app.status().backlog, 1);
    assert.equal(app.status().repair, "pair");
    app.retry();
    assert.equal(app.status().tick, 9);
    assert.equal(app.status().backlog, 0);
    const pulsed = app.study.snapshot();
    const dust = app.study.world.read(app.study.a).result.member(0);
    const peer = app.study.world.read(app.study.b).result.member(0);
    near(
      pulsed.dust.rows.find((row) => row.id === dust).x,
      0.006,
      1e-12,
      "dust drifts during pulse",
    );
    near(
      pulsed.peer.rows.find((row) => row.id === peer).x,
      0.497,
      1e-12,
      "peer drifts during pulse",
    );
    host.runTo(() => app.status().rest);
    const rest = app.study.snapshot();
    assert.equal(rest.right.sleeping, true);
    app.strike();
    host.runTo(() => app.status().tick > rest.tick);
    const after = app.study.snapshot();
    assert.equal(after.right.id, rest.right.id);
    assert.equal(after.native.advances, rest.native.advances + 1);
    assert.equal(after.right.sleeping, false);
    reopened.unsubscribe();
    app.stop();
  }
});

test("moving fixed and pin controls, and an atomic neon seam opening", () => {
  const fixed = movingJoint(R, "fasten");
  const pin = movingJoint(R, "pin");
  const failed = neonStar(R, true).result;
  const clean = neonStar(R, false).result;
  assert.deepEqual(failed.loaded, clean.loaded);
  assert.deepEqual(failed.paths, clean.paths);
  assert.equal(failed.overload.failure.pull.value, 12);
  assert.deepEqual(
    failed.paths.map((p) => [p.tick, p.cyan.x, p.amber.x]),
    failed.noTrails.map((p) => [p.tick, ...p.points.map((pt) => pt.x)]),
  );
  write(
    "rigid-controls",
    {
      fixed,
      pin,
      star: failed,
      cleanStarWork: clean.counts,
      sleepingWork: [0, 32, 64].map((n) => sleepingWork(R, n)),
    },
    true,
  );
});

test("pair delivery precedes flight and public work follows locality at two sizes", () => {
  const refused = pairControl(true);
  const clean = pairControl(false);
  assert.deepEqual(
    refused.measurements.afterPulse,
    clean.measurements.afterPulse,
  );
  assert.deepEqual(
    refused.measurements.afterCoast,
    clean.measurements.afterCoast,
  );
  const cost = [108, 216].flatMap((size) =>
    [false, true].map((dense) => costProof(size, dense)),
  );
  assert.deepEqual(
    cost.map((c) => c.transfers),
    [1, 9, 1, 18],
  );
  assert.deepEqual(
    cost.map((c) => c.interval.writes),
    [1, 9, 1, 18],
  );
  assert.deepEqual(
    cost.map((c) => c.counts.indexedRows),
    [107, 107, 215, 215],
  );
  assert.deepEqual(
    cost.map((c) => c.interval.visits),
    [107, 107, 215, 215],
  );
  write(
    "particle-controls",
    { refused, clean, spatial: fieldAndThresholdControls(), cost },
    true,
  );
});

test("field readers follow their elected grain independently of its population", () => {
  for (const stock of ["ring", "offset"]) {
    const study = createStudy(R, stock);
    const { world, fieldHandlers } = study;
    const calls = [];
    const watching = world.trace([], (event) => {
      if (event.cause.kind === "interval") {
        calls.push(
          fieldHandlers.map((reader) => event.evaluated.includes(reader)),
        );
      }
    });
    assert.ok(watching.accepted);
    for (let i = 0; i < 3; i++) {
      const result = world.time.advance(1);
      assert.ok(result.accepted);
      assert.ok(
        result.transfers.every((t) => !t.source.includes("acceleration")),
      );
    }
    assert.deepEqual(calls[0], [true, true, true, true, true, true]);
    assert.deepEqual(
      calls.slice(1),
      Array.from({ length: 2 }, () => [false, true, false, false, false, true]),
    );
    watching.result.unsubscribe();
    assert.ok(world.dispose().accepted);
  }
});

test("two physical variants replay with identical accepted history across rates and clients", () => {
  const summaries = {};
  const display = {};
  for (const variant of ["ring", "offset"]) {
    const base = replayStudy(R, variant, "headless");
    const presentation = [base.presentation];
    for (const mode of ["one", "two", "irregular", "slow", "rate change"]) {
      const replay = replayStudy(R, variant, mode);
      assert.deepEqual(
        replay.physical,
        base.physical,
        `${variant}/${mode} changed physical trace`,
      );
      presentation.push(replay.presentation);
    }
    const matrix = [];
    for (const mode of ["headless", "one", "two", "irregular"]) {
      for (const playback of ["normal", "slow", "switch"]) {
        const existing = presentation.find(
          (p) => p.mode === mode && p.playback === playback,
        );
        if (existing) {
          matrix.push(existing);
          continue;
        }
        const replay = replayStudy(R, variant, mode, 360_000, playback);
        assert.deepEqual(
          replay.physical,
          base.physical,
          `${variant}/${mode}/${playback} changed physical trace`,
        );
        matrix.push(replay.presentation);
      }
    }
    const uninterrupted = replayStudy(
      R,
      variant,
      "headless",
      360_000,
      "normal",
      true,
    );
    const state = (run) =>
      run.physical.accepted.map(({ revision, native, ...reading }) => reading);
    const amounts = (run) =>
      run.physical.receipts.map(
        ({ kind, source, interval, amount, from, to, receivers }) => ({
          kind,
          source,
          interval,
          amount,
          from,
          to,
          receivers,
        }),
      );
    assert.deepEqual(
      state(uninterrupted),
      state(base),
      "recovery changed the physical future",
    );
    assert.deepEqual(
      amounts(uninterrupted),
      amounts(base),
      "recovery changed accepted exchange amounts or recipients",
    );
    const recovery = {
      acceptedSamplesCompared: state(base).length,
      acceptedPaymentsCompared: amounts(base).length,
      uninterruptedWork: uninterrupted.physical.work,
      recoveredWork: base.physical.work,
    };
    const shortQuiet = replayStudy(R, variant, "headless", 1);
    assert.deepEqual(shortQuiet.quietCheck.counts, base.quietCheck.counts);
    assert.equal(
      base.quietCheck.quietTick - shortQuiet.quietCheck.quietTick,
      359_999,
    );
    assert.deepEqual(shortQuiet.quietCheck.woken, base.quietCheck.woken);
    assert.deepEqual(shortQuiet.physical.work, base.physical.work);
    const count = presentation.map((m) => m.draws.length);
    assert.equal(count[0], 0);
    assert.equal(count[2], 2 * count[1]);
    assert.ok(count[3] < count[1]);
    assert.equal(count[4], 0);
    write(`plate-${variant}`, {
      ...base.physical,
      presentation,
      matrix,
      recovery,
      quiet: {
        one: shortQuiet.quietCheck,
        long: base.quietCheck,
      },
    });
    const cp = base.physical.checkpoints;
    summaries[variant] = {
      draws: count,
      rest: base.quietCheck.restTick,
      advances: base.physical.work.native.advances,
      crossing: cp["field crossing"],
      masses: cp["split accounting"].masses.map((m) => m.mass),
      born: cp["birth independent calculation"].entry,
      unread: cp["quiet kept unread contacts"],
    };
    const stock = stockOf(variant);
    const contours = (region, centre) =>
      region.contours.map((c) =>
        c.map((p) => [p.x - centre.x, p.y - centre.y]),
      );
    const scenes = {
      carrier: contours(stock.source, stock.parentMass.centroid),
      hinge: contours(stock.left.region, stock.leftMass.centroid),
      marked: contours(stock.right.region, stock.rightMass.centroid),
      cut: stock.spec.cutX,
      mark: { x: stock.ink.x, y: stock.ink.y },
    };
    display[variant] = {
      scenes,
      accepted: base.physical.accepted,
      checkpoints: cp,
      summary: summaries[variant],
    };
  }
  assert.deepEqual(summaries.ring.masses, [6, 6]);
  assert.deepEqual(summaries.offset.masses, [7.5, 10.5]);
  check(
    summaries.ring.crossing.tick > summaries.offset.crossing.tick,
    "different field coverage should change crossing tick",
  );
  near(summaries.ring.crossing.x, 1.0156, 1e-8, "cone crossing");
  near(summaries.offset.crossing.x, 0.72015, 1e-8, "channel crossing");
  write("display", display);
  write("summary", summaries, true);
  console.log(JSON.stringify(summaries, null, 2));
});
