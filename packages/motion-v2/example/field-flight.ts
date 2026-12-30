import {
  accepted,
  acceleratedFlight,
  additiveField,
  ballistic,
  captureGrainAcceleration,
  captureGrainImpulse,
  captureLaunch,
  createTimedWorld,
  current,
  flight,
  sampleField,
  skipContribution,
  whole,
  type AdditiveSource,
  type GrainAcceleration,
  type GrainImpulse,
  type Launch,
  type Superposed,
  type WorldVector,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import { ms } from "./drive.js";
import { launch } from "./grain-seeds.js";
import { addressed } from "./grain-rows.js";
import { point } from "./source-field.js";

const unit = "m/s²";
const step = { unit: "simulation ms", value: 100 } as const;
const kg = (value: number) => ({ unit: "kg", value }) as const;
const acceleration = (x: number, y = 0): WorldVector<typeof unit> => ({
  frame: "world",
  x: { unit, value: x },
  y: { unit, value: y },
});
const empty = ballistic(acceleration(0));
const east: AdditiveSource<typeof unit> = {
  id: Symbol("east"),
  field: { sample: () => acceleration(2) },
};
const west: AdditiveSource<typeof unit> = {
  id: Symbol("west"),
  field: { sample: () => acceleration(-2) },
};

function close(actual: number | undefined, expected: number) {
  if (actual === undefined || !(Math.abs(actual - expected) < 1e-13))
    throw Error(`expected ${expected}, got ${actual}`);
}

type Sources = ReadonlyArray<AdditiveSource<typeof unit>>;
function sameSources(a: Sources, b: Sources) {
  if (a.length !== b.length) return false;
  const byId = new Map(b.map(({ id, field }) => [id, field]));
  return (
    byId.size === b.length && a.every(({ id, field }) => byId.get(id) === field)
  );
}

function releaseCancellation(reject: boolean, packed: boolean) {
  const w = createTimedWorld(Symbol(), step);
  const wake = () => w.time.wake?.tick.value;
  const scope = Symbol("grain");
  const [fliers, , drive] = result(
    w.edit((d) =>
      acceleratedFlight(d, scope, empty, packed ? undefined : addressed()),
    ),
  );
  const peerScope = Symbol("idle");
  const [unrelated] = result(
    w.edit((d) =>
      flight(d, peerScope, empty, packed ? addressed() : undefined),
    ),
  );
  result(w.set(fliers, { kind: "emit", grains: [launch(0, 0), launch(1, 0)] }));
  result(w.set(unrelated, { kind: "emit", grains: [launch(1, 0)] }));
  const read = () => result(w.read(fliers));
  const id = read().member(1)!;
  result(w.set(fliers, { kind: "retire", id: read().member(0)! }));
  result(
    w.set(fliers, {
      kind: "emit",
      grains: [{ ...launch(0, 0), at: point(20, 0) }],
    }),
  );
  const idle = result(w.read(unrelated));

  const sources = result(
    w.install<Sources>(
      { id: Symbol("sources"), initial: [east, west] },
      (values) => Object.freeze(values.slice()),
    ),
  );
  const sample = result(
    w.install<Superposed<typeof unit> | undefined>(
      { id: Symbol("active field"), initial: undefined },
      (value) => value,
    ),
  );
  let samples = 0;
  result(
    w.edit((d) => {
      d.evolve(
        [whole(sample, Object.is)],
        {
          initial: 0,
          evolve(
            prior,
            [members, at]: readonly [
              Sources,
              ReturnType<ReturnType<typeof read>["get"]>,
            ],
            interval,
          ) {
            samples++;
            const value =
              at &&
              sampleField(additiveField(unit, members), at, interval.start);
            return { next: prior, output: [value], needs: [] };
          },
        },
        ["sources", "position"],
        {
          sources: accepted(sources, (values) => values, sameSources),
          position: accepted(
            fliers,
            (f) => f.get(id),
            (a, b) => a?.x === b?.x && a?.y === b?.y,
          ),
        },
        (members, at) => [members, at] as const,
      );
      d.contribute(
        drive,
        { source: "acceleration", decide: () => "once" },
        (value: WorldVector<typeof unit>): GrainAcceleration<typeof scope> => ({
          kind: "accelerate",
          id,
          value,
        }),
        ["field"],
        { field: current(sample, (v) => v, Object.is) },
        (v) =>
          v && (v.value.x.value || v.value.y.value)
            ? v.value
            : skipContribution,
        captureGrainAcceleration,
      );
    }),
  );
  const first = w.time.advance(1);
  result(first);
  const zero = result(w.read(sample));
  const resting = read();
  if (
    first.transfers.length ||
    zero?.value.x.value !== 0 ||
    zero.sources.length !== 2 ||
    w.time.wake ||
    samples !== 1
  )
    throw Error("present cancellation moved a grain or kept it awake");
  result(w.set(sources, [west, east]));
  if (result(w.read(sample)) !== zero || w.time.wake)
    throw Error("equal source copy requested work");

  if (reject) {
    const pin = result(
      w.connect(
        [
          { role: "sources", accepts: (value: Sources) => value.length === 2 },
        ] as const,
        { sources },
      ),
    );
    const revision = w.revision;
    const removal = w.set(sources, [east]);
    if (
      removal.accepted ||
      read() !== resting ||
      result(w.read(sample)) !== zero ||
      w.time.wake ||
      w.revision !== revision
    )
      throw Error("refused selection disturbed the cancelling field");
    result(w.withdraw(pin));
  }
  result(w.set(sources, [east]));
  if (wake() !== 2) throw Error("source removal missed its next window");
  if (reject) {
    let proposal: number | undefined;
    const veto = result(
      w.connect(
        [
          {
            role: "flight",
            accepts(f: ReturnType<typeof read>) {
              proposal = f.get(id)?.x;
              return proposal === 0;
            },
          },
        ] as const,
        { flight: fliers },
      ),
    );
    const failed = w.time.elapse(ms(115));
    if (
      failed.accepted ||
      failed.transfers.length ||
      read() !== resting ||
      result(w.read(sample)) !== zero ||
      result(w.read(sources)).length !== 1 ||
      w.time.backlog !== 1 ||
      w.time.remainder.decimal !== "15"
    )
      throw Error("late veto disturbed accepted field or flight");
    close(proposal, 0.01);
    result(w.withdraw(veto));
  }
  const moved = w.time.elapse(ms(reject ? 0 : 115));
  result(moved);
  const pressed = read();
  close(pressed.get(id)?.x, 0.01);
  close(pressed.velocity(id)?.xPerSecond, 0.2);
  if (
    moved.transfers.length !== 1 ||
    moved.transfers[0]?.source !== "acceleration" ||
    result(w.read(sample))?.sources[0] !== east.id ||
    result(w.read(unrelated)) !== idle
  )
    throw Error("the surviving field reached the wrong work");
  result(w.set(sources, []));
  const drift = w.time.elapse(ms(85));
  result(drift);
  const coasting = read();
  close(coasting.get(id)?.x, 0.03);
  close(coasting.velocity(id)?.xPerSecond, 0.2);
  if (
    drift.transfers.length ||
    result(w.read(sample)) ||
    zero.sources.length !== 2
  )
    throw Error("removed field still applies or the retained sample changed");
  result(w.dispose());
  return JSON.stringify([
    pressed.get(id),
    pressed.velocity(id),
    coasting.get(id),
    coasting.velocity(id),
  ]);
}

if (releaseCancellation(false, true) !== releaseCancellation(true, false))
  throw Error("compacted retry changed the accepted trajectory");

// Existing births and paired transfers share the owner with the new field input.
const w = createTimedWorld(Symbol(), step);
const scope = Symbol("combined");
const [a, birth, accelerate, to] = result(
  w.edit((d) => acceleratedFlight(d, scope, empty, undefined, kg(1))),
);
const [b, , from] = result(
  w.edit((d) => flight(d, Symbol(), empty, addressed(), kg(2))),
);
result(w.set(a, { kind: "emit", grains: [launch(1, 0)] }));
result(
  w.set(b, { kind: "emit", grains: [{ ...launch(1, 0), at: point(0.5, 0) }] }),
);
const aId = result(w.read(a)).member(1)!;
const bId = result(w.read(b)).member(1)!;
const applied: GrainAcceleration<typeof scope> = {
  kind: "accelerate",
  id: aId,
  value: acceleration(2),
};
const paired: GrainImpulse = {
  from: bId,
  to: aId,
  unit: "N s",
  frame: "world",
  x: 0.6,
  y: 0,
};
const armed = result(w.install({ id: Symbol("pulse"), initial: true }));
const revision = w.revision;
const owner = result(w.inspect()).work.find(
  ({ kind, outputs }) =>
    kind === "receiver" && outputs.some(({ target }) => target === a),
)?.owner;
if (!owner) throw Error("missing combined flight owner");
const invalid = w.edit((d) => {
  Reflect.apply(d.submit, d, [
    to,
    "one-ended field",
    applied,
    captureGrainAcceleration,
  ]);
});
if (invalid.accepted || w.revision !== revision)
  throw Error("paired view accepted a direct field");
const unaddressed = w.edit((d) => {
  Reflect.apply(d.submit, d, [
    owner,
    "owner as input",
    applied,
    captureGrainAcceleration,
  ]);
});
if (unaddressed.accepted || w.revision !== revision)
  throw Error("the inspection identity granted input authority");
const self = w.edit((d) => {
  d.transfer(
    { from: to, to },
    { source: "self", decide: () => "once" },
    () => paired,
    [0],
    [accepted(armed)],
    (value) => value,
    captureGrainImpulse,
  );
});
if (self.accepted || w.revision !== revision)
  throw Error("one owner accepted a self-transfer");
const combined = { ...launch(2, 3), at: point(7, 0), ...applied };
const newborn: Launch = combined;
const [pulse] = result(
  w.edit((d) => {
    d.submit(birth, "birth", newborn, (value) => Object.freeze({ ...value }));
    d.submit(accelerate, "field", applied, captureGrainAcceleration);
    return [
      d.transfer(
        { from, to },
        { source: "pair", decide: () => "once" },
        () => paired,
        [0],
        [accepted(armed)],
        (value) => value,
        captureGrainImpulse,
      ),
    ] as const;
  }),
);
const interval = w.time.advance(1);
result(interval);
const left = result(w.read(a)),
  right = result(w.read(b));
const child = left.member(2)!;
close(left.get(aId)?.x, 0.07);
close(left.velocity(aId)?.xPerSecond, 0.8);
close(right.get(bId)?.x, 0.47);
close(right.velocity(bId)?.xPerSecond, -0.3);
close(left.get(child)?.x, 7);
close(left.velocity(child)?.xPerSecond, 3);
const pair = interval.transfers.find((event) => event.source === "pair");
if (
  interval.transfers.length !== 3 ||
  pair?.from !== from ||
  pair?.to !== to ||
  (pair.amount as GrainImpulse).from !== bId ||
  (pair.amount as GrainImpulse).to !== aId
)
  throw Error("combining flight inputs rewrote the paired receipt");
const larger = Number.MAX_VALUE;
const scaled = ballistic(acceleration(larger)).acceleratedSample(
  0.1,
  0,
  0,
  0,
  0,
  larger,
  0,
);
if (scaled.vx !== 2 * (0.1 * larger) || scaled.x !== 0.1 * (0.1 * larger))
  throw Error("finite flight overflowed while combining accelerations");
result(w.withdraw(pulse));
result(w.withdraw(to));
const expired = w.edit((d) =>
  d.submit(birth, "retired", launch(3, 0), captureLaunch),
);
if (expired.accepted || w.withdraw(accelerate).accepted)
  throw Error("a flight input outlived its owner");
result(w.dispose());

function typeControls() {
  w.edit((d) => {
    // @ts-expect-error A paired-only path cannot receive a one-ended load.
    d.submit(to, "bad", applied, captureGrainAcceleration);
    // @ts-expect-error The birth path has no field authority.
    d.submit(birth, "bad", applied, captureGrainAcceleration);
  });
}
void typeControls;
