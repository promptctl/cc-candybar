import assert from "node:assert/strict";
import console from "node:console";
import { URL } from "node:url";
import { mkdirSync, writeFileSync } from "node:fs";
import test from "node:test";
import { beginFront, connectedRoute, regionId } from "@promptctl/candymotion";
import { loadRapier } from "@promptctl/candymotion/rapier";
import { pressComparisons } from "./build/compare.js";
import { createPress } from "./build/study.js";

const fork = await loadRapier();
const elapsed = (value) => ({ unit: "host ms", value });
const stocks = ["original", "offset"];
const near = (value, ideal, difference = 0.00002) =>
  assert.ok(Math.abs(value - ideal) < difference, `${value} vs ${ideal}`);
const must = (result) => assert.equal(result.accepted, true, result.reason);
const sample = (study, at) => {
  const frame = study.history().find(({ tick }) => tick === at);
  assert.ok(frame, `no accepted sample at tick ${at}`);
  return frame;
};
const body = (frame, name) => {
  const pose = frame.bodies.find((part) => part.name === name);
  assert.ok(pose, `no ${name} at tick ${frame.tick}`);
  return pose;
};
const physical = (scene) => {
  const result = { ...scene };
  delete result.revision;
  delete result.backlog;
  delete result.nativeSteps;
  return result;
};

function complete(study) {
  must(study.elapse(elapsed(2000)));
  assert.equal(study.wake, undefined);
}

test("the same continuing press catches only a stencil released at the start", () => {
  for (const stock of stocks) {
    const offset = stock === "offset" ? 3.5 : 0;
    const runs = [];
    for (const front of ["fast", "slow", "edited"]) {
      const study = createPress(fork, { stock, front });
      try {
        must(study.elapse(elapsed(160)));
        const beforePickup = sample(study, 15);
        const stencil = body(beforePickup, "Stencil");
        const pickup = body(beforePickup, "Pickup");
        near(stencil.x - offset, -0.06);
        near(pickup.x - offset, 0);
        near(stencil.vx, 12);
        near(pickup.vx, 2);
        assert.equal(beforePickup.witnessMs, undefined);
        const atPickup = sample(study, 16);
        near(atPickup.witnessMs, 154, 0.003);
        assert.equal(atPickup.pickup, front === "fast" ? "caught" : "missed");
        const caught = study.receipts().find(({ tick }) => tick === 16).sources;
        assert.equal(caught.includes("Pickup pass"), front === "fast");
        if (front === "fast") {
          near(body(atPickup, "Stencil").x - offset, 0.03);
          near(body(atPickup, "Pickup").x - offset, 0.05);
          near(body(atPickup, "Stencil").vx, 7);
          near(body(atPickup, "Pickup").vx, 7);
        } else {
          near(body(atPickup, "Stencil").vx, 12);
          near(body(atPickup, "Pickup").vx, 2);
        }
        complete(study);
        const rest = study.read();
        assert.equal(
          rest.front.openedMs,
          { fast: 100, slow: 200, edited: 160 }[front],
        );
        assert.equal(rest.damage, 1.2);
        assert.deepEqual(study.takeWear(), [1.2]);
        const originalCollector = body(sample(study, 0), "Collector");
        if (front !== "fast") {
          const collected = sample(study, 22);
          assert.ok(!collected.bodies.some(({ name }) => name === "Stencil"));
          const pickup = body(collected, "Collector");
          const loaded = body(sample(study, 23), "Collector");
          assert.equal(pickup.life, originalCollector.life);
          assert.equal(pickup.massKg, 2);
          near(loaded.vx - pickup.vx, 1);
          assert.ok(Math.abs(loaded.spin - pickup.spin) > 0.25);
          assert.equal(
            study
              .receipts()
              .flatMap(({ sources }) => sources)
              .filter(
                (source) => source === "Collector receives missed stencil",
              ).length,
            1,
          );
        }
        const beforeCut = sample(study, 23);
        const cut = sample(study, 24);
        const birth = sample(study, 25);
        const firstFlight = sample(study, 26);
        assert.ok(beforeCut.bodies.some(({ name }) => name === "Spent sheet"));
        const originalLeft = body(cut, "Kept sheet");
        assert.equal(body(birth, "Kept sheet").life, originalLeft.life);
        assert.equal(body(rest, "Kept sheet").life, originalLeft.life);
        assert.ok(cut.bodies.some(({ name }) => name === "Awarded stock"));
        assert.ok(!birth.bodies.some(({ name }) => name === "Awarded stock"));
        const marks = [beforeCut, cut, birth].map(({ marks }) =>
          marks.find(({ name }) => name === "Retained registration"),
        );
        assert.ok(marks.every(Boolean));
        assert.ok(
          Math.abs(marks[0].x - marks[1].x) < 0.02 &&
            Math.abs(marks[1].x - marks[2].x) < 0.02,
        );
        assert.equal(cut.grains.length, 1);
        assert.equal(birth.grains.length, 3);
        const newest = birth.grains.slice(1);
        for (const item of newest) {
          const next = firstFlight.grains.find(
            ({ life }) => life === item.life,
          );
          const speed = Math.hypot(item.vx, item.vy);
          near(next.x, item.x + item.vx * 0.01 * (1 - 0.005 / speed), 1e-10);
          near(next.y, item.y + item.vy * 0.01 * (1 - 0.005 / speed), 1e-10);
        }
        const birthReceipts = study
          .receipts()
          .find(({ tick }) => tick === 25).sources;
        assert.deepEqual(
          birthReceipts.toSorted(),
          [
            "Left luminous grain",
            "Right luminous grain",
            "Solved stock departure",
          ].toSorted(),
        );
        assert.equal(study.work().accountedKg, 1);
        assert.ok(
          study
            .history()
            .some(
              (frame, i, frames) =>
                i > 0 &&
                frame.nativeSteps === frames[i - 1].nativeSteps &&
                frame.grains[1]?.x !== frames[i - 1].grains[1]?.x,
            ),
          "no accepted grain-only interval after the native assembly rested",
        );
        runs.push({
          front,
          opening: rest.front.openedMs,
          witness: atPickup.witnessMs,
          native: rest.nativeSteps,
        });
      } finally {
        study.dispose();
      }
    }
    console.log(JSON.stringify({ stock, runs }));
  }
});

