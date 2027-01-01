import {
  accepted,
  ballistic,
  createTimedWorld,
  emitter,
  flight,
  restore,
  captureLaunch,
  type Emitter,
  type Evolution,
  type Flight,
  type Point,
  type Quantity,
  type Tick,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import { addressed } from "./grain-rows.js";

function check(value: unknown, message: string): void {
  if (!value) throw Error(message);
}
const at = (x: number, y: number): Point<"world"> => ({ frame: "world", x, y });
const rate = (value: number): Quantity<"1/s"> => ({ unit: "1/s", value });
const tick = (value: number): Tick => ({ unit: "simulation tick", value });
const host = (value: number) => ({ unit: "host ms" as const, value });
const zero = { unit: "m/s²", value: 0 } as const;
const law = ballistic({ frame: "world", x: zero, y: zero });

// Existing burst callers can provide only the capabilities they used before.
{
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 });
  const facade = { edit: w.edit, read: w.read, inspect: w.inspect };
  const bursts: Emitter<symbol, symbol> = result(emitter(facade));
  result(bursts.emit(at(1, 2), 1));
  result(w.time.advance(1));
  check(result(w.read(bursts.grains.state)).member(0), "burst-only facade");
  result(w.dispose());
}

// A facade's unrelated clock getter must not be read to bind a burst or
// start a stream. The edit supplies the owning world's clock.
for (const hazard of ["throw", "dispose"] as const) {
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 });
  const facade = {
    edit: w.edit,
    read: w.read,
    inspect: w.inspect,
    get time() {
      if (hazard === "throw") throw Error("not the owning clock");
      result(w.dispose());
      return w.time;
    },
  };
  const sparks = result(emitter(facade));
  result(sparks.emit(at(1, 2), 1));
  result(sparks.stream(at(3, 4), rate(2)));
  result(w.time.advance(50));
  check(result(w.read(sparks.grains.state)).member(1), "use the owning clock");
  result(w.dispose());
}

// A detached control reports the revision that retired its anchor, even
// after unrelated publications or a rate change.
for (const changed of [false, true]) {
  const { w, sparks } = scene(100);
  const stream = result(sparks.stream(at(1, 2), rate(10)));
  if (changed) result(stream.setRate(rate(20)));
  result(w.time.advance(4));
  result(w.install({ id: Symbol(), initial: 1 }));
  const disposed = w.dispose();
  check(disposed.accepted, "dispose the world");
  for (const attempt of [stream.stop(), stream.setRate(rate(5))]) {
    check(
      !attempt.accepted && attempt.revision === disposed.revision,
      "report the world retirement revision",
    );
  }
}

// External storage owns the meaning of its optional retirement arguments.
// Withdrawal, failed admission and disposal must all call retire() with none.
{
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 });
  const rows = new Map([
    [81, 810],
    [2, 20],
    [77, 770],
  ]);
  const calls: number[] = [];
  function location(key: number) {
    const read = () => rows.get(key)!;
    return {
      read,
      prepare(next: number) {
        return {
          read: () => next,
          publish: () => {
            rows.set(key, next);
            return undefined;
          },
        };
      },
      retire(slot = key) {
        calls.push(arguments.length);
        rows.delete(slot);
        return undefined;
      },
    };
  }
  const [a, b] = result(
    w.edit(
      (d) => [d.admit(() => location(81)), d.admit(() => location(2))] as const,
    ),
  );
  result(w.withdraw(a));
  check(
    !rows.has(81) && result(w.read(b)) === 20,
    "withdraw only the selected row",
  );
  const refused = w.edit(
    (d) =>
      [
        d.admit(() => location(77)),
        d.admit(() => {
          throw Error("refuse");
        }),
      ] as const,
  );
  check(
    !refused.accepted && !rows.has(77) && rows.has(2),
    "rollback retires only the provisional row",
  );
  result(w.dispose());
  check(
    rows.size === 0 && calls.length === 3 && calls.every((n) => n === 0),
    "retire providers without arguments",
  );
}

function scene(ms: number) {
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: ms });
  const installed = result(
    w.edit((d) => flight(d, Symbol(), law, addressed())),
  );
  // These trials measure stream credit across long clock gaps.
  const sparks = result(emitter(w, installed, { lifetime: "manual" }));
  const count = () => {
    let n = 0;
    result(w.read(sparks.grains.state)).visit(() => n++);
    return n;
  };
  return { w, sparks, installed, count };
}

