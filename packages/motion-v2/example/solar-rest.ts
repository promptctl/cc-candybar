import {
  accepted,
  createTimedWorld,
  current,
  type Tick,
} from "@promptctl/candymotion";
import { aim } from "./solar-aim.js";
import { guidedBody, mount } from "./solar-mechanics.js";
import { gust, inGust, lamp, threshold } from "./solar-pulse.js";
import { front, plate, population, select } from "./solar-surfaces.js";
import type { Beam } from "./sunshine.js";

import { result as ok } from "./result.js";
function check(ok: boolean, what: string) {
  if (!ok) throw new Error(what);
}

function measured(initial: number) {
  const body = guidedBody(initial);
  const starts: number[] = [];
  const motion: typeof body.motion = {
    ...body.motion,
    evolve(prior, input, interval) {
      starts.push(interval.start.value);
      return body.motion.evolve(prior, input, interval);
    },
  };
  return { ...body, motion, starts };
}

type Frame = readonly [rate: number, hostMs: number];
type Playback = readonly [Frame, Frame, Frame, Frame];

function run(
  [first, second, tail, quiet]: Playback,
  observe: boolean,
  initial = 0,
) {
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 1000 });
  function deliver([rate, ms]: Frame) {
    if (rate !== w.time.rate) ok(w.time.setRate(rate));
    const result = w.time.elapse({ unit: "host ms", value: ms });
    ok(result);
    return result;
  }

  const flakes = population(2);
  flakes.append([0, 0, 3, -1]);
  const b = select(flakes.append([3, -1, 0.5, -1]));
  const flake = flakes.surface.read(b);
  const aBody = measured(initial);
  const bBody = measured(6);
  const exposures: number[] = [];
  const beam: Beam = {
    sample(at, time) {
      exposures.push(time.value);
      return lamp.sample(at, time);
    },
  };
  const winds: number[] = [];
  const [a, v, port, goal, sensor, paint, surface, time, , law, , sender] = ok(
    w.edit((d) => {
      const { speed } = gust(d);
      const sample = (t: Tick) => {
        winds.push(t.value);
      };
      const left = inGust(d, plate.read(front).at, speed, aBody, sample);
      const right = inGust(d, flake.at, speed, bBody, sample);
      const reached = d.install({ id: Symbol("at speed"), initial: false });
      const sensor = d.evolve(
        [reached],
        threshold,
        ["speed"],
        { speed: current(right.speed) },
        (n) => n,
      );
      const tint = d.install({ id: Symbol("paint"), initial: "blue" });
      return [
        left.speed,
        right.speed,
        right.port,
        reached,
        sensor,
        tint,
        ...aim(d, flake, beam, w.time.tick, right.port),
      ] as const;
    }),
  );
  const unread = ok(w.subscribe(sensor));
  const evaluating: number[] = [];
  const trace = observe
    ? ok(
        w.trace([], (record) => {
          if (record.cause.kind === "interval")
            evaluating.push(record.cause.interval.start.value);
        }),
      )
    : undefined;
  const readings: number[] = [];
  function speeds(left: number, right: number) {
    check(ok(w.read(a)) === left && ok(w.read(v)) === right, "speeds");
  }
  function rest() {
    const view = ok(w.inspect());
    const connection = view.work.find((item) => item.owner === sender);
    const waiting = view.work.find((item) => item.owner === sensor)?.waits;
    check(
      connection?.kind === "contribution" && connection.to === port,
      "lost receiver",
    );
    check(
      !ok(w.read(goal)) &&
        waiting?.length === 1 &&
        waiting[0]?.role === "speed" &&
        waiting[0].cause === "below 10 m/s",
      "unmet target lost its wait",
    );
    check(
      !view.paused &&
        !view.wake &&
        !view.unavailable &&
        !w.time.wake &&
        !w.needsCalculation &&
        view.work.every((job) => !job.trigger) &&
        !view.scheduled.length,
      "unnecessary wake",
    );
    speeds(0, 0);
  }

  const active = ok(w.inspect());
  check(
    active.work.find((job) => job.owner === law)?.trigger?.kind ===
      "installed" && active.wake?.tick.value === 1,
    "initial work",
  );
  deliver(first);
  speeds(4, 4.5);
  if (initial === 4) {
    const active = ok(w.inspect()).work;
    check(
      active.some(
        (job) =>
          job.kind === "contribution" &&
          job.trigger?.kind === "input" &&
          job.trigger.role === "air" &&
          job.inputs.some((i) => i.role === "speed" && i.endpoint === a),
      ),
      "co-moving body missed wind change",
    );
  }
  deliver(second);
  speeds(0, 0);
  check(w.time.wake?.tick.value === 3, "last wind sample");
  deliver(tail);
  check(
    w.time.tick.value === 3 && w.time.remainder.decimal === "150",
    "delivery remainder",
  );
  rest();

  const watch = observe
    ? ok(
        w.watch(
          [accepted(v)],
          (n) => n,
          (reading) => readings.push(reading.result),
        ),
      )
    : undefined;
  rest();
  const copy = ok(w.read(surface));
  ok(
    w.set(surface, {
      at: { ...copy.at },
      projectedArea: { ...copy.projectedArea },
    }),
  );
  rest();
  ok(w.set(paint, "gold"));
  rest();
  const revision = w.revision;
  const idle = deliver(quiet);
  check(
    idle.completed === 360000 &&
      !idle.transfers.length &&
      !idle.occurrences.length &&
      w.revision === revision &&
      w.time.tick.value === 360003 &&
      w.time.remainder.decimal === "150",
    "idle interval advanced work",
  );
  rest();
  check(
    aBody.starts.join() === "0,1,2" &&
      bBody.starts.join() === "0,1,2" &&
      evaluating.join() === (observe ? "0,1,2" : "") &&
      exposures.join() === "0" &&
      winds.length === 6,
    "unexpected idle calls",
  );

  ok(w.set(time, w.time.tick));
  const wake = ok(w.inspect());
  const ready = wake.work.filter((item) => item.trigger);
  const trigger = ready[0]?.trigger;
  check(
    ready.length === 1 &&
      ready[0]?.owner === law &&
      trigger?.kind === "input" &&
      trigger.endpoint === time &&
      trigger.role === "tick" &&
      wake.wake?.tick.value === 360004,
    "wrong wake",
  );
  const pulse = deliver(tail);
  speeds(0, 1);
  const [ray] = pulse.transfers;
  check(
    pulse.transfers.length === 1 &&
      ray?.source === "radiation" &&
      ray.interval.start.value === 360003,
    "backdated light",
  );
  deliver(second);
  speeds(0, 0);
  deliver(first);
  rest();
  check(
    w.time.tick.value === 360006 &&
      w.time.remainder.decimal === "300" &&
      aBody.starts.join() === "0,1,2" &&
      bBody.starts.join() === "0,1,2,360003,360004,360005" &&
      evaluating.join() === (observe ? bBody.starts.join() : "") &&
      exposures.join() === "0,360003" &&
      winds.join() === "0,0,1,1,2,2,360004,360005",
    "unrelated work or skipped interval",
  );
  check(
    !trace?.failure &&
      !watch?.failure &&
      readings.join() === (observe ? "0,1,0" : ""),
    "passive observer",
  );
  const stops = unread.read();
  check(
    stops.length === 2 &&
      stops.every((e) => e.kind === "occurrence" && e.payload === "stopped") &&
      stops[0]?.tick.value === 2 &&
      stops[1]?.tick.value === 360005 &&
      !unread.read().length,
    "stop delivery",
  );
  ok(w.dispose());
  flakes.dispose();
}

