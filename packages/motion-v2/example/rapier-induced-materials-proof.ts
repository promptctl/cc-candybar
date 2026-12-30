import {
  accepted,
  createTimedWorld,
  inducedMoment,
  sampleField,
  type Field,
  type Quantity,
} from "@promptctl/candymotion";
import { assembly, loadRapier, type Body } from "@promptctl/candymotion/rapier";
import { probePoint } from "./magnetic-reading.js";
import {
  contributeInduced,
  inducedSource,
  kickSource,
  magneticMaterialsStudy,
} from "./rapier-induced-materials.js";
import { fixedSource } from "./rapier-magnetic-materials.js";
import { result } from "./result.js";

const fork = await loadRapier();
function check(test: unknown, description: string): asserts test {
  if (!test) throw Error(description);
}
function near(actual: number, expected: number, label: string) {
  check(Math.abs(actual - expected) < 1e-6, `${label}: ${actual}`);
}
function same(a: unknown, b: unknown, label: string) {
  check(JSON.stringify(a) === JSON.stringify(b), label);
}

type Trial = ReturnType<typeof magneticMaterialsStudy>;
type Reading = ReturnType<Trial["read"]>;
function poses({ fixed, induced, inert }: Reading) {
  return [fixed, induced, inert];
}
function amounts(trial: Trial, sample: Reading) {
  return sample.receipts
    .map(({ source, unit, value, target }) => {
      const role =
        source === fixedSource
          ? "fixed"
          : source === inducedSource
            ? "induced"
            : "inert";
      check(target === trial.ids[role], "a receipt targeted another live body");
      check(
        source === kickSource ? unit === "N s" : unit === "N",
        "wrong load unit",
      );
      return { source, value, unit };
    })
    .sort((a, b) => a.source.localeCompare(b.source));
}
function effort(reading: Reading, source: string) {
  return reading.receipts.find((entry) => entry.source === source)?.value ?? 0;
}

for (const [initialCurrent, initialBias, fixed, induced] of [
  [2, 0, 2, 2],
  [-2, 0, -2, 2],
  [2, 0.2, 2, 3],
  [2, -0.4, 2, 0],
  [2, -0.5, 2, -0.5],
  [0, 0.2, 0, 0],
] as const) {
  const states = [false, true].map((reversed) => {
    const trial = magneticMaterialsStudy(fork, "compare", {
      initialCurrent,
      initialBias,
      reversed,
    });
    const initial = trial.read();
    near(initial.fixedForce, fixed, "initial held force");
    near(initial.inducedForce, induced, "initial induced force");
    result(trial.advance());
    const sample = trial.read();
    near(effort(sample, fixedSource), fixed, "signed fixed receipt");
    near(effort(sample, inducedSource), induced, "signed induced receipt");
    near(sample.fixed.vx, fixed / 20, "fixed velocity");
    near(sample.induced.vx, induced / 20, "induced velocity");
    near(sample.inert.vx, 0.2, "coasting bead velocity");
    near(sample.inert.x, 0.52, "coasting bead displacement");
    check(sample.steps === 1, "three bodies took more than one native solve");
    const loads = amounts(trial, sample);
    check(
      loads.length === Number(fixed !== 0) + Number(induced !== 0),
      "wrong receipt count",
    );
    result(trial.dispose());
    return { loads, motion: poses(sample) };
  });
  same(
    states[0],
    states[1],
    "reversed registration changed accepted loads or motion",
  );
}

for (const reversed of [false, true]) {
  const idle = magneticMaterialsStudy(fork, "compare", {
    initialCurrent: 0,
    inertSpeed: 0,
    reversed,
  });
  result(idle.advance(60));
  const before = idle.read();
  check(!idle.wake, "zero-gradient assembly did not settle");
  result(idle.setBias(0.2));
  check(idle.wake, "the independent flux reader missed a bias edit");
  result(idle.advance());
  const after = idle.read();
  same(
    [
      after.fixedSelections,
      after.fixedEvaluations,
      after.inducedEvaluations,
      after.steps,
    ],
    [
      before.fixedSelections,
      before.fixedEvaluations,
      before.inducedEvaluations + 1,
      before.steps,
    ],
    "a bias edit caused work outside its selected induced reader",
  );
  same(after.receipts, [], "nonzero bias with zero gradient produced a load");
  same(
    after.readerMeasurements,
    [before.readerMeasurements[0], before.readerMeasurements[1] + 1],
    "a bias edit also measured the fixed reading",
  );
  near(after.flux, 0.2, "retained bias reading");
  check(!idle.wake, "measured zero repeatedly requested work");
  result(idle.setBias(0.2));
  check(!idle.wake, "equal copied flux settings requested work");
  result(idle.dispose());
}

