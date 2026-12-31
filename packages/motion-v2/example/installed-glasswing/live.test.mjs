import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import test from "node:test";
import { loadRapier } from "@promptctl/candymotion/rapier";
import { exposureView } from "./build/exposure-view.js";
import { liveSign } from "./build/installed-glasswing/src/live.js";
import { glasswing } from "./build/installed-glasswing/src/study.js";
import { numericPose, trace } from "./comparison.mjs";

const fork = await loadRapier();
const rates = ["normal", "slow", "switch"];
const windows = ["none", "one", "two", "irregular"];
const hour = 3_600_000;

function clock() {
  let now = 0;
  let scheduled = 0;
  let cancelled = 0;
  let wakes = 0;
  let paintRequests = 0;
  let paintCancellations = 0;
  const timers = new Map();
  const paints = new Map();
  return {
    host: {
      now: () => now,
      schedule(delay, work) {
        assert.ok(Number.isFinite(delay) && delay >= 0);
        const timer = ++scheduled;
        timers.set(timer, { at: now + delay, work });
        return () => {
          if (timers.delete(timer)) cancelled++;
        };
      },
    },
    presentation: {
      now: () => now,
      request(draw) {
        const request = ++paintRequests;
        paints.set(request, draw);
        return () => {
          if (paints.delete(request)) paintCancellations++;
        };
      },
    },
    measure: () => ({
      now,
      scheduled,
      cancelled,
      wakes,
      paintRequests,
      paintCancellations,
      timers: timers.size,
      paints: paints.size,
    }),
    at() {
      return now;
    },
    jumpTo(instant) {
      assert.ok(instant >= now);
      now = instant;
    },
    moveBetweenDeadlines(fraction) {
      assert.equal(timers.size, 1);
      const { at } = timers.values().next().value;
      now += (at - now) * fraction;
    },
    run() {
      assert.equal(timers.size, 1, "one native owner's next deadline");
      const [id, { at, work }] = timers.entries().next().value;
      timers.delete(id);
      now = Math.max(at, now);
      wakes++;
      work();
    },
    paint() {
      // A callback's next paint belongs to a later frame.
      for (const id of [...paints.keys()]) {
        const draw = paints.get(id);
        if (!draw) continue;
        paints.delete(id);
        draw();
      }
    },
  };
}

function advanceTo(live, clock, cue, paint) {
  for (let attempt = 0; attempt < 360; attempt++) {
    if (live.status().cue === cue) return live.status();
    clock.run();
    if (paint) clock.paint();
  }
  assert.fail(`the live sign failed to reach ${cue}, at ${live.status().cue}`);
}

function nextSample(live, host) {
  const tick = live.status().tick;
  for (let attempt = 0; attempt < 3; attempt++) {
    host.run();
    if (live.status().tick > tick) return;
  }
  assert.fail(`no accepted sample beyond tick ${tick}`);
}

function recordedView(live, clock) {
  const draws = [];
  const view = exposureView(
    live.observe,
    (scene, meter) => {
      draws.push({
        tick: scene.tick,
        revision: scene.revision,
        wing: numericPose(scene.tiles.wing),
        meter: meter.reference,
        transmitted: scene.glass.transmitted,
      });
    },
    clock.presentation,
  );
  return { view, draws };
}

function progressOf(scene) {
  return {
    tick: scene.tick,
    revision: scene.revision,
    tiles: Object.values(scene.tiles).map(numericPose),
    amps: scene.amps,
    gradient: scene.field.gradient,
    softFlux: scene.field.softFlux,
    goals: scene.goals,
    reading: scene.shutters.reading,
    receipts: scene.receipts.map(({ interval, source }) => [
      interval.end.value,
      source,
    ]),
    occurrences: scene.occurrences.map(({ tick, payload }) => [
      tick.value,
      payload,
    ]),
    wingFits: scene.wingFits,
    print: scene.print,
    wingPrint: scene.wingPrint,
    measured: scene.glass.transmitted,
    origins: scene.glass.origins,
  };
}