// Fractional credit belongs to each stream, including across equal pulses.
{
  const { w, sparks, count, installed } = scene(100);
  const stream = result(sparks.stream(at(1, 2), rate(25)));
  const other = result(sparks.stream(at(9, 2), rate(5)));
  // A numbered launch reserves its number before either stream allocates.
  result(
    w.edit((d) =>
      d.submit(
        installed[1],
        "numbered",
        {
          number: 2,
          at: at(-1, 0),
          velocity: { frame: "world", xPerSecond: 0, yPerSecond: 0 },
        },
        captureLaunch,
      ),
    ),
  );
  const counts: number[] = [];
  for (let i = 0; i < 4; i++) {
    result(w.time.advance(1));
    counts.push(count());
  }
  check(String(counts) === "3,7,9,13", `independent counts: ${counts}`);
  const frame = result(w.read(sparks.grains.state));
  check(
    frame.member(2) && frame.get(frame.member(2)!)?.x === -1,
    "numbered launch survives allocation",
  );
  result(stream.stop());
  result(other.stop());
  check(!stream.setRate(rate(10)).accepted, "a stopped stream cannot restart");
  check(!stream.stop().accepted, "a stopped stream cannot withdraw twice");
  check(count() === 13, "stopping leaves existing lives alone");
  result(w.dispose());
}

// Equal consecutive counts still represent distinct births.
for (const [speed, expected] of [
  [25, "2,5,7,10"],
  [20, "2,4,6,8"],
] as const) {
  const { w, sparks, count } = scene(100);
  result(sparks.stream(at(0, 0), rate(speed)));
  const totals: number[] = [];
  for (let i = 0; i < 4; i++) {
    result(w.time.advance(1));
    totals.push(count());
  }
  check(
    String(totals) === expected,
    `separate pulses at ${speed}/s: ${totals}`,
  );
  result(w.dispose());
}

// Existing supplies may carry unrelated data, including a getter. Only
// contributeOnChange opts into waiting for the first change.
for (const initial of [8, "change", "throw"] as const) {
  const { w, installed, sparks } = scene(100);
  const input = result(w.install({ id: Symbol(), initial: 8 }));
  const supply = {
    source: "ordinary",
    decide: () => "once" as const,
    get initial() {
      if (initial === "throw") throw Error("unrelated getter");
      return initial;
    },
  };
  result(
    w.edit((d) => {
      d.contribute(
        installed[1],
        supply,
        (n: number) => ({
          number: n,
          at: at(n, 0),
          velocity: { frame: "world" as const, xPerSecond: 0, yPerSecond: 0 },
        }),
        ["n"],
        { n: accepted(input) },
        (n) => n,
        captureLaunch,
      );
    }),
  );
  result(w.time.advance(1));
  check(
    result(w.read(sparks.grains.state)).member(8),
    "ordinary supply runs on installation",
  );
  result(w.set(input, 9));
  result(w.time.advance(1));
  check(
    result(w.read(sparks.grains.state)).member(9),
    "ordinary supply follows input",
  );
  result(w.dispose());
}

// Equal rates keep the existing senders and their order, even after a veto.
for (const veto of [false, true]) {
  const { w, sparks } = scene(100);
  const a = result(sparks.stream(at(1, 0), rate(10)));
  result(sparks.stream(at(2, 0), rate(10)));
  const guard = veto
    ? result(
        w.connect([{ role: "flight", accepts: (f: Flight) => !f.member(0) }], {
          flight: sparks.grains.state,
        }),
      )
    : undefined;
  if (guard)
    check(!w.time.elapse(host(100)).accepted, "veto the first interval");
  const revision = w.revision;
  result(a.setRate(rate(10)));
  check(w.revision === revision, "equal rate is a no-op");
  if (guard) {
    result(w.withdraw(guard));
    result(w.time.elapse(host(0)));
  } else result(w.time.advance(1));
  const frame = result(w.read(sparks.grains.state));
  check(
    frame.get(frame.member(0)!)?.x === 1 &&
      frame.get(frame.member(1)!)?.x === 2,
    "preserve stream order",
  );
  result(w.dispose());
}