const unrelated = magneticMaterialsStudy(fork, "compare", {
  initialCurrent: 0,
});
const untouched = unrelated.read();
result(unrelated.advance());
const drifted = unrelated.read();
near(drifted.inert.x, 0.52, "independent bead actually drifted");
same(
  drifted.readerMeasurements,
  untouched.readerMeasurements,
  "the moving bead triggered a magnetic measurement",
);
same(
  unrelated.read().readerMeasurements,
  untouched.readerMeasurements,
  "reading an accepted picture resampled a field",
);
result(unrelated.dispose());

const range = magneticMaterialsStudy(fork);
const steady = range.read();
check(
  !range.setBias(Number.MAX_VALUE).accepted,
  "unrepresentable bias was published",
);
same(
  range.read(),
  steady,
  "an invalid drive changed the accepted field reader",
);
result(range.setBias(0.2));
near(
  range.read().inducedForce,
  3,
  "the valid edit did not reach the field reader",
);
result(range.turnOff());
result(range.setBias(Number.MAX_VALUE));
const uniform = range.read();
same(
  [uniform.flux, uniform.inducedForce],
  [Number.MAX_VALUE, 0],
  "the zero gradient incorrectly limited the uniform reading",
);
check(!range.reverse().accepted, "unrepresentable force on restart accepted");
same(range.read(), uniform, "a refused restart changed the accepted field");
result(range.dispose());

const moving = magneticMaterialsStudy(fork);
result(moving.advance());
const first = moving.read();
near(first.induced.x, 0.50625, "first continuous interval displacement");
result(moving.advance());
const moved = moving.read();
near(effort(moved, inducedSource), 2.0125, "moving coil start sample");
const batch = magneticMaterialsStudy(fork);
const advanced = batch.advance(2);
result(advanced);
same(
  advanced.transfers.map((entry) => entry.interval.end.value),
  [1, 1, 2, 2],
  "the complete simulation report lost a physical interval",
);
const latest = batch.read();
same(poses(latest), poses(moved), "batching changed physical motion");
same(
  latest.receipts.map(({ tick }) => tick),
  [2, 2],
  "the displayed receipts mix two accepted intervals",
);
same(
  amounts(batch, latest),
  amounts(moving, moved),
  "last applied load differs",
);
result(batch.dispose());
result(moving.dispose());

const refused = magneticMaterialsStudy(fork, "retry");
const clean = magneticMaterialsStudy(fork, "compare", { kick: true });
const veto = refused.attempt();
check(
  !veto.accepted && veto.cause === "incompatible endpoint",
  "missing late veto",
);
result(clean.advance());
const prefix = refused.read();
check(prefix.attemptedX !== undefined, "missing refused native pose");
near(prefix.attemptedX, 0.52253908, "refused native pose");
same(
  [prefix.tick, prefix.owed, prefix.remainder, prefix.steps, prefix.restores],
  [1, 1, "5", 2, 0],
  "refusal lost its accepted prefix or debt",
);
same(poses(prefix), poses(clean.read()), "refused pose was published");
same(
  amounts(refused, prefix),
  amounts(clean, clean.read()),
  "prefix lost a native receipt",
);
near(effort(prefix, kickSource), 0.06, "prefix independent kick");

