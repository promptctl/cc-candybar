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
  type InputAt,
  type Launch,
  type Point,
  type Receiving,
  type Superposed,
  type TimedEdit,
  type WorldVector,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import { ms } from "./drive.js";
import { launch } from "./grain-seeds.js";
import { addressed } from "./grain-rows.js";
import { point, tick } from "./source-field.js";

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
    byId.size === b.length &&
    a.every(({ id, field }) => byId.get(id) === field && byId.delete(id))
  );
}

interface Selection {
  readonly sources: Sources;
  readonly firing: number;
}
const copySelection = ({ sources, firing }: Selection): Selection =>
  Object.freeze({ sources: Object.freeze(sources.slice()), firing });
const sameSelection = (a: Selection, b: Selection) =>
  a.firing === b.firing && sameSources(a.sources, b.sources);

function probe<W extends symbol>(
  d: TimedEdit<W>,
  selection: InputAt<W, Selection>,
  position: InputAt<W, Point<"world"> | undefined>,
  read: () => void,
) {
  const sample = d.install<Superposed<typeof unit> | undefined>(
    { id: Symbol("field reading"), initial: undefined },
    (value) => value,
  );
  d.evolve(
    [whole(sample, Object.is)],
    {
      initial: 0,
      evolve(
        prior,
        [choice, at]: readonly [Selection, Point<"world"> | undefined],
        interval,
      ) {
        read();
        const value =
          at &&
          sampleField(additiveField(unit, choice.sources), at, interval.start);
        return { next: prior, output: [value], needs: [] };
      },
    },
    ["selection", "position"],
    { selection, position },
    (choice, at) => [choice, at] as const,
  );
  return sample;
}