test("a late veto preserves the accepted prefix and retry uses the changed input", () => {
  for (const stock of stocks) {
    const vetoed = createPress(fork, {
      stock,
      front: "fast",
      refuseFirstPickup: true,
    });
    const control = createPress(
      fork,
      { stock, front: "fast" },
      { pickupImpulse: -5 },
    );
    try {
      must(vetoed.elapse(elapsed(150)));
      const before = vetoed.read();
      const count = vetoed.work().steps;
      const declined = vetoed.elapse(elapsed(10));
      assert.equal(declined.accepted, false);
      assert.equal(vetoed.read().tick, 15);
      assert.equal(vetoed.read().backlog, 1);
      assert.equal(vetoed.read().revision, before.revision);
      assert.deepEqual(physical(vetoed.read()), physical(before));
      assert.ok(vetoed.work().steps >= count + 2);
      assert.equal(
        vetoed.receipts().some(({ tick }) => tick === 16),
        false,
      );
      must(vetoed.retry());
      must(control.elapse(elapsed(160)));
      assert.equal(vetoed.read().tick, 16);
      assert.equal(vetoed.read().backlog, 0);
      assert.deepEqual(physical(vetoed.read()), physical(control.read()));
      near(vetoed.read().witnessMs, 158, 0.003);
      near(body(vetoed.read(), "Pickup").vx, 4.5);
      const offset = stock === "offset" ? 3.5 : 0;
      near(body(vetoed.read(), "Stencil").x - offset, 0.005);
      near(body(vetoed.read(), "Pickup").x - offset, 0.025);
      assert.equal(
        vetoed
          .receipts()
          .find(({ tick }) => tick === 16)
          .sources.filter((source) => source === "Pickup pass").length,
        1,
      );
      [vetoed, control].forEach(complete);
      assert.deepEqual(
        vetoed
          .history()
          .filter(({ tick }) => tick >= 16)
          .map(physical),
        control
          .history()
          .filter(({ tick }) => tick >= 16)
          .map(physical),
      );
    } finally {
      vetoed.dispose();
      control.dispose();
    }
  }
});

test("distant observers and rows do not add press work", () => {
  const readings = [];
  for (const [sleepers, rows, activeRows] of [
    [0, 108, 0],
    [32, 108, 0],
    [64, 216, 0],
    [64, 216, 4],
  ]) {
    const study = createPress(
      fork,
      { stock: "original", front: "fast" },
      { sleepers, rows, activeRows },
    );
    try {
      const before = study.work();
      must(study.elapse(elapsed(300)));
      const measured = study.work();
      assert.equal(measured.sensorQueries, 1);
      assert.equal(measured.visits, 0);
      assert.equal(study.referenceScan(), rows + 3);
      assert.equal(study.work().visits, rows + 3);
      readings.push({
        sleepers,
        rows,
        activeRows,
        steps: measured.steps,
        reads: measured.reads - before.reads,
        writes: measured.writes - before.writes,
        snapshots: measured.captures,
        bytes: measured.snapshotBytes,
        copies: measured.copies - before.copies,
        scan: study.work().visits,
        wake: study.wake.tick.value,
      });
    } finally {
      study.dispose();
    }
  }
  assert.equal(readings[0].reads, readings[1].reads);
  assert.equal(readings[1].reads, readings[2].reads);
  assert.equal(readings[0].writes, readings[2].writes);
  assert.equal(readings[0].steps, readings[2].steps);
  assert.ok(readings[3].writes > readings[2].writes);
  assert.ok(readings[2].scan > readings[0].scan);
  console.log(JSON.stringify({ pressCost: readings }));
});