result(clean.setBias(-0.5));
result(clean.advance());
result(refused.correctBiasAndRetry());
const retried = refused.read();
same(
  poses(retried),
  poses(clean.read()),
  "accepted retry diverged from the changed control",
);
same(
  amounts(refused, retried),
  amounts(clean, clean.read()),
  "retry evidence differs",
);
near(effort(retried, fixedSource), 2, "unchanged fixed force");
near(effort(retried, inducedSource), -0.4875, "changed induced force");
near(retried.induced.x, 0.51472652, "accepted corrected pose");
near(retried.induced.vx, 0.075625, "accepted corrected velocity");
same(
  [
    retried.tick,
    retried.owed,
    retried.remainder,
    retried.receipts.length,
    retried.steps - prefix.steps,
    retried.restores - prefix.restores,
    retried.fixedEvaluations - prefix.fixedEvaluations,
    retried.inducedEvaluations - prefix.inducedEvaluations,
  ],
  [2, 0, "5", 2, 2, 1, 1, 1],
  "retry did not separate one replay from one accepted solve and two new receipts",
);
for (const trial of [refused, clean]) {
  result(trial.turnOff());
  result(trial.advance());
  const sample = trial.read();
  same(sample.receipts, [], "turn-off delivered a force");
  same(
    [sample.current, sample.gradient, sample.flux],
    [0, 0, -0.5],
    "turn-off removed the independent magnetic bias",
  );
  near(
    sample.induced.vx,
    retried.induced.vx,
    "turn-off stopped accepted velocity",
  );
  near(
    sample.induced.x,
    retried.induced.x + retried.induced.vx * 0.1,
    "inertial drift",
  );
  result(trial.dispose());
}

// An independent author lends one quantity row to two field providers.
// Both must see the actual same start point and tick before the native solve.
{
  const world = createTimedWorld(Symbol("Independent magnetic fields"), {
    unit: "simulation ms",
    value: 100,
  });
  const body: Body = {
    id: Symbol("Recipient"),
    x: 0.5,
    y: 2,
    shape: { kind: "box", halfWidth: 1, halfHeight: 0.5 },
    motion: { kind: "dynamic", density: 1 },
  };
  const [state, port] = result(
    world.edit((draft) =>
      assembly(draft, fork, { gravity: { x: 0, y: 0 }, bodies: [body] }),
    ),
  );
  const id = result(world.read(state)).member(body.id)!;
  const start = () => result(world.read(state)).get(id)!;
  const row: { unit: "T" | "T/m"; value: number } = { unit: "T", value: 0 };
  const visits: Array<readonly [string, number, number, number]> = [];
  function field<Unit extends "T" | "T/m">(
    unit: Unit,
    sample: (x: number, tick: number) => number,
  ): Field<Quantity<Unit>> {
    return {
      sample({ x, y }, when) {
        visits.push([unit, x, y, when.value]);
        row.unit = unit;
        row.value = sample(x, when.value);
        return row as Quantity<Unit>;
      },
    };
  }
  const b = (x: number, tick: number) => 0.2 + 0.4 * x * x + 0.125 * tick;
  const g = (x: number, tick: number) => 0.4 - 0.08 * x + 0.05 * tick;
  const flux = result(
    world.install(
      { id: Symbol("Flux"), initial: field("T", b) },
      (value) => value,
    ),
  );
  const gradient = result(
    world.install(
      { id: Symbol("Gradient"), initial: field("T/m", g) },
      (value) => value,
    ),
  );
  result(
    world.edit((draft) => {
      contributeInduced(
        draft,
        port,
        id,
        "Independent fields",
        {
          position: accepted(
            state,
            (frame) => {
              const pose = frame.get(id);
              return pose && probePoint(pose.x, pose.y);
            },
            (a, b) => a?.x === b?.x && a?.y === b?.y,
          ),
          flux: accepted(flux, (value) => value, Object.is),
          gradient: accepted(gradient, (value) => value, Object.is),
        },
        {
          flux: sampleField,
          gradient: sampleField,
          law: inducedMoment({ unit: "A·m²/T", value: 12.5 }),
        },
      );
    }),
  );
  for (const tick of [0, 1]) {
    const { x, y, vx } = start();
    const before = visits.length;
    const advanced = world.time.advance(1);
    result(advanced);
    same(
      visits.slice(before),
      [
        ["T", x, y, tick],
        ["T/m", x, y, tick],
      ],
      "providers did not sample the same start",
    );
    const receipt = advanced.transfers[0];
    check(
      advanced.transfers.length === 1 &&
        receipt?.kind === "contribution" &&
        receipt.to === port,
      "missing independently authored force receipt",
    );
    const delivered = receipt.amount as {
      target: { id: typeof id; accepts: "N" };
      x: Quantity<"N">;
    };
    check(
      delivered.target.id === id && delivered.x.unit === "N",
      "incorrect independent endpoint",
    );
    const force = 12.5 * b(x, tick) * g(x, tick);
    near(
      delivered.x.value,
      force,
      "borrowed sample changed after the second provider",
    );
    near(
      start().vx,
      vx + force / 20,
      "independently selected force did not reach the body",
    );
  }
  result(world.dispose());
}
