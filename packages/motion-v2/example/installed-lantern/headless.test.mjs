import assert from "node:assert/strict";
import test from "node:test";
import { loadRapier } from "@promptctl/candymotion/rapier";
import { createPress } from "./build/study.js";
import { livePress } from "./build/live.js";

const fork = await loadRapier();
const slow = 0.045;
const stepMs = 10;

function manualHost() {
  let now = 0;
  let alarm;
  return {
    now: () => now,
    schedule(delay, run) {
      assert.equal(
        alarm,
        undefined,
        "the transport must own at most one timer",
      );
      assert.ok(Number.isFinite(delay) && delay >= 0);
      const selected = { due: now + delay, run };
      alarm = selected;
      return () => {
        if (alarm === selected) alarm = undefined;
      };
    },
    get pending() {
      return alarm !== undefined;
    },
    pass(milliseconds) {
      now += milliseconds;
    },
    dispatch(extra = 0) {
      assert.ok(alarm, "a live press deadline needs a host timer");
      const { due, run } = alarm;
      alarm = undefined;
      // Advance to the next host microsecond, as a real timer rounds elapsed
      // time at dispatch rather than returning a requested fractional delay.
      now = Math.max(now + 0.001, Math.ceil((due + extra) * 1000) / 1000);
      run();
    },
  };
}

function useViews(run, kind) {
  const visits = Array.from(
    { length: kind === "two" ? 2 : kind === "none" ? 0 : 1 },
    () => [],
  );
  let unsubscribers = [];
  return {
    visits,
    count: () => visits.reduce((sum, view) => sum + view.length, 0),
    attach() {
      assert.equal(unsubscribers.length, 0);
      for (const stamps of visits) {
        let calls = 0;
        unsubscribers.push(
          run.observe(({ tick, revision }) => {
            if (kind !== "irregular" || calls++ % 3 === 0)
              stamps.push({ tick, revision });
          }),
        );
      }
      for (const stamps of visits) {
        const { tick, revision } = run.read();
        assert.deepEqual(stamps.at(-1), { tick, revision });
      }
    },
    detach() {
      for (const stop of unsubscribers) stop();
      unsubscribers = [];
    },
  };
}

function physical(scene) {
  const sample = { ...scene };
  delete sample.revision;
  delete sample.backlog;
  delete sample.nativeSteps;
  return sample;
}

function acceptedHistory(study) {
  const byTick = new Map(
    study.history().map((scene) => [scene.tick, physical(scene)]),
  );
  return [...byTick.values()];
}