// Host budgets deliver 1080, 1170, 900 and 360000000 simulation ms.
const normal: Playback = [
  [1, 1080],
  [1, 1170],
  [1, 900],
  [1, 360_000_000],
];
const slow: Playback = [
  [0.045, 24000],
  [0.045, 26000],
  [0.045, 20000],
  [0.045, 8_000_000_000],
];
run(normal, false);
run(normal, true);
// A co-moving plate feels no initial drag. Only the falling wind can wake it.
run(normal, true, 4);
run(normal, true, 6);
run(slow, true);
run([normal[0], slow[1], [0.5, 1800], [0.5, 720_000_000]], true);

// Different sample instants can have the same irradiance. Reassigning the
// current instant is an ordinary unchanged input.
const steady = createTimedWorld(Symbol(), {
  unit: "simulation ms",
  value: 1000,
});
const [speed, , sampleTick] = ok(
  steady.edit((d) => {
    const body = mount(d, guidedBody(0));
    return [
      body.speed,
      ...aim(d, plate.read(front), lamp, steady.time.tick, body.port),
    ] as const;
  }),
);
for (const [at, expected, count] of [
  [0, 2, 1],
  [1, 6, 1],
  [2, 10, 1],
  [2, 10, 0],
] as const) {
  ok(steady.set(sampleTick, { unit: "simulation tick", value: at }));
  const report = steady.time.advance(1);
  ok(report);
  check(
    ok(steady.read(speed)) === expected && report.transfers.length === count,
    "wrong exposure count",
  );
}
const heldTick = ok(steady.read(sampleTick));
// @ts-expect-error A host timestamp cannot replace the accepted exposure tick.
const wrongTick = steady.set(sampleTick, { unit: "host ms", value: 3 });
check(
  !wrongTick.accepted &&
    ok(steady.read(sampleTick)).value === heldTick.value &&
    !steady.time.wake,
  "invalid exposure edit changed the accepted tick",
);
ok(steady.dispose());
