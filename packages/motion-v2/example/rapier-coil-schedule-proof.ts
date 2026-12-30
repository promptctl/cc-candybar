import type { Advance, Receiving, Tick } from "@promptctl/candymotion";
import {
  loadRapier,
  type AssemblyFrame,
  type AssemblyInput,
  type BodyForce,
  type BodyId,
} from "@promptctl/candymotion/rapier";
import { ms } from "./drive.js";
import { onDemand, playback } from "./host.js";
import { coilSchedule, uniformCoil } from "./rapier-coil-schedule.js";
import { fixedSource } from "./rapier-magnetic-materials.js";
import { result } from "./result.js";

const fork = await loadRapier();
const K = 360_200;
const tick = (value: number): Tick => ({ unit: "simulation tick", value });
type Trial = ReturnType<typeof coilSchedule>;
type Reading = ReturnType<Trial["read"]>;
type Work = Pick<
  Reading,
  | "steps"
  | "snapshots"
  | "restores"
  | "selections"
  | "evaluations"
  | "measurements"
>;

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}
function same(actual: unknown, expected: unknown, message: string) {
  check(JSON.stringify(actual) === JSON.stringify(expected), message);
}
function near(actual: number, expected: number, message: string) {
  check(Math.abs(actual - expected) < 1e-6, `${message}: ${actual}`);
}
function work({
  steps,
  snapshots,
  restores,
  selections,
  evaluations,
  measurements,
}: Work) {
  return { steps, snapshots, restores, selections, evaluations, measurements };
}
function meter({ sampledAt, current, flux, gradient }: Reading) {
  return [sampledAt, current, flux, gradient];
}
function motion({ x, y, vx, vy, angle, spin, sleeping }: Reading["pose"]) {
  return { x, y, vx, vy, angle, spin, sleeping };
}
function loads<W extends symbol>(
  trial: { port: Receiving<W, AssemblyInput>; id: BodyId },
  advance: Advance,
) {
  return advance.transfers.map((entry) => {
    check(
      entry.kind === "contribution" &&
        entry.source === fixedSource &&
        entry.to === trial.port,
      "coil receipt named the wrong source or live assembly",
    );
    const load = entry.amount as BodyForce;
    check(
      load.target.id === trial.id &&
        load.target.accepts === "N" &&
        load.x.unit === "N",
      "coil receipt missed the fixed member or changed the load unit",
    );
    return [entry.interval.start.value, entry.interval.end.value, load.x.value];
  });
}

