import {
  accepted,
  current,
  createWorld,
  tick,
  type Clock,
  type Operation,
  type Outcome,
} from "@promptctl/candymotion";

const ms = 1_000_000n;
const half = { numerator: 1n, denominator: 2n };
function value<T>(outcome: Outcome<T>) {
  if (!outcome.accepted) throw Error(outcome.cause);
  return outcome.result;
}
function check(clock: Clock, n: number, pending = 0n, denominator = 1n) {
  if (
    clock.tick.value !== n ||
    clock.pendingNs.numerator !== pending ||
    clock.pendingNs.denominator !== denominator
  )
    throw Error("unexpected tick or pending duration at " + n);
}

function experiment() {
  const world = createWorld(Symbol(), { stepNs: 10n * ms });
  const add: Operation<{ position: number; drive: number }, number> = ({
    position,
    drive,
  }) => position + drive;
  const double: Operation<{ position: number }, number> = ({ position }) =>
    position * 2;
  const { position, drive, result } = value(
    world.edit((d) => {
      const position = d.install({ id: Symbol(), initial: 0 });
      const drive = d.install({ id: Symbol(), initial: 2 });
      const result = d.install({ id: Symbol(), initial: 0 });
      d.derive(Symbol(), result, double, { position: current(position) });
      d.derive(Symbol(), position, add, {
        position: accepted(position),
        drive: accepted(drive),
      });
      return { position, drive, result };
    }),
  );
  function expect(n: number, x: number, pending = 0n) {
    check(world.clock, n, pending);
    if (
      value(world.read(position)) !== x ||
      value(world.read(result)) !== x * 2
    )
      throw Error("incorrect position at tick " + n);
  }
  return { world, expect, position, drive };
}

for (const mode of ["direct", "uniform", "slow", "irregular"]) {
  for (const changed of [false, true]) {
    const { world, drive, expect } = experiment();
    function frames(count: number, duration: bigint) {
      for (let i = 0; i < count; i++) value(world.elapse(duration));
    }
    if (mode === "direct") value(world.compute(4));
    if (mode === "uniform") frames(4, 10n * ms);
    if (mode === "slow") {
      value(world.elapse(0n, { rate: half }));
      frames(4, 20n * ms);
    }
    if (mode === "irregular") {
      value(world.elapse(15n * ms, { paused: true }));
      const saved = world.clock;
      value(world.elapse(1000n * ms));
      expect(1, 2, 5n * ms);
      if (world.delayNs(tick(4)) !== undefined || world.compute().accepted)
        throw Error("advanced during pause");
      value(world.set(drive, 2));
      value(world.elapse(0n, { rate: half, paused: false }));
      if (world.delayNs(tick(4)) !== 50n * ms) throw Error("delay on resume");
      value(world.elapse(30n * ms));
      expect(3, 6);
      if (world.delayNs(tick(4)) !== 20n * ms) throw Error("premature wake");
      value(world.elapse(20n * ms));
      check(saved, 1, 5n * ms);
    }
    expect(4, 8);
    value(world.set(drive, changed ? 4 : 3));
    if (mode === "direct") value(world.compute(16));
    if (mode === "uniform") frames(16, 10n * ms);
    if (mode === "slow") frames(16, 20n * ms);
    if (mode === "irregular") {
      value(
        world.elapse(10n * ms, { rate: { numerator: 1n, denominator: 1n } }),
      );
      expect(4, 8, 5n * ms);
      for (const duration of [12n, 107n, 36n])
        value(world.elapse(duration * ms));
    }
    expect(20, changed ? 72 : 56);
  }
}

const { world, expect, drive, position } = experiment();
const limit = value(
  world.edit((d) => ({
    link: d.connect({
      id: Symbol(),
      endpoints: { position },
      requirements: { position: { accepts: (x) => x < 4 } },
    }),
  })),
).link;
const refused = world.elapse(35n * ms);
if (refused.accepted || refused.connection !== limit)
  throw Error("accepted invalid step");