function driveFrom<W extends symbol, P extends symbol>(
  d: TimedEdit<W>,
  drive: Receiving<W, GrainAcceleration<P>>,
  id: GrainAcceleration<P>["id"],
  sample: ReturnType<typeof probe<W>>,
) {
  d.contribute(
    drive,
    { source: "acceleration", decide: () => "once" },
    (value: WorldVector<typeof unit>): GrainAcceleration<P> => ({ id, value }),
    ["field"],
    { field: current(sample, (v) => v, Object.is) },
    (v) =>
      v && (v.value.x.value || v.value.y.value) ? v.value : skipContribution,
    captureGrainAcceleration,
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
  let samples = 0;
  const [sample] = result(
    w.edit((d) => {
      const sample = probe(
        d,
        accepted(
          sources,
          (sources): Selection => ({ sources, firing: 0 }),
          sameSelection,
        ),
        accepted(
          fliers,
          (f) => f.get(id),
          (a, b) => a?.x === b?.x && a?.y === b?.y,
        ),
        () => {
          samples++;
        },
      );
      driveFrom(d, drive, id, sample);
      return [sample] as const;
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

function scheduledFields() {
  const w = createTimedWorld(Symbol(), step);
  const [fliers, , drive] = result(
    w.edit((d) => acceleratedFlight(d, Symbol(), empty)),
  );
  result(w.set(fliers, { kind: "emit", grains: [launch(1, 0)] }));
  const reading = () => result(w.read(fliers));
  const id = reading().member(1)!;
  function fieldSelection(sources: Sources) {
    return result(
      w.install(
        { id: Symbol(), initial: { sources, firing: 0 } },
        copySelection,
      ),
    );
  }
  const arm = fieldSelection([east, west]);
  const quiet = fieldSelection([]);
  const sites = result(
    w.install(
      {
        id: Symbol(),
        initial: Object.freeze([
          point(0, 0),
          point(2, 0),
          point(-5, 0),
        ] as const),
      },
      (value) => value,
    ),
  );
  const choice = accepted(arm, (value) => value, sameSelection);
  const work = [0, 0, 0];
  const counted = (index: 0 | 1 | 2) => () => {
    work[index] = work[index]! + 1;
  };
  function checkCounts(expected: readonly number[]) {
    if (work.some((n, i) => n !== expected[i]))
      throw Error(`expected field evaluations ${expected}, got ${work}`);
  }
  const samePoint = (a: Point<"world">, b: Point<"world">) =>
    a.x === b.x && a.y === b.y;
  const [first, idle] = result(
    w.edit((d) => {
      const sample = probe(
        d,
        choice,
        accepted(sites, (p) => p[0], samePoint),
        counted(0),
      );
      const idle = probe(
        d,
        accepted(quiet, (v) => v, sameSelection),
        accepted(sites, (p) => p[2], samePoint),
        counted(2),
      );
      driveFrom(d, drive, id, sample);
      return [sample, idle] as const;
    }),
  );
  const initial = w.time.advance(1);
  result(initial);
  if (initial.transfers.length || w.time.wake)
    throw Error("cancelling field kept time active");
  checkCounts([1, 0, 1]);
  result(w.set(arm, { sources: [west, east], firing: 0 }));
  if (w.time.wake) throw Error("reordered cancellation woke a probe");
  const secondEast = {
    id: Symbol("east"),
    field: { sample: () => acceleration(2) },
  };
  result(
    w.edit((d) => {
      d.at(tick(4), "surviving field", arm, ({ firing }) => ({
        sources: [east],
        firing,
      }));
      d.at(tick(7), "repeat field", arm, ({ firing, sources }) => ({
        sources,
        firing: firing + 1,
      }));
      d.at(tick(10), "add equal source", arm, ({ firing }) => ({
        sources: [east, secondEast],
        firing,
      }));
    }),
  );
  function advance(count: number, impulses: number) {
    const interval = w.time.advance(count);
    result(interval);
    if (interval.transfers.length !== impulses)
      throw Error("wrong scheduled field delivery count");
  }
  advance(3, 0);
  checkCounts([1, 0, 1]);
  advance(1, 1);
  checkCounts([2, 0, 1]);
  close(reading().get(id)?.x, 0.01);
  close(reading().velocity(id)?.xPerSecond, 0.2);
  const [second] = result(
    w.edit(
      (d) =>
        [
          probe(
            d,
            choice,
            accepted(sites, (p) => p[1], samePoint),
            counted(1),
          ),
        ] as const,
    ),
  );
  advance(2, 0);
  checkCounts([2, 1, 1]);
  advance(1, 1);
  checkCounts([3, 2, 1]);
  close(result(w.read(first))?.when.value, 7);
  close(reading().get(id)?.x, 0.08);
  close(reading().velocity(id)?.xPerSecond, 0.4);
  advance(2, 0);
  advance(1, 1);
  checkCounts([4, 3, 1]);
  for (const [probe, x] of [
    [first, 0],
    [second, 2],
  ] as const) {
    const value = result(w.read(probe));
    close(value?.when.value, 10);
    close(value?.at.x, x);
    close(value?.value.x.value, 4);
    if (value?.sources[0] !== east.id || value.sources[1] !== secondEast.id)
      throw Error("equal sources lost their independent identities");
  }
  close(reading().get(id)?.x, 0.22);
  close(reading().velocity(id)?.xPerSecond, 0.8);
  if (result(w.read(idle)) !== undefined)
    throw Error("unrelated probe changed");
  result(w.dispose());
}
scheduledFields();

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
const work = result(w.inspect()).work;
function flightOwner(state: typeof a | typeof b) {
  const owner = work.find(
    ({ kind, outputs }) =>
      kind === "receiver" && outputs.some(({ target }) => target === state),
  )?.owner;
  if (!owner) throw Error("missing flight owner");
  return owner;
}
const owner = flightOwner(a);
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
const combined = {
  ...launch(2, 3),
  at: point(7, 0),
  kind: "accelerate",
  ...applied,
};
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
  pair?.kind !== "contribution" ||
  pair?.from !== from ||
  pair?.to !== to ||
  pair.receivers?.from !== flightOwner(b) ||
  interval.transfers.some(
    (receipt) =>
      receipt.kind !== "contribution" || receipt.receivers?.to !== owner,
  ) ||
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
if (scaled.vx !== 3.5953862697246315e307 || scaled.x !== 1.797693134862316e306)
  throw Error("finite flight overflowed while combining accelerations");
const big = 2 ** 54;
const residualSpeed = ballistic(acceleration(big)).acceleratedSample(
  1,
  0,
  0,
  -big,
  0,
  1,
  0,
);
const residualPosition = empty.acceleratedSample(1, -big, 0, big, 0, 2, 0);
if (residualSpeed.vx !== 1 || residualPosition.x !== 1)
  throw Error("flight lost a finite residual during integration");
const smallest = Number.MIN_VALUE;
const tiny = empty.acceleratedSample(
  0.5,
  smallest,
  0,
  smallest,
  0,
  smallest,
  0,
);
if (tiny.x !== 2 * smallest || tiny.vx !== 2 * smallest)
  throw Error("flight rounded the subnormal change before using it");
const substitute = { id: Symbol("replacement"), initial: 123 };
if (w.replace(to, substitute).accepted)
  throw Error("replacement let a paired sender outlive its target");
result(w.withdraw(pulse));
const replacement = result(w.replace(to, substitute));
close(result(w.read(replacement)), 123);
const expired = w.edit((d) =>
  d.submit(birth, "retired", launch(3, 0), captureLaunch),
);
if (expired.accepted || w.withdraw(accelerate).accepted)
  throw Error("a flight input outlived its owner");
result(w.dispose());

const extreme = createTimedWorld(Symbol(), {
  unit: "simulation ms",
  value: 2000,
});
const [extremeState, , extremeInput] = result(
  extreme.edit((d) => acceleratedFlight(d, Symbol(), empty)),
);
result(
  extreme.set(extremeState, {
    kind: "emit",
    grains: [launch(1, -larger), launch(2, 0)],
  }),
);
const restingExtreme = result(extreme.read(extremeState));
const fast = restingExtreme.member(1)!;
const still = restingExtreme.member(2)!;
const strong = { id: fast, value: acceleration(larger) };
result(
  extreme.edit((d) => {
    d.submit(extremeInput, "strong field", strong, captureGrainAcceleration);
    d.submit(
      extremeInput,
      "zero field",
      { id: still, value: acceleration(0) },
      captureGrainAcceleration,
    );
  }),
);
const beforeDuplicate = extreme.revision;
const duplicate = extreme.edit((d) =>
  d.submit(extremeInput, "duplicate field", strong, captureGrainAcceleration),
);
if (duplicate.accepted || extreme.revision !== beforeDuplicate)
  throw Error(
    "two acceleration results reached one lifetime in the same interval",
  );
const following = extreme.time.advance(1);
result(following);
const flown = result(extreme.read(extremeState));
if (
  following.transfers.length !== 2 ||
  extreme.time.backlog ||
  flown.get(fast)?.x !== 0 ||
  flown.velocity(fast)?.xPerSecond !== larger ||
  flown.get(still)?.x !== 0 ||
  flown.velocity(still)?.xPerSecond !== 0
)
  throw Error(
    "an accepted acceleration did not finish after duplicate refusal",
  );
result(extreme.dispose());

function typeControls() {
  w.edit((d) => {
    // @ts-expect-error A paired-only path cannot receive a one-ended load.
    d.submit(to, "bad", applied, captureGrainAcceleration);
    // @ts-expect-error The birth path has no field authority.
    d.submit(birth, "bad", applied, captureGrainAcceleration);
  });
}
void typeControls;