function run(mode: "clean" | "refuse" | "cancel") {
  const trial = coilSchedule(fork);
  const { world, state, id } = trial;
  const { time } = world;
  result(time.advance(200));
  const settled = trial.read();
  check(
    settled.pose.sleeping && time.wake === undefined,
    "the waiting assembly was active",
  );
  const [, , reversal] = result(trial.schedule(tick(K)));
  const pending = () =>
    result(world.inspect()).scheduled.map(({ tick }) => tick.value);
  const deadline = () =>
    time.wake && [time.wake.tick.value, time.wake.delay.value];
  same(pending(), [K, K + 1, K + 4, K + 5], "wrong physical boundaries");
  same(deadline(), [K, 3_600_000], "quiet hour has an extra deadline");

  const expectEarly = () => {
    same(
      [time.tick.value, time.remainder.decimal, meter(trial.read())],
      [K - 1, "9", [0, 0, 0, 0]],
      "an early wake published a coil setting",
    );
    same(
      work(trial.read()),
      work(settled),
      "quiet time evaluated a field or ran Rapier",
    );
    check(
      trial.read().pose === settled.pose,
      "quiet time replaced the accepted pose",
    );
  };

  let boundary: Advance;
  if (mode === "refuse") {
    result(time.setRate(0.5, ms(3_599_994)));
    same(
      [time.tick.value, time.remainder.decimal, deadline()],
      [K - 1, "4", [K, 12]],
      "rate change charged elapsed time at the new rate",
    );
    result(time.pause());
    result(time.elapse(ms(60_000)));
    same(
      [time.tick.value, time.remainder.decimal, deadline(), pending()],
      [K - 1, "4", undefined, [K, K + 1, K + 4, K + 5]],
      "paused host time changed the physical schedule",
    );
    result(time.resume());
    same(deadline(), [K, 12], "resume changed the pending deadline");
    result(time.elapse(ms(10)));
    same(deadline(), [K, 2], "early delivery spent too much host time");
    expectEarly();
    boundary = time.elapse(ms(2));
  } else {
    result(time.elapse(ms(3_599_999)));
    same(deadline(), [K, 1], "the first edit fired early");
    expectEarly();
    boundary = time.elapse(ms(1));
  }
  result(boundary);
  const firstEdit = trial.read();
  same(meter(firstEdit), [K, 1, 0.2, 0.2], "first accepted winding reading");
  check(
    firstEdit.steps === settled.steps &&
      firstEdit.pose === settled.pose &&
      boundary.transfers.length === 0 &&
      deadline()?.[0] === K + 1,
    "coil setting was delivered in the interval ending at the edit",
  );

  let acceptedLoads: ReturnType<typeof loads>;
  if (mode === "refuse") {
    let attempted: Reading["pose"] | undefined;
    const guard = result(
      world.connect(
        [
          {
            role: "sign",
            accepts(frame: AssemblyFrame) {
              const proposed = frame.get(id)!;
              if (proposed.x <= 0.5008) return true;
              attempted = proposed;
              return false;
            },
          },
        ] as const,
        { sign: state },
      ),
    );
    const refused = time.elapse(ms(106));
    check(
      !refused.accepted && refused.cause === "incompatible endpoint",
      "no real late veto",
    );
    const prefix = trial.read();
    same(
      [
        refused.completed,
        prefix.tick,
        time.backlog,
        time.remainder.decimal,
        pending(),
      ],
      [4, K + 4, 1, "3", [K + 5]],
      "refusal lost the four accepted intervals, owed step or pending turn-off",
    );
    same(
      meter(prefix),
      [K + 4, -2, -0.4, -0.4],
      "refusal lost the committed drive",
    );
    check(
      prefix.steps - firstEdit.steps === 5,
      "veto ran before the fifth native solve",
    );
    near(prefix.pose.x, 0.5006687045, "refusal changed the accepted pose");
    near(prefix.pose.vx, 0.035, "refusal changed the accepted speed");
    check(
      attempted && attempted.x > 0.5008,
      "expected distinct real provisional pose",
    );
    near(attempted.vx, 0.025, "provisional reversed speed");
    result(world.withdraw(guard));
    const retry = time.elapse(ms(0));
    result(retry);
    const recovered = trial.read();
    same(
      [
        retry.completed,
        recovered.tick,
        time.backlog,
        time.remainder.decimal,
        recovered.steps - prefix.steps,
        recovered.restores - prefix.restores,
        recovered.evaluations - prefix.evaluations,
      ],
      [1, K + 5, 0, "3", settled.steps + 5, 1, 1],
      "one accepted solve was confused with native replay or elapsed time",
    );
    same(
      loads(trial, retry),
      [[K + 4, K + 5, -2]],
      "retry repeated an accepted force",
    );
    acceptedLoads = [...loads(trial, refused), ...loads(trial, retry)];
  } else {
    const loadsAt: ReturnType<typeof loads> = [];
    const sampled = [meter(firstEdit)];
    for (let interval = 1; interval <= 5; interval++) {
      const advance = time.elapse(ms(10));
      result(advance);
      loadsAt.push(...loads(trial, advance));
      sampled.push(meter(trial.read()));
      if (mode === "cancel" && interval === 3) {
        result(world.withdraw(reversal));
        same(
          pending(),
          [K + 5],
          "cancelling the reversal also cancelled turn-off",
        );
      }
    }
    same(
      sampled,
      [
        [K, 1, 0.2, 0.2],
        [K + 1, 2, 0.4, 0.4],
        [K + 1, 2, 0.4, 0.4],
        [K + 1, 2, 0.4, 0.4],
        mode === "cancel" ? [K + 1, 2, 0.4, 0.4] : [K + 4, -2, -0.4, -0.4],
        [K + 5, 0, 0, 0],
      ],
      "held meter missed an accepted edit or polled between edits",
    );
    result(time.elapse(ms(3)));
    acceptedLoads = loadsAt;
  }

  const off = trial.read();
  same(meter(off), [K + 5, 0, 0, 0], "turn-off remained pending");
  same(
    acceptedLoads,
    [1, 2, 2, 2, mode === "cancel" ? 2 : -2].map((value, i) => [
      K + i,
      K + i + 1,
      value,
    ]),
    "signed forces arrived in the wrong physical intervals",
  );
  same(pending(), [], "spent or cancelled source remained pending");
  near(off.pose.vx, mode === "cancel" ? 0.045 : 0.025, "speed after turn-off");
  const unforced = time.elapse(ms(mode === "refuse" ? 20 : 10));
  result(unforced);
  const coast = trial.read();
  same(loads(trial, unforced), [], "turned-off coil still delivered a term");
  near(coast.pose.x, off.pose.x + off.pose.vx * 0.01, "actual unforced drift");
  near(coast.pose.vx, off.pose.vx, "turn-off interrupted accepted velocity");

  result(time.advance(500));
  check(
    trial.read().pose.sleeping && !time.wake,
    "the unloaded piece never settled",
  );
  const tail = work(trial.read());
  result(time.advance(1));
  same(work(trial.read()), tail, "the settled tail requested unnecessary work");
  result(trial.dispose());
  return { acceptedLoads, off: motion(off.pose), coast: motion(coast.pose) };
}