// Reject a segment whose first count or deadline cannot be represented.
{
  const { w, sparks, count } = scene(10);
  const stream = result(sparks.stream(at(0, 0), rate(2)));
  result(w.time.elapse(host(377)));
  const revision = w.revision;
  for (const invalid of [Number.MAX_VALUE, 1e-24, -1]) {
    check(
      !stream.setRate(rate(invalid)).accepted,
      "refuse unrepresentable edit",
    );
    check(
      !sparks.stream(at(0, 0), rate(invalid)).accepted,
      "refuse unrepresentable start",
    );
  }
  check(
    w.revision === revision && w.time.wake?.tick.value === 50,
    "failed edits preserve the old segment",
  );
  result(w.time.elapse(host(123)));
  check(count() === 1, "the old segment still delivers");
  result(w.dispose());
}

// A rate edit settles the old rate at the accepted boundary.
{
  const { w, sparks, count } = scene(100);
  const point = { frame: "world" as const, x: 4, y: 3 };
  const stream = result(sparks.stream(point, rate(25)));
  point.x = 99;
  result(w.time.advance(1));
  check(count() === 2, "first whole births");
  result(stream.setRate(rate(15)));
  result(w.time.advance(1));
  check(count() === 4, "half plus one and a half");
  result(w.time.advance(2));
  check(count() === 7, "later births retain their fraction");
  const frame = result(w.read(sparks.grains.state));
  check(frame.get(frame.member(0)!)?.x !== 99, "the source owns its point");
  result(w.dispose());
}

// Equal simulation boundaries agree despite host slicing and playback.
function playback(mode: "long" | "sliced" | "slow" | "switch") {
  const { w, sparks } = scene(100);
  const stream = result(sparks.stream(at(0, 0), rate(25)));
  if (mode === "long") result(w.time.elapse(host(137)));
  if (mode === "sliced")
    for (const n of [7, 43, 50, 37]) result(w.time.elapse(host(n)));
  if (mode === "slow") {
    result(w.time.setRate(0.045));
    result(w.time.elapse(host(2000))); // 90 simulation ms
    result(w.time.setRate(1));
    result(w.time.elapse(host(47)));
  }
  if (mode === "switch") {
    result(w.time.elapse(host(37)));
    result(w.time.setRate(0.045));
    result(w.time.elapse(host(1000))); // 45 simulation ms
    result(w.time.setRate(1));
    result(w.time.elapse(host(55)));
  }
  check(w.time.tick.value === 1, "rate edit at tick one");
  result(stream.setRate(rate(15)));
  result(w.time.elapse(host(63)));
  result(w.time.elapse(host(100)));
  const rows: number[][] = [];
  result(w.read(sparks.grains.state)).visit((id, x, y) => {
    const v = result(w.read(sparks.grains.state)).velocity(id)!;
    rows.push([x, y, v.xPerSecond, v.yPerSecond]);
  });
  check(rows.length === 5, "2, 2, 1 births");
  result(w.dispose());
  return JSON.stringify(rows);
}
const reference = playback("long");
for (const mode of ["sliced", "slow", "switch"] as const)
  check(playback(mode) === reference, `playback differs: ${mode}`);

// Sleep to the interval end. A veto keeps the owed step and the birth.
{
  const { w, sparks, count } = scene(10);
  const stream = result(sparks.stream(at(2, 3), rate(2)));
  check(
    w.time.wake?.tick.value === 50 && w.time.wake.delay.value === 500,
    "initial end wake",
  );
  result(w.time.elapse(host(499)));
  check(
    w.time.tick.value === 49 && count() === 0 && w.time.wake?.delay.value === 1,
    "sleep before birth",
  );
  const guard = result(
    w.connect([{ role: "flight", accepts: (f: Flight) => !f.member(0) }], {
      flight: sparks.grains.state,
    }),
  );
  const flag = result(w.install({ id: Symbol(), initial: 0 }));
  result(
    w.edit((d) => {
      d.queue(tick(50), "after birth", flag, () => 1);
    }),
  );
  check(!w.time.elapse(host(1)).accepted, "late veto");
  check(
    w.time.tick.value === 49 &&
      w.time.backlog === 1 &&
      count() === 0 &&
      result(w.read(flag)) === 0,
    "veto retains time and edit",
  );
  result(w.withdraw(guard));
  result(w.time.elapse(host(0)));
  check(
    w.time.tick.value === 50 && count() === 1 && result(w.read(flag)) === 1,
    "retry accepts once before tick 50 edit",
  );
  result(stream.stop());
  result(w.dispose());
}