function play(rate, mode, layout) {
  const host = clock();
  const study = glasswing(fork, layout);
  const live = liveSign(study, host.host);
  const accepted = [];
  const shown = [];
  const meters = [];
  const sample = () => {
    const reading = live.status().scene;
    accepted.push(progressOf(reading));
    return reading;
  };
  const attach = () => {
    const mounted = recordedView(live, host);
    shown.push(mounted);
    host.paint();
    const scene = live.status().scene;
    const first = mounted.draws[0];
    assert.ok(first, "a new window draws without waiting for a solve");
    assert.equal(first.tick, scene.tick);
    assert.equal(first.revision, scene.revision);
    return mounted;
  };

  let primary, secondary;
  if (mode !== "none") primary = attach();
  if (mode === "two" || mode === "irregular") secondary = attach();
  live.setRate(rate === "normal" ? 1 : 0.045);
  live.play(true);
  host.run();
  host.paint();
  if (primary) assert.ok(primary.draws.at(-1).tick > primary.draws[0].tick);
  if (rate === "switch") {
    if (mode === "irregular") {
      primary.view.dispose();
      secondary.view.dispose();
    }
    host.moveBetweenDeadlines(0.4);
    const switching = live.status().tick;
    live.setRate(1);
    assert.equal(live.status().tick, switching);
  }
  const reversalCue = advanceTo(live, host, "reverse", true);
  const before = sample();
  assert.equal(before.tick, 3);
  assert.equal(reversalCue.backlog, 0);
  assert.equal(host.measure().timers, 0);
  if (mode === "irregular") {
    primary.view.dispose();
    secondary.view.dispose();
  }
  const detached = mode === "irregular" ? [primary, secondary] : [];
  const stoppedCounts = detached.map(({ draws }) => draws.length);
  live.reverse();
  const refused = advanceTo(live, host, "retry-reversal", true);
  assert.equal(refused.tick, 3);
  assert.equal(refused.backlog, 1);
  assert.equal(refused.scene.tiles.fixed, before.tiles.fixed);
  assert.equal(refused.scene.amps, -2);
  const rejectedX = refused.scene.proposedX;
  assert.ok(Number.isFinite(rejectedX));
  assert.equal(host.measure().timers, 0);
  live.retry();
  advanceTo(live, host, "left", true);
  const corrected = sample();
  assert.equal(corrected.tick, 4);
  assert.deepEqual(corrected.goals, {
    fixed: -1,
    soft: refused.scene.goals.soft,
  });
  assert.equal(corrected.amps, refused.scene.amps);
  assert.ok(Math.abs(rejectedX - corrected.tiles.fixed.x - 0.00025) < 8e-9);
  live.openLeft();
  advanceTo(live, host, "right", true);
  const leftOnly = sample();
  assert.equal(leftOnly.tick, 5);
  assert.equal(leftOnly.shutters.reading.area, 0.5);
  assert.deepEqual(leftOnly.tiles.wing, before.tiles.wing);
  live.openRight();
  const unopened = live.status();
  assert.equal(unopened.cue, "retry-opening");
  assert.equal(unopened.scene.shutters.reading, leftOnly.shutters.reading);
  assert.equal(unopened.scene.tiles.wing, leftOnly.tiles.wing);
  assert.equal(unopened.scene.proposedArea, 0);
  live.retry();
  nextSample(live, host);
  if (mode === "irregular") {
    assert.deepEqual(
      detached.map(({ draws }) => draws.length),
      stoppedCounts,
    );
    primary = attach();
    secondary = attach();
    assert.ok(primary.draws[0].tick > 5);
    assert.equal(live.status().scene.shutters.reading.area, 0);
  }

  advanceTo(live, host, "strike", mode !== "irregular");
  host.paint();
  const resting = sample();
  const restHost = host.at();
  assert.equal(resting.arrivalTick, 115);
  assert.equal(resting.amps, 0);
  assert.ok(resting.sleeping && resting.wingFits);
  assert.equal(study.world.time.wake, undefined);
  const restingSteps = study.costs().native.steps;
  const wing = resting.tiles.wing.id;
  live.joinGlass();
  const joined = sample();
  const glazeSteps = study.costs().native.steps;
  assert.equal(restingSteps, glazeSteps);
  assert.equal(joined.glass.distance, 1.75);
  assert.notDeepEqual(resting.print.at, joined.print.at);
  assert.deepEqual(resting.print.original, joined.print.original);

  if (primary) {
    host.paint();
    const secondaryDraws = secondary?.draws.length;
    primary.view.flash();
    const start = host.at();
    // Miss an entire flash span. Its exposure still reflects the real time.
    for (const offset of [1000, 2000, 3000]) {
      host.jumpTo(start + offset);
      host.paint();
      meters.push(primary.draws.at(-1).meter);
    }
    assert.deepEqual(
      meters.map((value) => Number(value.toFixed(12))),
      [0.05, 0.1, 0.2],
    );
    assert.equal(secondary?.draws.length, secondaryDraws);
    if (secondary) assert.equal(secondary.draws.at(-1).meter, 0.2);
    primary.view.flash();
    host.jumpTo(host.at() + 1000);
    host.paint();
    assert.ok(Math.abs(primary.draws.at(-1).meter - 0.05) < 1e-12);
    primary.view.dispose();
    primary = attach();
    assert.equal(primary.draws[0].meter, 0.2);
    assert.equal(
      live.status().scene.glass.transmitted,
      joined.glass.transmitted,
    );
    assert.equal(live.status().tick, joined.tick);
  }

  const beforeSilence = host.measure();
  host.jumpTo(restHost + (hour + 0.125) / live.status().rate);
  assert.equal(host.measure().timers, 0);
  assert.equal(study.costs().native.steps, restingSteps);
  assert.equal(live.status().tick, resting.tick);
  live.strike();
  const armed = live.status();
  assert.equal(armed.tick - resting.tick, 360_000);
  assert.equal(study.costs().native.steps, restingSteps);
  assert.equal(host.measure().wakes, beforeSilence.wakes);
  nextSample(live, host);
  const hit = sample();
  assert.equal(hit.tick, resting.tick + 360_001);
  assert.equal(hit.tiles.wing.id, wing);
  assert.equal(hit.tiles.wing.vx, 0.5);
  assert.ok(Math.abs(hit.tiles.wing.x - resting.tiles.wing.x - 0.005) < 1e-7);
  const strike = study
    .transfers()
    .filter(({ source }) => source === "Free wing strike");
  assert.equal(strike.length, 1);
  assert.equal(strike[0].interval.end.value, hit.tick);
  assert.equal(strike[0].amount.target.id, wing);
  assert.equal(strike[0].amount.x.value, 1);

  advanceTo(live, host, "done", mode !== "irregular");
  host.paint();
  const final = sample();
  assert.equal(final.tiles.wing.id, wing);
  assert.ok(final.sleeping);
  assert.equal(final.tiles.wing.vx, 0);
  assert.equal(study.world.time.wake, undefined);
  assert.equal(study.costs().native.joints, 0);
  const names = study.contactNames();
  assert.ok(
    study
      .contactHistory()
      .some(({ contact }) =>
        [names.get(contact?.from), names.get(contact?.to)].includes(
          "wingBumper",
        ),
      ),
  );
  const unread = study.contactCursor.read();
  assert.ok(unread.some(({ payload }) => payload === "solved"));
  for (const { view } of shown) view.dispose();
  const physical = trace(study);
  const native = study.costs().native;
  live.dispose();
  assert.deepEqual([host.measure().timers, host.measure().paints], [0, 0]);
  assert.equal(study.contactCursor.read().at(-1).kind, "retirement");
  return {
    layout,
    rate,
    mode,
    accepted,
    physical,
    native,
    rejectedX,
    firstRest: resting.tick,
    renewedRest: final.tick,
    meters,
    drawn: shown.map(({ draws }) => draws.length),
    quietTicks: armed.tick - resting.tick,
    host: host.measure(),
  };
}