expect(1, 2, 25n * ms);
value(world.withdraw(limit));
value(world.elapse(0n));
expect(3, 6, 5n * ms);
value(world.elapse(40n * ms, { maxSteps: 2 }));
expect(5, 10, 25n * ms);
if (world.delayNs(tick(6)) !== 0n) throw Error("lost overdue step");
value(world.elapse(0n));
expect(7, 14, 5n * ms);

value(
  world.edit((d) => {
    if (world.elapse(ms).accepted || world.compute().accepted)
      throw Error("nested time");
    d.set(drive, 4);
    return {};
  }),
);
expect(7, 14, 5n * ms);
if (
  world.elapse(-1n).accepted ||
  world.elapse(ms, { rate: { numerator: 0n, denominator: 1n } }).accepted ||
  world.elapse(ms, { rate: { numerator: 1n, denominator: 0n } }).accepted ||
  world.compute(0.5).accepted ||
  world.elapse(ms, { maxSteps: -1 }).accepted
)
  throw Error("invalid time accepted");
expect(7, 14, 5n * ms);
value(world.elapse(5n * ms));
expect(8, 18);
value(world.dispose());
if (world.elapse(ms).accepted || world.compute().accepted)
  throw Error("disposed clock");

const tiny = createWorld(Symbol(), { stepNs: 1n });
value(tiny.elapse(0n, { rate: { numerator: 1n, denominator: 3n } }));
check(value(tiny.elapse(1n)), 0, 1n, 3n);
check(value(tiny.elapse(1n)), 0, 2n, 3n);
check(value(tiny.elapse(1n)), 1);
check(value(tiny.elapse(1n, { rate: half })), 1, 1n, 3n);
if (tiny.delayNs(tick(2)) !== 2n) throw Error("rounded timer down");
check(value(tiny.elapse(2n)), 2, 1n, 3n);
function invalid(action: () => unknown) {
  try {
    action();
  } catch (e) {
    if (e instanceof RangeError) return;
    throw e;
  }
  throw Error("invalid step or instant");
}
invalid(() => createWorld(Symbol(), { stepNs: 0n }));
invalid(() => tiny.delayNs(tick(1.25)));
function types() {
  // @ts-expect-error Replacing a checked instant with a fraction loses its guarantee.
  world.delayNs({ ...tick(1), value: 1.5 });
  // @ts-expect-error Presentation time cannot name a simulation deadline.
  world.delayNs({ unit: "presentation ms", value: 4 });
}

// A direct request cannot leave already accrued work outside the tick grid.
const boundary = createWorld(Symbol(), { stepNs: 1n });
check(value(boundary.elapse(1n, { maxSteps: 0 })), 0, 1n);
if (boundary.compute(Number.MAX_SAFE_INTEGER).accepted)
  throw Error("stranded an elapsed step");
check(
  value(boundary.compute(Number.MAX_SAFE_INTEGER - 1)),
  Number.MAX_SAFE_INTEGER - 1,
  1n,
);
check(value(boundary.elapse(0n)), Number.MAX_SAFE_INTEGER);
if (boundary.elapse(1n).accepted) throw Error("overflowed tick grid");

// The same accepted data can remain live across a whole quiet span.
const quiet = createWorld(Symbol());
const stored = value(quiet.install({ id: Symbol(), initial: 3 }));
const first = quiet.read(stored);
value(quiet.compute(360000));
const later = quiet.read(stored);
const changed = quiet.set(stored, 5);
if (
  !first.accepted ||
  !later.accepted ||
  !changed.accepted ||
  first.tick.value !== 0 ||
  later.tick.value !== 360000 ||
  first.revision !== later.revision ||
  later.tick !== changed.tick ||
  later.revision === changed.revision ||
  later.result !== 3 ||
  value(quiet.read(stored)) !== 5
)
  throw Error("a revision does not identify a simulation instant");

const last = createWorld(Symbol(), { stepNs: 1n });
const end = tick(Number.MAX_SAFE_INTEGER);
value(last.compute(end.value - 1));
value(last.elapse(0n, { rate: { numerator: 2n, denominator: 1n } }));
invalid(() => last.delayNs(end));
value(last.elapse(0n, { rate: half }));
const remaining = last.delayNs(end);
if (remaining !== 2n) throw Error("expected a reachable final tick");
check(value(last.elapse(remaining)), end.value);