// Freeze at .74 credit, sleep, resume at 1/s, and replace with a fresh stream.
{
  const { w, sparks, count } = scene(10);
  const stream = result(sparks.stream(at(0, 0), rate(2)));
  result(w.time.advance(37));
  result(stream.setRate(rate(0)));
  check(!w.time.wake, "zero rate cancels its wake");
  result(w.time.advance(100));
  result(stream.setRate(rate(1)));
  check(w.time.wake?.tick.value === 163, "resume spends .74 after 26 ticks");
  result(stream.stop());
  check(!w.time.wake, "stop removes its wake");
  result(w.time.advance(360_000));
  const fresh = result(sparks.stream(at(0, 0), rate(1)));
  check(w.time.wake?.tick.value === 360237, "new stream starts empty");
  result(w.time.advance(99));
  check(count() === 0, "no stale wake");
  result(w.time.advance(1));
  check(count() === 1, "fresh stream births once");
  check(
    !w.checkpoint({ guarantee: "exact", version: "stream" }).accepted,
    "stream continuation requires a fresh definition",
  );
  result(fresh.stop());
  result(w.dispose());
}

// At D-1 an edit can cancel the impending birth. At D the birth has
// already committed, and the next segment starts from its remainder.
{
  const { w, sparks, count } = scene(10);
  const stream = result(sparks.stream(at(0, 0), rate(2)));
  result(w.time.advance(49));
  result(stream.setRate(rate(0)));
  result(w.time.advance(1));
  check(count() === 0, "an edit before the due interval cancels the wake");
  result(stream.setRate(rate(2)));
  check(
    w.time.wake?.tick.value === 51,
    "the resumed .98 credit takes one tick",
  );
  result(w.time.advance(1));
  check(count() === 1, "birth at the new boundary");
  result(stream.setRate(rate(0)));
  result(w.time.advance(100));
  check(count() === 1, "an edit at D leaves the accepted birth intact");
  result(w.dispose());
  check(
    !stream.setRate(rate(1)).accepted,
    "a disposed world cannot restart a stream",
  );
}

// A queued edit at D-1 precedes an end wake; an edit at D follows it.
// Existing start deadlines still run in the interval starting at D.
for (const kind of ["ending", "at"] as const) {
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 });
  const input = result(w.install({ id: Symbol(), initial: 0 }));
  const gate = result(w.install({ id: Symbol(), initial: 0 }));
  const output = result(w.install({ id: Symbol(), initial: -1 }));
  result(
    w.edit((d) => {
      d.evolve(
        [output],
        {
          initial: 0,
          initialNeeds: [
            { kind, tick: tick(50), cause: "boundary" },
            { kind: "change", input: "gate", cause: "gate" },
          ],
          evolve(_prior, value: number, interval) {
            return {
              next: value,
              output: [value * 100 + interval.end.value],
              needs: [],
            };
          },
        },
        ["input", "gate"],
        { input: accepted(input), gate: accepted(gate) },
        (v) => v,
      );
      d.queue(tick(49), "before boundary", input, () => 1);
      d.queue(tick(50), "after boundary", input, () => 2);
    }),
  );
  result(w.time.advance(49));
  check(
    result(w.read(input)) === 1 && result(w.read(output)) === -1,
    "no early evaluation",
  );
  result(w.time.advance(1));
  check(result(w.read(input)) === 2, "the boundary edit ran");
  check(
    result(w.read(output)) === (kind === "ending" ? 150 : -1),
    `${kind} deadline yielded ${result(w.read(output))}`,
  );
  if (kind === "at") {
    result(w.time.advance(1));
    check(
      result(w.read(output)) === 251,
      "start deadline runs in the next interval",
    );
  }
  result(w.dispose());
}

// Equivalent deadlines keep the first cause; a start wins an activation tie
// with an end without changing the interval in which either can run.
for (const [first, second, expected] of [
  ["at", "at", "first"],
  ["ending", "ending", "first"],
  ["at", "ending", "first"],
  ["ending", "at", "second"],
] as const) {
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 });
  const output = result(w.install({ id: Symbol(), initial: 0 }));
  result(
    w.edit((d) => {
      d.evolve(
        [output],
        {
          initial: 0,
          initialNeeds: [
            {
              kind: first,
              tick: tick(first === "at" ? 49 : 50),
              cause: "first",
            },
            {
              kind: second,
              tick: tick(second === "at" ? 49 : 50),
              cause: "second",
            },
          ],
          evolve() {
            return { next: 1, output: [1], needs: [] };
          },
        },
        [],
        [],
        () => undefined,
      );
    }),
  );
  check(
    result(w.inspect()).scheduled[0]?.cause === expected,
    "deadline tie cause",
  );
  result(w.time.advance(50));
  check(result(w.read(output)) === 1, "deadline runs once");
  result(w.dispose());
}

