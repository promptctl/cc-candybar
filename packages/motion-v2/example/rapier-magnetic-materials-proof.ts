import {
  accepted,
  createTimedWorld,
  fixedMoment,
  sampleField,
  type Field,
  type Point,
  type Quantity,
} from "@promptctl/candymotion";
import {
  assembly,
  loadRapier,
  type AssemblyInput,
  type Body,
} from "@promptctl/candymotion/rapier";
import {
  contributeFixed,
  fixedMaterialStudy,
  fixedSource,
  impulseSource,
} from "./rapier-magnetic-materials.js";
import { result } from "./result.js";

const fork = await loadRapier();
function check(pass: unknown, explanation: string): asserts pass {
  if (!pass) throw Error(explanation);
}
function near(actual: number, expected: number) {
  check(
    Math.abs(actual - expected) < 1e-6,
    `expected ${expected}, got ${actual}`,
  );
}

for (const sign of [1, -1]) {
  const trial = fixedMaterialStudy(fork);
  result(trial.setGradient(sign * 0.4));
  const start = trial.read();
  check(
    start.x === 0.5 &&
      start.vx === 0 &&
      start.force === sign * 2 &&
      start.steps === 0,
    "editing the derivative moved the body",
  );
  const pushed = trial.advance();
  result(pushed);
  const after = trial.read();
  const receipt = pushed.transfers[0];
  check(
    pushed.transfers.length === 1 && receipt?.source === fixedSource,
    "missing fixed force",
  );
  const applied = receipt.amount as AssemblyInput;
  check(
    "target" in applied &&
      applied.target.accepts === "N" &&
      applied.target.id === trial.body &&
      applied.at.frame !== "world" &&
      applied.at.frame.local === trial.body &&
      applied.at.x === 0 &&
      applied.at.y === 0 &&
      applied.x.value === sign * 2,
    "the fixed input missed the live centre",
  );
  near(after.vx, sign * 0.1);
  near(after.x, 0.5 + sign * 0.00625);
  near(after.spin, 0);
  check(
    after.steps === 1 && after.receipts[0]?.value === sign * 2,
    "invalid force accounting",
  );

  const other = fixedMaterialStudy(fork);
  result(other.setGradient(sign * 0.4));
  result(other.impulseOnce());
  const kicked = other.read();
  near(kicked.vx, after.vx);
  near(kicked.x, 0.5 + sign * 0.01);
  check(
    kicked.receipts.length === 1 &&
      kicked.receipts[0]?.unit === "N s" &&
      kicked.receipts[0].source === impulseSource &&
      kicked.force === sign * 2,
    "the impulse comparison retained an actual force",
  );
  result(other.advance());
  check(
    other.read().receipts.length === 0,
    "the withdrawn impulse control still drives",
  );

  result(trial.setGradient(0));
  result(trial.advance());
  const coast = trial.read();
  near(coast.vx, after.vx);
  near(coast.x - after.x, sign * 0.01);
  check(
    coast.force === 0 && coast.receipts.length === 0,
    "zero derivative still delivered",
  );
  result(trial.dispose());
  result(other.dispose());
}

{
  const waiting = fixedMaterialStudy(fork);
  result(waiting.setGradient(0));
  result(waiting.advance(100));
  const settled = waiting.read();
  check(!waiting.wake, "fixed trial did not settle");
  result(waiting.setBias(0.2));
  const afterBias = waiting.read();
  check(
    !waiting.wake &&
      afterBias.selections === settled.selections &&
      afterBias.evaluations === settled.evaluations &&
      afterBias.steps === settled.steps &&
      afterBias.receipts.length === 0 &&
      afterBias.force === 0,
    "bias affected the unrelated fixed contribution",
  );
  for (const zero of [0, -0]) {
    result(waiting.setGradient(zero));
    check(!waiting.wake, "an equal zero derivative requested work");
    const idle = waiting.advance();
    result(idle);
    check(
      waiting.read().evaluations === settled.evaluations &&
        waiting.read().steps === settled.steps &&
        idle.transfers.length === 0,
      "an equal zero derivative did physical work",
    );
  }
  const validRevision = waiting.read().revision;
  for (const unavailable of [Infinity, Number.MAX_VALUE])
    check(
      !waiting.setGradient(unavailable).accepted &&
        waiting.read().revision === validRevision,
      "derivative with an unrepresentable force published",
    );
  result(waiting.setGradient(0.4));
  check(!!waiting.wake, "nonzero derivative did not request work");
  const repeated = waiting.advance(2);
  result(repeated);
  check(
    repeated.transfers.length === 2 &&
      repeated.transfers.every(({ source }) => source === fixedSource),
    "a sustained derivative lost a needed force",
  );
  const latest = waiting.read();
  check(
    latest.receipts.length === 1 &&
      latest.receipts[0]?.tick === latest.tick &&
      latest.receipts[0].target === waiting.body,
    "the fixed meter mixed loads from two intervals",
  );
  near(latest.vx, 0.2);
  result(waiting.dispose());
}

// Another author supplies a derivative that follows the actual accepted
// point and time. It owns neither the fixed study nor a flux provider.
{
  const actor: Body = {
    id: Symbol("Independently mounted moment"),
    x: 0.5,
    y: 2,
    shape: { kind: "box", halfWidth: 1, halfHeight: 0.5 },
    motion: { kind: "dynamic", density: 1 },
  };
  const world = createTimedWorld(Symbol("Sampled derivative"), {
    unit: "simulation ms",
    value: 100,
  });
  const [state, port] = result(
    world.edit((draft) =>
      assembly(draft, fork, { gravity: { x: 0, y: 0 }, bodies: [actor] }),
    ),
  );
  const id = result(world.read(state)).member(actor.id)!;
  const samples: Array<{ at: Point<"world">; tick: number }> = [];
  const field = {
    sample(at, when) {
      samples.push({ at, tick: when.value });
      return { unit: "T/m", value: when.value === 0 ? 0.4 : at.x - 0.7 };
    },
    get flux(): never {
      throw Error("the load asked the derivative author for a flux");
    },
  } satisfies Field<Quantity<"T/m">> & { readonly flux: never };

  result(
    world.edit(
      (draft) =>
        [
          contributeFixed(
            draft,
            port,
            id,
            "Sampled derivative",
            accepted(
              state,
              (frame) => {
                const pose = frame.get(id)!;
                return { frame: "world", x: pose.x, y: pose.y } as const;
              },
              (before, after) => before.x === after.x && before.y === after.y,
            ),
            (at, when) => sampleField(field, at, when),
            fixedMoment({ unit: "A·m²", value: 5 }),
          ),
        ] as const,
    ),
  );

  const first = world.time.advance(1);
  result(first);
  const acceptedX = result(world.read(state)).get(id)!.x;
  near(acceptedX, 0.50625);
  const next = world.time.advance(1);
  result(next);
  check(
    samples.length === 2 && samples[0]?.tick === 0 && samples[1]?.tick === 1,
    "the independent derivative did not sample both physical starts",
  );
  near(samples[0].at.x, 0.5);
  near(samples[1].at.x, acceptedX);
  const receipt = next.transfers[0];
  check(
    next.transfers.length === 1 && receipt?.source === "Sampled derivative",
    "the installed derivative lost its receipt",
  );
  const applied = receipt.amount as AssemblyInput;
  check(
    "target" in applied && applied.target.id === id,
    "the derivative changed bodies",
  );
  near(applied.x.value, 5 * (acceptedX - 0.7));
  result(world.dispose());
}
