import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import test from "node:test";
import { loadRapier } from "@promptctl/candymotion/rapier";
import { formation } from "./build/installed-glasswing/src/formation.js";
import { glasswing } from "./build/installed-glasswing/src/study.js";
// The installed continuation fixture exercises exact claims, the pending
// submission, and an unopened occurrence where the owner supports it.
import "./build/assignment.js";

const fork = await loadRapier();
const result = (outcome) => {
  assert.ok(outcome.accepted, outcome.cause);
  return outcome.result;
};
function close(actual, expected, epsilon = 3e-8) {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `${actual} versus ${expected}`,
  );
}
const parts = ["fixed", "soft", "brass", "wing"];
function numericPose({ x, y, angle, vx, vy, spin, sleeping }) {
  return [x, y, angle, vx, vy, spin, sleeping];
}
function namedContact(contact, names) {
  const { from, to, ...values } = contact;
  assert.ok(names.has(from) && names.has(to));
  return { from: names.get(from), to: names.get(to), ...values };
}
function trace(study) {
  const names = study.contactNames();
  return {
    samples: study
      .history()
      .map(({ tick, revision, tiles, print, contacts, placed }) => ({
        tick,
        revision,
        placed,
        poses: parts.map((part) => numericPose(tiles[part])),
        print,
        contacts: contacts.map((contact) => namedContact(contact, names)),
      })),
    deliveries: study.transfers().map((entry) => {
      if (entry.kind === "solved")
        return [entry.source, namedContact(entry.amount, names)];
      assert.equal(entry.kind, "contribution");
      assert.equal(entry.to, study.port);
      assert.ok(names.has(entry.amount.target.id));
      return [
        entry.interval.start.value,
        entry.interval.end.value,
        entry.source,
        names.get(entry.amount.target.id),
        entry.amount.x.unit,
        entry.amount.x.value,
      ];
    }),
    events: study.contactHistory().map(({ event, contact }) => {
      assert.ok(contact);
      return [event.tick.value, event.revision, namedContact(contact, names)];
    }),
  };
}
function loads(report, piece) {
  return report.transfers.filter(
    (entry) =>
      entry.kind === "contribution" && entry.amount.target.id === piece,
  );
}

function checkReusedDescription(trial) {
  const { world, state, port } = trial;
  const description = Symbol("A reused author description");
  const body = {
    id: description,
    x: 10_000,
    y: 30,
    shape: { kind: "box", halfWidth: 1, halfHeight: 0.5 },
    motion: { kind: "dynamic", density: 1 },
  };
  result(world.set(state, { kind: "add", body }));
  const before = result(world.read(state));
  const retired = before.member(description);
  assert.ok(before.get(retired));
  result(world.set(state, { kind: "replace", id: retired, body }));
  const accepted = result(world.read(state));
  const successor = accepted.member(description);
  assert.notEqual(successor, retired);
  assert.equal(accepted.get(retired), undefined);
  const submit = (id) =>
    world.edit((draft) =>
      draft.submit(
        port,
        "Reused description control",
        {
          target: { id, accepts: "N s" },
          at: { frame: { local: id }, x: 0, y: 0 },
          x: { unit: "N s", value: 1 },
          y: { unit: "N s", value: 0 },
        },
        (load) => load,
      ),
    );
  const revision = world.revision;
  assert.equal(submit(retired).accepted, false);
  assert.equal(world.revision, revision);
  result(submit(successor));
  const moved = world.time.advance(1);
  result(moved);
  assert.equal(loads(moved, successor).length, 1);
  close(result(world.read(state)).get(successor).vx, 0.5);
  assert.equal(before.get(retired).vx, 0);
}