function trial(stock, rate, viewMode) {
  const study = createPress(fork, {
    stock,
    front: "fast",
    refuseFirstPickup: true,
  });
  const host = manualHost();
  const run = livePress(study, host);
  const views = useViews(run, viewMode);
  let status;
  const readStatus = run.onStatus((value) => {
    status = value;
  });
  const stops = [];
  let failedSceneCalls = 0;
  let failedStatusCalls = 0;

  function pump(until, stage) {
    let remaining = 1500;
    while (!until() && host.pending && remaining-- > 0) host.dispatch();
    assert.ok(until(), stage + " did not reach its accepted boundary");
  }

  try {
    run.setRate(rate === "slow" ? slow : 1);
    if (viewMode === "two" && rate === "normal") {
      stops.push(
        run.observe((scene) => {
          failedSceneCalls++;
          if (scene.tick > 0) throw Error("failed view");
        }),
      );
      stops.push(
        run.onStatus((state) => {
          failedStatusCalls++;
          if (state.playback.kind === "running")
            throw Error("failed status subscriber");
        }),
      );
    }
    views.attach();
    run.play();
    pump(() => run.read().tick === 6, "initial motion");
    if (rate === "switch") {
      host.pass(4);
      run.setRate(slow);
      assert.equal(
        run.read().tick,
        6,
        "switch should retain a partial old-rate interval",
      );
    }

    if (viewMode === "irregular") views.detach();
    const beforeRefusal = views.count();
    pump(() => status.playback.kind === "refused", "late pickup refusal");
    const refused = run.read();
    assert.equal(refused.tick, 15);
    assert.equal(refused.pickup, "waiting");
    assert.equal(status.backlog, 1);
    assert.equal(host.pending, false);
    const prefix = study.history().at(-1);
    assert.equal(prefix.tick, 15);
    assert.deepEqual(physical(refused), physical(prefix));
    assert.equal(
      study.receipts().some(({ tick }) => tick === 16),
      false,
    );
    if (viewMode === "irregular") assert.equal(views.count(), beforeRefusal);

    const refusedAt = host.now();
    host.pass(24);
    run.retry();
    const caught = run.read();
    assert.equal(caught.tick, 16);
    assert.equal(caught.pickup, "caught");
    assert.ok(Math.abs(caught.witnessMs - 158) < 0.003);
    assert.equal(status.backlog, 0);
    const acceptedCatch = study.receipts().find(({ tick }) => tick === 16);
    assert.ok(acceptedCatch?.sources.includes("Pickup pass"));
    assert.ok(acceptedCatch.sources.includes("Corrected start impulse"));
    assert.equal(host.now(), refusedAt + 24);
    if (viewMode === "irregular") {
      assert.equal(views.count(), beforeRefusal);
      views.attach();
    }

    if (viewMode === "irregular" && rate === "slow") {
      pump(() => run.read().tick === 24, "selected fragment");
      const stillDrawn = views.count();
      const existing = new Set(run.read().grains.map((grain) => grain.life));
      const beforeBirth = study.history().length;
      views.detach();
      host.dispatch(stepMs / slow + 0.001);
      assert.equal(run.read().tick, 26);
      assert.equal(views.count(), stillDrawn);
      const [birth, firstFlight] = study.history().slice(beforeBirth);
      assert.equal(birth.tick, 25);
      assert.equal(firstFlight.tick, 26);
      const admitted = birth.grains.filter(
        (grain) => !existing.has(grain.life),
      );
      assert.equal(admitted.length, 2);
      for (const grain of admitted) {
        const moved = firstFlight.grains.find(
          (next) => next.life === grain.life,
        );
        assert.ok(moved && (moved.x !== grain.x || moved.y !== grain.y));
      }
      views.attach();
    }

    pump(() => !status.hasWake, "physical rest");
    const rest = run.read();
    assert.ok(rest.strikeTarget);
    const matching = rest.bodies.find(
      (body) => body.life === rest.strikeTarget,
    );
    assert.ok(matching, "rest needs the same live body for the next strike");
    assert.equal(host.pending, false);
    run.setRate(slow);
    assert.equal(host.pending, false);

    const stable = run.read();
    host.pass(1000);
    assert.equal(run.read(), stable);
    run.strike();
    const armed = run.read();
    assert.equal(armed.tick, stable.tick + 4);
    assert.equal(armed.nativeSteps, stable.nativeSteps);
    assert.equal(armed.strikeTarget, matching.life);
    assert.ok(host.pending);
    host.dispatch();
    const hit = run.read();
    assert.equal(hit.tick, armed.tick + 1);
    assert.ok(hit.nativeSteps > armed.nativeSteps);
    const movedTarget = hit.bodies.find((body) => body.life === matching.life);
    assert.ok(
      movedTarget &&
        (movedTarget.x !== matching.x ||
          movedTarget.y !== matching.y ||
          movedTarget.angle !== matching.angle),
      "the first affected interval should advance the same live body",
    );
    pump(() => !status.hasWake, "physical rest after the strike");

    for (const stamps of views.visits) {
      assert.ok(
        stamps.length > 2,
        "an attached view must paint moving accepted scenes",
      );
      assert.ok(
        stamps.some(({ tick }) => tick > 16),
        "the view missed later accepted motion",
      );
    }
    if (viewMode === "two") assert.deepEqual(views.visits[0], views.visits[1]);
    if (viewMode === "two" && rate === "normal") {
      assert.equal(failedSceneCalls, 2);
      assert.equal(failedStatusCalls, 2);
    }
    const work = study.work();
    const snapshotReads = work.reads;
    delete work.reads;
    return {
      history: acceptedHistory(study),
      receipts: study
        .receipts()
        .map(({ tick, sources, evaluated }) => ({ tick, sources, evaluated })),
      work,
      snapshotReads,
      nativeSteps: run.read().nativeSteps,
      rest: rest.tick,
      firstStrike: hit.tick,
      secondRest: run.read().tick,
      paints: views.count(),
    };
  } finally {
    views.detach();
    readStatus();
    for (const stop of stops) stop();
    run.dispose();
    assert.equal(host.pending, false);
  }
}

for (const stock of ["original", "offset"]) {
  test(
    stock +
      " press keeps one accepted history across clocks and view lifetimes",
    (t) => {
      const reference = trial(stock, "normal", "none");
      const matrix = [];
      for (const rate of ["normal", "slow", "switch"]) {
        for (const view of ["none", "one", "two", "irregular"]) {
          if (rate === "normal" && view === "none") continue;
          const actual = trial(stock, rate, view);
          const label = rate + "/" + view;
          assert.deepEqual(actual.history, reference.history, label);
          assert.deepEqual(actual.receipts, reference.receipts, label);
          assert.deepEqual(actual.work, reference.work, label);
          assert.equal(actual.nativeSteps, reference.nativeSteps, label);
          assert.equal(actual.rest, reference.rest, label);
          assert.equal(actual.firstStrike, reference.firstStrike, label);
          assert.equal(actual.secondRest, reference.secondRest, label);
          assert.equal(actual.paints === 0, view === "none", label);
          matrix.push({
            rate,
            view,
            paints: actual.paints,
            snapshotReads: actual.snapshotReads,
          });
        }
      }
      t.diagnostic(
        JSON.stringify({
          stock,
          nativeSteps: reference.nativeSteps,
          rest: reference.rest,
          firstStrike: reference.firstStrike,
          secondRest: reference.secondRest,
          matrix,
        }),
      );
    },
  );
}