same(
  run("refuse"),
  run("clean"),
  "retry at another host rate changed accepted motion",
);
run("cancel");

{
  const trial = coilSchedule(fork);
  const { time } = trial.world;
  result(time.advance(200));
  result(trial.schedule(tick(201)));
  const pose = trial.read().pose;
  const removal = trial.world.set(trial.state, {
    kind: "remove",
    id: trial.id,
  });
  check(
    !removal.accepted &&
      removal.cause === "incompatible endpoint" &&
      trial.read().pose === pose,
    "a scheduled sender lost its live member",
  );
  result(time.advance(1));
  const loaded = time.advance(1);
  result(loaded);
  same(
    loads(trial, loaded),
    [[201, 202, 1]],
    "refused removal changed the next scheduled receipt",
  );
  result(trial.dispose());
}

function failSecondSolve() {
  let attempted: number | undefined;
  class FaultOnSecond extends fork.World {
    override step(
      ...args: Parameters<InstanceType<typeof fork.World>["step"]>
    ) {
      if (attempted !== undefined && ++attempted === 2)
        throw new WebAssembly.RuntimeError("lost the native coil solve");
      return super.step(...args);
    }
  }
  return {
    engine: { ...fork, World: FaultOnSecond },
    arm: () => {
      attempted = 0;
    },
  };
}

// A lost native world can stop new reads after accepting an earlier interval.
// The station still has that interval's published motion and drive reading.
{
  const failure = failSecondSolve();
  const trial = coilSchedule(failure.engine);
  const { time } = trial.world;
  result(time.advance(200));
  result(trial.schedule(tick(K)));
  result(time.elapse(ms(3_600_000)));
  failure.arm();
  const stopped = time.elapse(ms(25));
  check(
    !stopped.accepted && stopped.cause === "numerical fault",
    "terminal native loss was not reported",
  );
  const accepted = trial.read();
  same(
    [stopped.completed, accepted.tick, time.backlog, time.remainder.decimal],
    [1, K + 1, 1, "5"],
    "terminal failure lost the accepted prefix or physical debt",
  );
  same(
    meter(accepted),
    [K + 1, 2, 0.4, 0.4],
    "lost the committed boundary setting",
  );
  same(loads(trial, stopped), [[K, K + 1, 1]], "lost the first applied force");
  near(accepted.pose.vx, 0.005, "lost the accepted terminal pose");
  check(!time.wake, "a terminal loss was automatically rescheduled");
  result(trial.dispose());
}