export function score(
  layout,
  { refuse = true, unrelated = 0, singleIntervals = false } = {},
) {
  const trial = glasswing(fork, layout, unrelated);
  const start = trial.read();
  const work = trial.costs();
  assert.equal(start.glass.distance, 0.75);
  assert.equal(start.glass.metres, 0.01);
  assert.equal(start.glass.transmitted, 4);
  assert.equal(start.glass.ties.length, 4);
  assert.deepEqual(start.glass.mark, { x: 2, y: 1 });
  assert.ok(!start.wingFits && Math.abs(start.tiles.wing.x) < 3);
  assert.deepEqual(
    start.glass.origins.map(({ pane }) => pane),
    ["A", "B"],
  );
  assert.notEqual(
    start.glass.origins[0].parameter,
    start.glass.origins[1].parameter,
  );
  assert.deepEqual(
    start.glass.origins.map(({ at }) => at),
    [
      { x: 2.5, y: 1 },
      { x: 2.5, y: 1 },
    ],
  );
  close(start.print.incident, 4, 3e-7);
  close(start.print.reflected, 0.356746851208851, 3e-7);
  assert.equal(start.shutters.reading.area, 1);
  assert.deepEqual(start.shutters.reading.responsible, ["left", "right"]);
  assert.equal(trial.world.time.wake.tick.value, 1);
  const fixed = trial.bodies.fixed,
    soft = trial.bodies.soft,
    brass = trial.bodies.brass,
    wing = trial.bodies.wing;
  const forward = trial.tick(3);
  result(forward);
  assert.deepEqual(
    loads(forward, fixed).map(({ source, amount }) => [source, amount.x.value]),
    [
      ["Fixed coil", 1],
      ["Fixed coil", 2],
    ],
  );
  assert.ok(
    loads(forward, soft).every(
      ({ source, amount }) => source === "Induced coil" && amount.x.value > 0,
    ),
  );
  assert.equal(loads(forward, brass).length, 0);
  const preReverse = trial.read();
  assert.equal(preReverse.wingFits, false);
  assert.equal(trial.costs().geometry.geometry, work.geometry.geometry);
  close(preReverse.tiles.fixed.vx, 0.515, 3e-7);
  assert.deepEqual(preReverse.tiles.wing, start.tiles.wing);
  assert.equal(preReverse.tiles.brass.vx, start.tiles.brass.vx);
  assert.deepEqual(preReverse.goals, { fixed: -2, soft: 2 });
  trial.reverse();
  const held = trial.read();
  assert.deepEqual(held.goals, { fixed: 2, soft: -2 });
  assert.equal(held.amps, -2);
  assert.equal(held.tiles.fixed, preReverse.tiles.fixed);
  assert.equal(held.tiles.soft, preReverse.tiles.soft);
  const beforeAttempt = trial.costs().native.steps;
  const visibleBefore = trial.history().length;
  let retry;
  if (refuse) {
    const rejected = trial.advance(15, 1);
    assert.ok(!rejected.accepted);
    assert.equal(rejected.cause, "incompatible endpoint");
    assert.equal(rejected.transfers.length, 0);
    assert.equal(rejected.occurrences.length, 0);
    const waiting = trial.read();
    assert.equal(waiting.revision, held.revision);
    assert.equal(waiting.tiles.fixed, held.tiles.fixed);
    assert.equal(waiting.amps, -2);
    assert.equal(waiting.backlog, 1);
    assert.equal(waiting.remainder, "5");
    assert.equal(trial.costs().native.steps - beforeAttempt, 1);
    assert.equal(trial.history().length, visibleBefore);
    retry = trial.retry();
  } else {
    trial.correctGoal();
    retry = trial.advance(15, 1);
  }
  result(retry);
  assert.equal(retry.completed, 1);
  assert.equal(trial.read().remainder, "5");
  const after = trial.read();
  assert.deepEqual(after.goals, { fixed: -2, soft: 2 });
  if (refuse) close(after.proposedX - after.tiles.fixed.x, 0.00025, 8e-9);
  assert.deepEqual(
    loads(retry, fixed).map(({ source, amount }) => [source, amount.x.value]),
    [
      ["Fixed coil", -2],
      ["Steer fixed", -4],
    ],
  );
  const softLoads = loads(retry, soft);
  assert.deepEqual(
    softLoads.map(({ source }) => source),
    ["Induced coil", "Steer soft"],
  );
  close(
    softLoads[0].amount.x.value,
    12.5 * (0.2 + 0.4 * preReverse.tiles.soft.x) * 0.4,
  );
  assert.equal(loads(retry, brass).length, 0);
  close(
    after.tiles.fixed.x,
    preReverse.tiles.fixed.x +
      preReverse.tiles.fixed.vx * 0.01 -
      (3 * 0.01 ** 2 * 5) / 8,
  );
  close(after.tiles.fixed.vx, preReverse.tiles.fixed.vx - 0.03, 3e-7);

  result(trial.openLeft());
  assert.equal(trial.read().shutters.reading.area, 0.5);
  assert.deepEqual(trial.read().shutters.reading.responsible, ["right"]);
  const left = trial.tick(1);
  result(left);
  assert.equal(loads(left, wing).length, 0);
  const partial = trial.read();
  assert.deepEqual(partial.tiles.wing, start.tiles.wing);
  assert.ok(partial.tiles.brass.x > after.tiles.brass.x);
  const denied = trial.openRight();
  assert.equal(denied.accepted, false);
  assert.equal(denied.cause, "incompatible endpoint");
  assert.equal(trial.read().shutters.reading, partial.shutters.reading);
  assert.equal(trial.read().tiles.brass, partial.tiles.brass);
  assert.equal(trial.read().proposedArea, 0);
  result(trial.retry());
  assert.equal(trial.read().shutters.reading.area, 0);
  const opening = trial.tick(1);
  result(opening);
  assert.deepEqual(
    loads(opening, wing).map(({ source, amount }) => [source, amount.x.value]),
    [["Clearance drive", 4]],
  );
  assert.ok(trial.read().tiles.wing.x > partial.tiles.wing.x);
  if (singleIntervals) {
    for (let interval = 0; interval < 179; interval++) result(trial.tick(1));
  } else result(trial.tick(179));
  const still = trial.read();
  assert.ok(still.sleeping && still.wingFits && !still.waiting);
  assert.equal(still.arrivalTick, 115);
  assert.equal(trial.history().find(({ placed }) => placed)?.tick, 115);
  assert.equal(trial.world.time.wake, undefined);
  assert.equal(trial.costs().native.joints, 0);
  assert.equal(trial.costs().native.bodies, 5 + unrelated);
  assert.equal(trial.read().amps, 0);
  close(still.tiles.wing.x, -0.045, 1e-6);
  assert.equal(still.tiles.wing.vx, 0);
  assert.equal(
    result(trial.world.claimAt(trial.wingSeat)).owner,
    trial.wingClaim,
  );
  assert.equal(
    trial
      .transfers()
      .filter(
        (entry) =>
          entry.kind === "contribution" && entry.source === "Clearance drive",
      ).length,
    60,
  );
  assert.ok(
    trial
      .contactHistory()
      .some(({ contact }) => contact?.kind === "solved" && contact.began),
  );
  const checkpoint = trial.world.checkpoint({
    version: "Glasswing native owner",
    guarantee: "exact",
  });
  assert.equal(checkpoint.accepted, false);
  assert.equal(checkpoint.cause, "continuation unavailable");
  assert.equal(checkpoint.target, trial.port);
  assert.equal(trial.read().tiles.wing, still.tiles.wing);

  const beforeGlaze = trial.costs().native.steps;
  result(trial.joinGlass());
  const joined = trial.read();
  assert.equal(joined.glass.distance, 1.75);
  close(joined.glass.transmitted, 8 * 2 ** (-7 / 3));
  assert.deepEqual(joined.print.original, still.print.original);
  assert.notDeepEqual(joined.print.at, still.print.at);
  assert.equal(joined.print.reflected, still.print.reflected);
  assert.equal(trial.costs().native.steps, beforeGlaze);
  assert.equal(trial.world.time.wake, undefined);
  assert.ok(joined.wingPrint);
  const beforeQuiet = trial.costs();
  for (let poll = 0; poll < 20; poll++) {
    const view = trial.read();
    assert.equal(view.wingFits, true);
    assert.equal(view.wingPrint, joined.wingPrint);
  }
  assert.deepEqual(trial.costs(), beforeQuiet);
  const quiet = trial.tick(360_000);
  result(quiet);
  assert.equal(quiet.transfers.length, 0);
  assert.equal(trial.costs().native.steps, beforeQuiet.native.steps);
  assert.equal(trial.read().tiles.wing, still.tiles.wing);
  const notices = trial.contactCursor.read();
  assert.ok(
    notices.some(
      (entry) => entry.kind === "occurrence" && entry.payload === "solved",
    ),
  );
  result(trial.strike());
  assert.equal(trial.world.time.wake.tick.value, quiet.tick.value + 1);
  const struck = trial.tick(1);
  result(struck);
  assert.deepEqual(
    loads(struck, wing).map(({ source, amount }) => [source, amount.x.value]),
    [["Free wing strike", 1]],
  );
  const final = trial.read();
  assert.equal(final.tiles.wing.id, still.tiles.wing.id);
  assert.deepEqual(final.wingPrint.original, joined.wingPrint.original);
  assert.notDeepEqual(final.wingPrint.at, joined.wingPrint.at);
  close(final.tiles.wing.vx, 0.5);
  close(final.tiles.wing.x - still.tiles.wing.x, 0.005);
  const finalWork = trial.costs();
  const referenceScanRows = trial.referenceScan().length;
  assert.equal(referenceScanRows, 5 + unrelated);
  assert.equal(
    trial.costs().poseReads - finalWork.poseReads,
    referenceScanRows,
  );
  const output = {
    trace: trace(trial),
    work,
    beforeQuiet,
    finalWork,
    referenceScanRows,
    arrivalTick: still.arrivalTick,
    arrival: numericPose(still.tiles.wing),
    strike: numericPose(final.tiles.wing),
    trial: {
      rejectedX: after.proposedX ?? null,
      acceptedX: after.tiles.fixed.x,
      tick: final.tick,
      backlog: final.backlog,
    },
  };
  checkReusedDescription(trial);
  result(trial.dispose());
  assert.equal(trial.contactCursor.read().at(-1).kind, "retirement");
  assert.equal(final.tiles.wing.id, wing);
  return output;
}