test("quiet scene reads and clock changes reuse the accepted pictures", () => {
  const study = createPress(fork, { stock: "original", front: "fast" });
  try {
    complete(study);
    const atRest = study.read();
    const work = study.work();
    const target = body(atRest, "Stencil");
    assert.throws(() => atRest.grains.push(atRest.grains[0]), TypeError);
    assert.throws(() => {
      target.contours[0][0].x = 10;
    }, TypeError);
    assert.throws(() => {
      atRest.front.routeMm[0].x = 10;
    }, TypeError);
    assert.throws(() => {
      atRest.marks[0].x = 10;
    }, TypeError);

    must(study.setRate(0.045));
    must(study.elapse(elapsed(1000)));
    const later = study.read();
    assert.ok(later.tick > atRest.tick);
    assert.equal(later.bodies, atRest.bodies);
    assert.equal(later.marks, atRest.marks);
    assert.equal(later.grains, atRest.grains);
    assert.deepEqual(study.work(), work);

    must(study.strike());
    must(study.elapse(elapsed(10 / 0.045 + 1)));
    const moved = study.read();
    assert.notEqual(moved.bodies, atRest.bodies);
    assert.equal(moved.grains, atRest.grains);
    const sameTarget = body(moved, "Stencil");
    assert.equal(sameTarget.life, target.life);
    assert.ok(sameTarget.x > target.x);
    assert.equal(target.vx, 0);
  } finally {
    study.dispose();
  }
});

test("the edited front and pickup use the same accepted start of the shared interval", () => {
  const study = createPress(fork, { stock: "original", front: "edited" });
  try {
    assert.equal(study.read().front.dueMs, 100);
    must(study.elapse(elapsed(40)));
    assert.equal(study.read().front.travelledMm, 4);
    assert.equal(study.read().front.dueMs, 160);

    must(study.elapse(elapsed(110)));
    const stillMounted = study.read();
    assert.equal(stillMounted.tick, 15);
    assert.equal(stillMounted.front.travelledMm, 9.5);
    assert.equal(stillMounted.front.openedMs, undefined);
    assert.equal(stillMounted.witnessMs, undefined);
    near(body(stillMounted, "Stencil").x, -0.06);
    near(body(stillMounted, "Stencil").vx, 12);
    assert.equal(study.work().sensorQueries, 1);

    must(study.elapse(elapsed(10)));
    const opened = study.read();
    assert.equal(opened.tick, 16);
    assert.equal(opened.front.openedMs, 160);
    assert.equal(opened.pickup, "missed");
    near(opened.witnessMs, 154, 0.003);
    near(body(opened, "Stencil").vx, 12);
    assert.deepEqual(study.receipts().find(({ tick }) => tick === 16).sources, [
      "The front opens the travelling mount",
    ]);
  } finally {
    study.dispose();
  }
});

test("rounding the front deadline down opens an interval early", () => {
  const a = regionId(),
    b = regionId();
  const grid = { unit: "simulation ms", value: 10 };
  const route = connectedRoute(a, b, [
    { a, b, length: { unit: "mm", value: 10 } },
  ]);
  const front = beginFront(
    route,
    { kind: "tick", tick: { unit: "simulation tick", value: 0 }, step: grid },
    { unit: "mm/s", value: 95 },
  );
  const rounded = Math.floor((1000 * 10) / 95 / grid.value);
  assert.equal(rounded, 10);
  assert.equal(front.due(grid).value, 11);
  assert.equal(
    front.progress({
      kind: "tick",
      tick: { unit: "simulation tick", value: rounded },
      step: grid,
    }).value,
    9.5,
  );
});

test("generate the recorded views from actual accepted press states", () => {
  const comparisons = pressComparisons(fork);
  const end = comparisons.map(({ frames }) => frames.at(-1));
  assert.deepEqual(
    end.map(({ pickup }) => pickup),
    ["caught", "missed", "missed", "caught", "caught"],
  );
  assert.deepEqual(
    end.map(({ front }) => front.openedMs),
    [100, 200, 160, 100, 100],
  );
  const output = new URL("./evidence/", import.meta.url);
  mkdirSync(output, { recursive: true });
  writeFileSync(
    new URL("press-comparisons.json", output),
    JSON.stringify(comparisons),
  );
});