// An empty flight can sleep on installation, but a direct edit before its
// first interval must still wake motion.
{
  const { w, sparks } = scene(10);
  check(!w.time.wake, "empty flight sleeps");
  result(
    w.set(sparks.grains.state, {
      kind: "emit",
      grains: [
        {
          number: 0,
          at: at(0, 0),
          velocity: { frame: "world", xPerSecond: 2, yPerSecond: 0 },
        },
      ],
    }),
  );
  check(w.time.wake?.tick.value === 1, "direct edit wakes flight");
  result(w.time.advance(1));
  const frame = result(w.read(sparks.grains.state));
  check(frame.get(frame.member(0)!)?.x === 0.02, "the resident moves");
  result(w.dispose());
}

// An exact continuation preserves the kind and position of an end wake.
// A restored owner can also cancel its pending wake before the interval.
{
  const scope = Symbol(),
    version = "end wake";
  const exact = { guarantee: "exact", version } as const;
  const w = createTimedWorld(scope, { unit: "simulation ms", value: 10 });
  const output = result(w.install({ id: Symbol(), initial: 0 }));
  const rule: Evolution<number, undefined, readonly [number]> = {
    initial: 0,
    continuation: "exact",
    initialNeeds: [{ kind: "ending", tick: tick(50), cause: "end" }],
    evolve(_prior, _input, interval) {
      return { next: 1, output: [interval.end.value], needs: [] };
    },
  };
  const [owner] = result(
    w.edit((d) => [d.evolve([output], rule, [], [], () => undefined)] as const),
  );
  result(w.time.advance(20));
  const saved = result(w.checkpoint(exact));
  const restoredRule: typeof rule = {
    ...rule,
    get initial(): never {
      throw Error("replaying initial");
    },
    get initialNeeds(): never {
      throw Error("replaying initialNeeds");
    },
  };
  for (const cancel of [false, true]) {
    const fork = result(
      restore(saved, scope, version, (d, pair) => {
        const value = pair(output, d.install({ id: Symbol(), initial: 0 }));
        const work = pair(
          owner,
          d.evolve([value], restoredRule, [], [], () => undefined),
        );
        return [value, work] as const;
      }),
    );
    const [value, work] = fork.bindings;
    check(
      result(fork.world.inspect()).scheduled[0]?.kind === "end wake",
      "restore the end wake",
    );
    if (cancel) result(fork.world.withdraw(work));
    result(fork.world.time.advance(30));
    check(
      result(fork.world.read(value)) === (cancel ? 0 : 50),
      "restored wake or cancellation",
    );
    check(!fork.world.time.wake, "the restored wake is consumed once");
    result(fork.world.dispose());
  }
  result(w.dispose());
}

// A provider can advance the clock while its initial demand is captured.
// Publishing a deadline that has since passed would strand the scheduler.
for (const kind of ["ending", "at"] as const) {
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 });
  const output = result(w.install({ id: Symbol(), initial: 0 }));
  const edit = w.edit((d) => {
    d.evolve(
      [output],
      {
        initial: 0,
        initialNeeds: [
          {
            kind,
            cause: "stale boundary",
            get tick() {
              result(w.time.advance(5));
              return tick(3);
            },
          },
        ],
        evolve(n) {
          return { next: n + 1, output: [n + 1], needs: [] };
        },
      },
      [],
      [],
      () => undefined,
    );
  });
  check(
    !edit.accepted && edit.cause === "provider refused",
    "reject the stale initial deadline",
  );
  check(
    w.time.tick.value === 5 && !w.time.wake && result(w.read(output)) === 0,
    "no past wake was published",
  );
  result(w.dispose());
}

// Validate unit and range at the public boundary.
{
  const { w, sparks } = scene(10);
  for (const invalid of [-1, NaN, Infinity])
    check(!sparks.stream(at(0, 0), rate(invalid)).accepted, "invalid rate");
  check(!sparks.stream(at(Infinity, 0), rate(1)).accepted, "invalid point");
  // @ts-expect-error a rate is measured per second
  const wrong = sparks.stream(at(0, 0), { unit: "s", value: 1 });
  check(!wrong.accepted, "invalid unit at runtime");
  result(w.dispose());
}