test("the installed live clock and actual two-view adapter preserve one sign trace", async () => {
  let reference;
  const variants = [];
  for (const [rateIndex, rate] of rates.entries()) {
    for (const [modeIndex, mode] of windows.entries()) {
      const layout = (rateIndex + modeIndex) % 2 ? "packed" : "record";
      const run = play(rate, mode, layout);
      reference ??= run;
      assert.deepEqual(
        run.accepted,
        reference.accepted,
        `${rate}/${mode} accepted readings`,
      );
      assert.deepEqual(
        run.physical,
        reference.physical,
        `${rate}/${mode} physics and transfers`,
      );
      assert.deepEqual(
        run.native,
        reference.native,
        `${rate}/${mode} native work`,
      );
      assert.equal(
        run.host.wakes,
        reference.host.wakes,
        `${rate}/${mode} deadline callbacks`,
      );
      const { accepted, physical, ...comparison } = run;
      variants.push(comparison);
    }
  }
  const directory = new URL("./evidence/", import.meta.url);
  await mkdir(directory, { recursive: true });
  await writeFile(
    new URL("glasswing-live.json", directory),
    JSON.stringify(
      {
        stepMilliseconds: 10,
        assumptions: {
          optics:
            "The study shows measured band irradiance, one sampled varnish mark, and independent presentation gains.",
          physics:
            "Rigid planar tiles, prescribed fields and no recoil on the coil, with a fixed bumper on the free wing's path.",
        },
        variants,
        accepted: reference.accepted,
        trace: reference.physical,
      },
      null,
      2,
    ) + "\n",
  );
});