{
  const trial = uniformCoil(fork);
  const { time } = trial.world;
  result(time.advance(200));
  const settled = trial.read();
  check(
    settled.pose?.sleeping && !time.wake,
    "powered receiver did not settle",
  );
  same([settled.flux, settled.gradient], [0.4, 0], "missing uniform reading");

  let now = 0;
  let arms = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  const clock = playback(time, now);
  const reports: Advance[] = [];
  const advance = (at: number) => {
    const report = clock.advance(at);
    reports.push(report);
    return report;
  };
  const attached = onDemand(
    { time, advance },
    now,
    {
      performance: { now: () => now },
      setTimeout(run, delay) {
        check(timers.size === 0, "host armed more than one timer");
        const handle = ++arms;
        timers.set(handle, { at: now + delay, run });
        return handle;
      },
      clearTimeout: (handle) => {
        timers.delete(handle);
      },
    },
    () => {},
    (cause) => {
      throw Error(cause);
    },
  );
  const account = attached.input(advance);
  now = 3_600_000;
  account();
  same(
    [time.tick.value, arms, timers.size, loads(trial, reports.at(-1)!)],
    [K, 0, 0, []],
    "the powered uniform field requested elapsed work",
  );
  const before = trial.read();
  same(
    work(before),
    work(settled),
    "the quiet hour selected or solved something",
  );
  check(before.pose === settled.pose, "quiet time replaced the accepted body");

  attached.input(clock.input(() => trial.setGradient(0.4)))();
  check(
    trial.read().pose === settled.pose,
    "the gradient edit itself moved the body",
  );
  const delivered: ReturnType<typeof loads> = [];
  for (const step of [1, 2, 3]) {
    const entry = timers.entries().next().value;
    check(entry, "a real gradient did not arm a host timer");
    const [handle, timer] = entry;
    same(
      [timer.at - now, timers.size],
      [10, 1],
      "the wake is not one physical interval away",
    );
    now = timer.at;
    timers.delete(handle);
    timer.run();
    delivered.push(...loads(trial, reports.at(-1)!));
    const sample = trial.read();
    check(sample.pose, "the active receiver disappeared");
    near(
      sample.pose.vx,
      step * 0.01,
      "sustained gradient did not accelerate the body",
    );
    same(
      [sample.steps - before.steps, sample.measurements, sample.flux, arms],
      [step, before.measurements, 0.4, step + 1],
      "one gradient interval woke another probe or performed extra work",
    );
  }
  same(
    delivered,
    [0, 1, 2].map((i) => [K + i, K + i + 1, 2]),
    "the held gradient missed a continuous load",
  );

  const stale = timers.values().next().value;
  check(stale, "the live writer did not have a next appointment");
  const retained = trial.read().pose;
  const partial = trial.world.set(trial.state, {
    kind: "remove",
    id: trial.id,
  });
  check(
    !partial.accepted &&
      partial.cause === "incompatible endpoint" &&
      trial.read().pose === retained,
    "a partial retirement removed the active uniform receiver",
  );
  const dependency = result(
    trial.world.connect(
      [
        {
          role: "receiver",
          accepts: (frame: AssemblyFrame) => Boolean(frame.get(trial.id)),
        },
      ] as const,
      { receiver: trial.state },
    ),
  );
  const revision = trial.world.revision;
  const refusal = trial.retireReceiver();
  const dueTick = () => time.wake?.tick.value;
  check(
    !refusal.accepted &&
      refusal.cause === "required endpoint" &&
      trial.world.revision === revision &&
      trial.read().pose === retained &&
      dueTick() === K + 4,
    "a refused retirement changed accepted authority or motion",
  );
  result(trial.world.withdraw(dependency));
  attached.input(clock.input(() => trial.retireReceiver()))();
  const retired = trial.read();
  check(
    !retired.pose &&
      !trial.world.read(trial.state).accepted &&
      !time.wake &&
      timers.size === 0,
    "retirement left a receiver or timer live",
  );
  const completed = reports.length;
  stale.run();
  same(reports.length, completed, "a retired timer could still solve");
  attached.input(clock.input(() => trial.setBias(0.6)))();
  const powered = trial.read();
  same(
    [powered.flux, powered.sampledAt, powered.measurements, arms, timers.size],
    [0.6, K + 3, retired.measurements + 1, 4, 0],
    "the independent meter did not publish after retirement",
  );
  now += 3_600_000;
  account();
  same(
    [time.tick.value, work(trial.read()), arms, loads(trial, reports.at(-1)!)],
    [K + 3 + 360_000, work(powered), 4, []],
    "the retired receiver resumed physical work",
  );
  attached.stop();
  result(trial.dispose());
}

{
  const failure = failSecondSolve();
  const trial = uniformCoil(failure.engine);
  const { time } = trial.world;
  result(time.advance(200));
  result(trial.setGradient(0.4));
  failure.arm();
  const stopped = time.elapse(ms(25));
  check(
    !stopped.accepted && stopped.cause === "numerical fault",
    "missing terminal native refusal",
  );
  const reading = trial.read();
  same(
    [
      stopped.completed,
      reading.tick,
      reading.flux,
      reading.gradient,
      time.backlog,
      time.remainder.decimal,
    ],
    [1, 201, 0.4, 0.4, 1, "5"],
    "native loss removed an already accepted probe or gradient",
  );
  check(reading.pose, "native loss retired the accepted pose");
  near(reading.pose.vx, 0.01, "lost the accepted uniform-field drift");
  same(
    loads(trial, stopped),
    [[200, 201, 2]],
    "lost the accepted force on the terminal prefix",
  );
  result(trial.dispose());
}