let packed, record;
test("the installed record and compacted rosters place the same 175 live claims", () => {
  record = formation("record");
  packed = formation("packed");
  for (const selection of [record, packed]) {
    assert.equal(selection.pieceCount, 200);
    assert.equal(selection.seatCount, 175);
    assert.equal(selection.assigned, 175);
    assert.equal(selection.stable, 150);
    assert.equal(selection.added, 25);
    assert.equal(selection.surplus.length, 25);
    assert.equal(selection.visits, 375);
    assert.equal(selection.scheduled, false);
  }
  assert.equal(record.rowMoves, 0);
  assert.equal(packed.rowMoves, 375);
  assert.deepEqual(record.pairs, packed.pairs);
  assert.deepEqual(record.surplus, packed.surplus);
  const high = formation("record", "highest");
  assert.deepEqual([record.pairs[27].piece, record.pairs[31].piece], [2, 5]);
  assert.deepEqual([high.pairs[27].piece, high.pairs[31].piece], [199, 192]);
  assert.equal(high.stable, 150);
});

test("installed author preserves the full motion, markings and receipts through changed-goal recovery", async () => {
  const clean = score("record", { refuse: false });
  const base = score("record");
  const repacked = score("packed", { singleIntervals: true });
  assert.deepEqual(base.trace, clean.trace);
  assert.deepEqual(repacked.trace, base.trace);
  assert.ok(base.beforeQuiet.native.steps > clean.beforeQuiet.native.steps);
  assert.equal(base.beforeQuiet.native.restores, 1);
  assert.equal(repacked.work.geometry.moved, repacked.work.geometry.rows);
  const locality = [0, 32, 64].map((unrelated) => {
    const observed = unrelated ? score("packed", { unrelated }) : repacked;
    assert.deepEqual(observed.trace, base.trace);
    return {
      unrelated,
      setup: observed.work,
      rested: observed.beforeQuiet,
      struck: observed.finalWork,
      referenceScanRows: observed.referenceScanRows,
    };
  });
  const directory = new URL("./evidence/", import.meta.url);
  await mkdir(directory, { recursive: true });
  const evidence = {
    native: "@promptctl/rapier2d-compat 0.21.0-promptctl.10",
    stepMilliseconds: 10,
    record,
    packed,
    locality,
    arrivalTick: repacked.arrivalTick,
    arrival: repacked.arrival,
    strike: repacked.strike,
    clean: { ...clean.trial, work: clean.finalWork },
    recovered: { ...repacked.trial, work: repacked.finalWork },
    trace: repacked.trace,
  };
  await writeFile(
    new URL("glasswing-comparisons.json", directory),
    JSON.stringify(evidence, null, 2) + "\n",
  );
});

test("replaying the original ready goal still refuses the evolved proposal", () => {
  const trial = glasswing(fork);
  result(trial.tick(3));
  trial.reverse();
  const before = trial.read();
  const refused = trial.advance(15, 1);
  assert.equal(refused.accepted, false);
  const proposed = trial.read().proposedX;
  const unchanged = trial.advance(0, 1);
  assert.equal(unchanged.accepted, false);
  assert.equal(unchanged.cause, "incompatible endpoint");
  assert.equal(unchanged.transfers.length, 0);
  assert.equal(trial.read().proposedX, proposed);
  assert.equal(trial.read().tiles.fixed, before.tiles.fixed);
  assert.equal(trial.read().backlog, 1);
  result(trial.retry());
  assert.ok(trial.read().tiles.fixed.x < proposed);
  result(trial.dispose());
});