test("a failed view and status observer leave the next physical deadline and other window live", () => {
  const host = clock();
  const study = glasswing(fork);
  const live = liveSign(study, host.host, (status) => {
    if (status.tick === 1) throw Error("broken status observer");
  });
  const healthy = recordedView(live, host);
  const fault = exposureView(
    live.observe,
    (scene) => {
      if (scene.tick > 0) throw Error("broken view");
    },
    host.presentation,
  );
  host.paint();
  live.play(true);
  host.run();
  host.paint();
  assert.equal(fault.failure?.error.message, "broken view");
  assert.equal(host.measure().timers, 1);
  advanceTo(live, host, "reverse", true);
  assert.equal(healthy.draws.at(-1).tick, 3);
  assert.equal(healthy.view.failure, undefined);
  fault.dispose();
  healthy.view.dispose();
  live.dispose();
  assert.deepEqual([host.measure().timers, host.measure().paints], [0, 0]);

  const restarted = glasswing(fork);
  const fresh = liveSign(restarted, host.host);
  const view = recordedView(fresh, host);
  host.paint();
  assert.equal(view.draws[0].tick, 0);
  assert.equal(view.draws[0].meter, 0.2);
  assert.notEqual(restarted.bodies.wing, study.bodies.wing);
  view.view.dispose();
  fresh.dispose();
});

test("a late native fault publishes the accepted prefix and disarms the clock", () => {
  const host = clock();
  let steps = 0;
  class BrokenWorld extends fork.World {
    step(...args) {
      if (++steps === 3) throw new WebAssembly.RuntimeError("native step lost");
      return super.step(...args);
    }
  }
  const study = glasswing({ ...fork, World: BrokenWorld });
  const clean = glasswing(fork);
  assert.ok(clean.advance(20, 2).accepted);
  const reference = clean.read();
  const live = liveSign(study, host.host);
  const view = recordedView(live, host);
  live.play(true);
  // The host woke late enough to owe three intervals. The third loses the
  // native state after all work through the second interval has committed.
  host.jumpTo(35);
  assert.doesNotThrow(() => host.run());
  host.paint();
  const stopped = live.status();
  assert.equal(stopped.fault, "numerical fault");
  assert.equal(stopped.running, false);
  assert.equal(stopped.tick, 2);
  assert.equal(stopped.backlog, 1);
  assert.equal(stopped.scene.remainder, "5");
  assert.deepEqual(
    Object.values(stopped.scene.tiles).map(numericPose),
    Object.values(reference.tiles).map(numericPose),
  );
  assert.equal(stopped.scene.tiles.wing.id, study.bodies.wing);
  assert.ok(
    stopped.scene.receipts.some(({ source }) => source === "Fixed coil"),
  );
  assert.equal(view.draws.at(-1).tick, 2);
  assert.equal(view.draws.at(-1).revision, stopped.revision);
  assert.equal(host.measure().timers, 0);
  assert.equal(study.world.read(study.state).cause, "numerical fault");
  live.play(true);
  live.step();
  live.setRate(0.045);
  assert.equal(live.status().tick, 2);
  assert.equal(host.measure().timers, 0);

  view.view.dispose();
  live.dispose();
  assert.ok(clean.dispose().accepted);
});

test("native work spends part of the span to the next absolute deadline", () => {
  const host = clock();
  class BusyWorld extends fork.World {
    step(...args) {
      const solved = super.step(...args);
      host.jumpTo(host.at() + 2.5);
      return solved;
    }
  }
  const study = glasswing({ ...fork, World: BusyWorld });
  const live = liveSign(study, host.host);
  live.play(true);
  const reversal = advanceTo(live, host, "reverse", false);
  assert.equal(reversal.tick, 3);
  assert.equal(reversal.nativeSteps, 3);
  assert.equal(host.measure().wakes, 3);
  assert.ok(
    host.at() >= 32.5 && host.at() < 33.5,
    `reached cue at ${host.at()} ms`,
  );
  live.dispose();
});

test("delivery readings belong to the accepted tick, including reopened windows", () => {
  const batch = glasswing(fork, "packed");
  const stepping = glasswing(fork, "record");
  assert.ok(batch.tick(3).accepted);
  for (let interval = 0; interval < 3; interval++)
    assert.ok(stepping.tick(1).accepted);
  const before = batch.read();
  const paid = (scene) =>
    scene.receipts.map(({ interval, source }) => [interval.end.value, source]);
  assert.deepEqual(paid(before), [
    [3, "Fixed coil"],
    [3, "Induced coil"],
  ]);
  assert.deepEqual(paid(stepping.read()), paid(before));
  assert.equal(stepping.read().revision, before.revision);

  const host = clock();
  const transport = liveSign(batch, host.host);
  const retained = [];
  const first = transport.observe((scene) => {
    retained.push(scene);
  });
  transport.setRate(0.045);
  assert.equal(transport.status().scene.receipts, before.receipts);
  first.unsubscribe();
  const reopened = transport.observe((scene) => {
    retained.push(scene);
  });
  assert.equal(retained.length, 2);
  assert.equal(retained[1].revision, retained[0].revision);
  assert.equal(retained[1].receipts, retained[0].receipts);
  reopened.unsubscribe();

  stepping.reverse();
  assert.equal(stepping.advance(10, 1).accepted, false);
  assert.deepEqual(paid(stepping.read()), paid(before));
  assert.ok(stepping.retry().accepted);
  assert.deepEqual(paid(stepping.read()), [
    [4, "Fixed coil"],
    [4, "Induced coil"],
    [4, "Steer fixed"],
    [4, "Steer soft"],
  ]);
  assert.ok(stepping.dispose().accepted);
  transport.dispose();
});

test("a glaze edit after an unattended hour records the current boundary", () => {
  const host = clock();
  const study = glasswing(fork);
  const live = liveSign(study, host.host);
  live.play(true);
  advanceTo(live, host, "reverse", false);
  live.reverse();
  advanceTo(live, host, "retry-reversal", false);
  live.retry();
  live.openLeft();
  advanceTo(live, host, "right", false);
  live.openRight();
  live.retry();
  const rested = advanceTo(live, host, "strike", false);
  host.jumpTo(host.at() + hour);
  live.joinGlass();
  const reworked = live.status();
  assert.equal(reworked.tick, rested.tick + 360_000);
  assert.equal(reworked.nativeSteps, rested.nativeSteps);
  assert.equal(reworked.scene.glass.kind, "joined");
  assert.equal(reworked.scene.tiles.wing, rested.scene.tiles.wing);
  assert.equal(host.measure().timers, 0);
  const mark = study.history().at(-1);
  assert.equal(mark.tick, reworked.tick);
  assert.equal(mark.revision, reworked.revision);
  assert.deepEqual(mark.print.original, rested.scene.print.original);

  live.strike();
  assert.equal(live.status().tick, reworked.tick);
  nextSample(live, host);
  assert.equal(live.status().tick, reworked.tick + 1);
  assert.equal(live.status().scene.tiles.wing.id, rested.scene.tiles.wing.id);
  assert.equal(live.status().scene.tiles.wing.vx, 0.5);
  live.dispose();

  const paused = liveSign(glasswing(fork), host.host);
  host.jumpTo(host.at() + hour);
  paused.joinGlass();
  assert.equal(paused.status().tick, 0);
  assert.equal(paused.status().nativeSteps, 0);
  assert.equal(paused.status().scene.glass.kind, "joined");
  paused.dispose();
});
