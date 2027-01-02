import {
  acceleratedFlight,
  accepted,
  ballistic,
  captureGrainAcceleration,
  captureLaunch,
  createTimedWorld,
  current,
  emitter,
  flight,
  whole,
  type Flight,
  type Evolution,
  type GrainId,
  type Point,
} from "@promptctl/candymotion";
import { addressed } from "./grain-rows.js";
import { result } from "./result.js";

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}

const at = (x: number): Point<"world"> => ({ frame: "world", x, y: 0 });
const still = { frame: "world", xPerSecond: 0, yPerSecond: 0 } as const;
const zero = { unit: "m/s²", value: 0 } as const;
const law = ballistic({ frame: "world", x: zero, y: zero });
const lifetime = (value: number) => ({ unit: "simulation ms" as const, value });
const rate = (value: number) => ({ unit: "1/s" as const, value });
const host = (value: number) => ({ unit: "host ms" as const, value });

// Current projections observe the solved flight, independent of the order in
// which the projections were declared. The unsolved launch has no heading.
for (const headingFirst of [false, true]) {
  const { w, pair, read } = scene(10);
  const [count, heading] = result(
    w.edit((d) => {
      const count = d.install({ id: Symbol(), initial: -1 });
      const heading = d.install({ id: Symbol(), initial: -1 });
      const addCount = () =>
        d.derive(
          whole(count, Object.is),
          Number,
          [0],
          [current(pair[0], (f) => +!!f.member(7))],
          (n) => n,
        );
      const addHeading = () =>
        d.derive(
          whole(heading, Object.is),
          Number,
          [0],
          [
            current(pair[0], (f) => {
              const point = f.get(f.member(7)!);
              if (!point) return -1;
              const length = Math.hypot(point.x, point.y);
              if (!length) throw Error("unsolved launch has no heading");
              return point.x / length;
            }),
          ],
          (n) => n,
        );
      if (headingFirst) {
        addHeading();
        addCount();
      } else {
        addCount();
        addHeading();
      }
      return [count, heading] as const;
    }),
  );
  result(w.time.advance(1));
  result(
    w.set(pair[0], {
      kind: "emit",
      grains: [{ number: 7, at: at(0), velocity: { ...still, xPerSecond: 2 } }],
    }),
  );
  result(w.time.advance(1));
  check(
    read().get(read().member(7)!)?.x === 0.02 &&
      result(w.read(count)) === 1 &&
      result(w.read(heading)) === 1,
    "current projections see the solved launch",
  );
  result(w.dispose());
}

// A public evolution may return a narrower output than its caller expects.
{
  const pulse: Evolution<number, undefined, readonly [0 | 1]> = {
    initial: 0,
    evolve(n) {
      return { next: n + 1, output: [n % 2 === 0 ? 0 : 1], needs: [] };
    },
  };
  const wide: Evolution<number, undefined, readonly [number]> = pulse;
  function rejectReverse(value: typeof wide) {
    // @ts-expect-error A general number is not necessarily 0 or 1.
    const narrow: typeof pulse = value;
    return narrow;
  }
  void rejectReverse;
  const w = createTimedWorld(Symbol(), lifetime(10));
  const target = result(w.install({ id: Symbol(), initial: 7 }));
  result(
    w.edit((d) => {
      d.evolve([target], pulse, [], [], () => undefined);
    }),
  );
  result(w.time.advance(1));
  check(result(w.read(target)) === 0, "narrow public evolution is accepted");
  result(w.dispose());
}

// A direct edit at the final tick may leave a resting grain, but it cannot
// require a successor interval. The same rule applies at the end of an advance.
for (const beforeEnd of [false, true]) {
  for (const moving of [false, true]) {
    const w = createTimedWorld(Symbol(), lifetime(10));
    const [state] = result(w.edit((d) => flight(d, Symbol(), law)));
    const end = Number.MAX_SAFE_INTEGER;
    result(w.time.advance(end - Number(beforeEnd)));
    const revision = w.revision;
    const launch = {
      kind: "emit" as const,
      grains: [
        {
          number: 0,
          at: at(0),
          velocity: { ...still, xPerSecond: Number(moving) },
        },
      ],
    };
    const issued = w.set(state, launch);
    if (moving && !beforeEnd) {
      check(
        !issued.accepted &&
          issued.cause === "unrepresentable interval" &&
          w.revision === revision &&
          !result(w.read(state)).member(0) &&
          !w.time.wake,
        "a moving launch at the last tick must leave no state or work",
      );
    } else {
      result(issued);
      const id = result(w.read(state)).member(0)!;
      check(id, "accepted launch");
      if (moving) {
        check(w.time.wake?.tick.value === end, "last reachable interval");
        const final = w.time.advance(1);
        check(
          !final.accepted &&
            final.cause === "unrepresentable interval" &&
            w.time.tick.value === end - 1 &&
            result(w.read(state)).get(id)?.x === 0,
          "a moving result cannot request a successor past the last tick",
        );
        result(w.set(state, { kind: "retire", id }));
        result(w.time.advance(1));
        check(
          w.time.tick.value === end && !w.time.wake,
          "retirement releases work",
        );
      } else {
        check(!w.time.wake, "resting launch needs no successor");
        if (beforeEnd) result(w.time.advance(1));
        check(result(w.read(state)).get(id)?.x === 0, "resting grain survives");
      }
    }
    result(w.dispose());
  }
}

function scene(step: number) {
  const w = createTimedWorld(Symbol(), lifetime(step));
  const pair = result(w.edit((d) => flight(d, Symbol(), law, addressed())));
  const trace = result(emitter(w, pair, { lifetime: lifetime(250) }));
  const read = () => result(w.read(pair[0]));
  return { w, pair, trace, read };
}

// Storage may have unrelated properties. Only the writer can opt into
// replacing its demand after an edit.
for (const extra of ["getter", "empty"] as const) {
  const w = createTimedWorld(Symbol(), lifetime(10));
  let value = 0;
  const ref = result(
    w.admit(() => ({
      read: () => value,
      prepare(next: number) {
        const base = {
          read: () => next,
          publish: () => {
            value = next;
            return undefined;
          },
        };
        return extra === "getter"
          ? Object.defineProperty(base, "needs", {
              get() {
                throw Error("unrelated property");
              },
            })
          : { ...base, needs: [] };
      },
      retire: () => undefined,
    })),
  );
  result(
    w.edit(
      (d) =>
        [
          d.evolve(
            [whole(ref, Object.is)],
            {
              initial: 0,
              initialNeeds: [
                {
                  kind: "ending",
                  tick: { unit: "simulation tick", value: 9 },
                  cause: "ordinary writer",
                },
              ],
              evolve: (prior) => ({
                next: prior + 1,
                output: [prior + 1] as const,
                needs: [],
              }),
            },
            [],
            [],
            () => undefined,
          ),
        ] as const,
    ),
  );
  result(w.set(ref, 2));
  check(w.time.wake?.tick.value === 1, "ordinary override remains scheduled");
  result(w.time.advance(1));
  check(result(w.read(ref)) === 1, "ordinary writer still runs");
  result(w.dispose());
}

// The stopped stream's first life and the later burst have different ages.
for (const veto of [false, true]) {
  const { w, trace, read } = scene(50);
  result(w.time.advance(3));
  const stream = result(trace.stream(at(14), rate(20)));
  result(w.time.advance(1));
  const first = read().member(0)!;
  check(first && read().get(first)?.x === 14, "birth at 4");
  result(stream.stop());
  result(trace.emit(at(15), 1, still));
  result(w.time.advance(1));
  const second = read().member(1)!;
  check(second && read().get(second)?.x === 15, "birth at 5");
  const saved = read();
  result(w.time.advance(3));
  check(
    w.time.tick.value === 8 && w.time.wake?.tick.value === 9,
    "first deadline",
  );
  if (veto) {
    const guard = result(
      w.connect([{ role: "flight", accepts: (f: Flight) => !!f.get(first) }], {
        flight: trace.grains.state,
      }),
    );
    check(!w.time.elapse(host(50)).accepted, "refuse the expiry");
    check(
      w.time.tick.value === 8 && read().get(first) && read().get(second),
      "refusal leaves both lives",
    );
    result(w.withdraw(guard));
    result(w.time.elapse(host(0)));
  } else result(w.time.advance(1));
  check(
    !read().get(first) && read().get(second),
    "only the first expires at 9",
  );
  check(
    saved.get(first)?.x === 14 && saved.get(second)?.x === 15,
    "saved frame retains both lives",
  );
  result(w.time.advance(1));
  check(
    !read().get(second) && !w.time.wake,
    "second expires at 10, then sleeps",
  );
  result(w.time.advance(10));
  check(!read().member(0) && !read().member(1), "no expiry replay");
  result(w.dispose());
}

// An explicitly retired ID cannot expire a different source's reused number.
{
  const { w, pair, trace, read } = scene(50);
  const manual = result(emitter(w, pair, { lifetime: "manual" }));
  result(w.time.advance(3));
  result(trace.emit(at(14), 1, still));
  result(w.time.advance(1));
  const old = read().member(0)!;
  result(trace.emit(at(15), 1, still));
  result(w.time.advance(1));
  const companion = read().member(1)!;
  result(w.set(pair[0], { kind: "retire", id: old }));
  result(manual.emit(at(26), 1, still));
  result(w.time.advance(1));
  const replacement = read().member(0)!;
  check(
    replacement !== old && !read().get(old),
    "new identity on reused number",
  );
  check(w.time.wake?.tick.value === 10, "superseded deadline removed");
  result(w.time.advance(4));
  check(
    read().get(replacement)?.x === 26 && !read().get(companion),
    "only companion expires",
  );
  check(!w.time.wake, "manual life does not keep the flight awake");
  result(w.dispose());
}

// Direct edits replace only the flight's own appointment. A pending burst
// still wakes it, and a refused edit leaves the original appointment intact.
for (const pending of [false, true]) {
  const { w, pair, trace, read } = scene(50);
  const wake = () => w.time.wake?.tick.value;
  result(w.time.advance(3));
  result(trace.emit(at(14), 1, still));
  result(w.time.advance(1));
  const first = read().member(0)!;
  result(trace.emit(at(15), 1, still));
  result(w.time.advance(1));
  const second = read().member(1)!;
  const guard = result(
    w.connect([{ role: "flight", accepts: (f: Flight) => !!f.get(first) }], {
      flight: pair[0],
    }),
  );
  check(
    !w.set(pair[0], { kind: "retire", id: first }).accepted,
    "refuse direct retirement",
  );
  check(wake() === 9 && read().get(first), "refusal retains appointment");
  result(w.withdraw(guard));
  if (pending) result(trace.emit(at(16), 1, still));
  result(w.set(pair[0], { kind: "retire", id: first }));
  const expiry = result(w.inspect()).scheduled.filter(
    (s) => s.cause === "grain expiry",
  );
  check(
    expiry.length === 1 && expiry[0]?.tick.value === 10,
    "only companion owns an expiry",
  );
  check(wake() === (pending ? 6 : 10), "preserve real pending work");
  result(w.set(pair[0], { kind: "retire", id: second }));
  check(wake() === (pending ? 6 : undefined), "remove last expiry immediately");
  if (pending) {
    result(w.time.advance(1));
    check(
      read().get(read().member(0)!)?.x === 16,
      "pending burst survives retirement",
    );
  }
  result(w.dispose());
}

// Authored getters may change the world during binding, including on failure.
for (const mode of ["dispose", "edit", "throw"] as const) {
  const { w, pair } = scene(1);
  const flag = result(w.install({ id: Symbol(), initial: 0 }));
  const before = w.revision;
  const binding = emitter(w, pair, {
    get lifetime() {
      if (mode === "dispose") result(w.dispose());
      else result(w.set(flag, 1));
      if (mode === "throw") throw Error("authored failure");
      return lifetime(50);
    },
  });
  if (mode === "edit")
    check(binding.accepted && binding.revision > before, "use live revision");
  else
    check(
      !binding.accepted && binding.revision > before,
      "report live refusal",
    );
  if (mode !== "dispose") result(w.dispose());
}

// Reject an impossible first expiry before it enters the inbox or clock.
{
  const { w, pair } = scene(1);
  for (const ms of [1e20, Number.MAX_SAFE_INTEGER]) {
    const trace = result(emitter(w, pair, { lifetime: lifetime(ms) }));
    check(!trace.emit(at(0), 1, still).accepted, "impossible burst");
    check(!trace.stream(at(0), rate(1000)).accepted, "impossible stream");
    check(!w.time.wake, "no impossible wake");
  }
  const last = result(
    emitter(w, pair, { lifetime: lifetime(Number.MAX_SAFE_INTEGER - 1) }),
  );
  result(last.emit(at(0), 1, still));
  result(w.time.advance(1));
  check(
    w.time.wake?.tick.value === Number.MAX_SAFE_INTEGER,
    "last legal expiry",
  );
  check(
    !Reflect.apply(emitter, undefined, [w, pair, null]).accepted,
    "null options rejected",
  );
  result(w.dispose());
}

// Decimal lifetimes use the clock's decimal grid, including exact boundaries.
{
  const { w, pair, read } = scene(0.3);
  const exact = result(emitter(w, pair, { lifetime: lifetime(2.1) }));
  const longer = result(
    emitter(w, pair, { lifetime: lifetime(2.1000000000000005) }),
  );
  result(exact.emit(at(1), 1, still));
  result(longer.emit(at(2), 1, still));
  result(w.time.advance(1));
  const a = read().member(0)!,
    b = read().member(1)!;
  result(w.time.advance(6));
  check(
    read().get(a) && read().get(b) && w.time.wake?.tick.value === 8,
    "exact 7 steps",
  );
  result(w.time.advance(1));
  check(
    !read().get(a) && read().get(b),
    "longer duration survives the exact boundary",
  );
  result(w.time.advance(1));
  check(!read().get(b), "longer expires on the next end");
  for (const invalid of [0, -1, Infinity, NaN])
    check(
      !emitter(w, pair, { lifetime: lifetime(invalid) }).accepted,
      "invalid lifetime",
    );
  // @ts-expect-error A host duration cannot describe a simulation lifetime.
  if (false) emitter(w, pair, { lifetime: host(2) });
  result(w.dispose());
}

// An idle flight never traverses or copies unrelated rows while waiting.
for (const size of [0, 108, 216]) {
  const w = createTimedWorld(Symbol(), lifetime(50));
  let visits = 0,
    copies = 0;
  function rows(inner = addressed()): ReturnType<typeof addressed> {
    return {
      copy() {
        copies++;
        return rows(inner.copy());
      },
      get: inner.get.bind(inner),
      put: inner.put.bind(inner),
      remove: inner.remove.bind(inner),
      visit(read) {
        visits++;
        return inner.visit(read);
      },
    };
  }
  const pair = result(w.edit((d) => flight(d, Symbol(), law, rows())));
  result(
    w.set(pair[0], {
      kind: "emit",
      grains: Array.from({ length: size }, (_, number) => ({
        number,
        at: at(number),
        velocity: still,
      })),
    }),
  );
  const trace = result(emitter(w, pair));
  result(trace.emit(at(-1), 1, still));
  result(w.time.advance(1));
  check(
    w.time.wake?.tick.value === 21,
    "default lifetime is one simulation second",
  );
  visits = 0;
  copies = 0;
  result(w.time.advance(19));
  check(
    visits === 0 && copies === 0,
    `idle work at size ${size}: ${visits}/${copies}`,
  );
  result(w.time.advance(1));
  check(!result(w.read(pair[0])).member(size), "default life retired");
  result(w.dispose());
}

// The ID's scope remains checked for explicit retirement.
if (false) {
  const a = Symbol(),
    b = Symbol();
  const id = a as unknown as GrainId<typeof a>;
  // @ts-expect-error A foreign population cannot retire this life.
  const foreign: GrainId<typeof b> = id;
  void foreign;
}

// Replacing flight demand cannot erase a direct delivery already in its inbox.
for (const order of [
  "submit first",
  "retire first",
  "same edit",
  "veto",
  "none",
] as const) {
  const w = createTimedWorld(Symbol(), lifetime(10));
  const [state, launches, drive] = result(
    w.edit((d) => acceleratedFlight(d, Symbol(), law)),
  );
  const sparks = result(
    emitter(w, [state, launches], { lifetime: lifetime(810) }),
  );
  result(
    w.set(state, {
      kind: "emit",
      grains: [{ number: 0, at: at(0), velocity: { ...still, xPerSecond: 1 } }],
    }),
  );
  result(sparks.emit(at(1), 1, still));
  result(w.time.advance(1));
  const frame = () => result(w.read(state));
  const a = frame().member(0)!,
    b = frame().member(1)!;
  const acceleration = {
    id: b,
    value: {
      frame: "world" as const,
      x: { unit: "m/s²" as const, value: 3 },
      y: zero,
    },
  };
  const submit = () =>
    result(
      w.edit((d) =>
        d.submit(drive, "field", acceleration, captureGrainAcceleration),
      ),
    );
  const retire = () => result(w.set(state, { kind: "retire", id: a }));
  if (order === "retire first") {
    retire();
    submit();
  } else if (order === "same edit")
    result(
      w.edit((d) => {
        d.submit(drive, "field", acceleration, captureGrainAcceleration);
        d.set(state, { kind: "retire", id: a });
      }),
    );
  else {
    if (order !== "none") submit();
    retire();
  }
  if (order === "none") {
    check(w.time.wake?.tick.value === 82, "only the expiry remains");
  } else {
    check(
      w.time.wake?.tick.value === 2,
      "pending acceleration wakes the flight",
    );
    if (order === "veto") {
      const guard = result(
        w.connect(
          [
            {
              role: "flight",
              accepts: (f: Flight) => f.velocity(b)?.xPerSecond === 0,
            },
          ],
          { flight: state },
        ),
      );
      check(
        !w.time.elapse(host(10)).accepted &&
          frame().velocity(b)?.xPerSecond === 0,
        "refuse acceleration",
      );
      result(w.withdraw(guard));
      result(w.time.elapse(host(0)));
    } else result(w.time.advance(1));
    check(
      Math.abs((frame().velocity(b)?.xPerSecond ?? 0) - 0.03) < 1e-12,
      "deliver acceleration once",
    );
  }
  result(w.dispose());
}

// The numbered input and the edit may be committed together or in either order.
for (const order of ["submit first", "retire first", "same edit"] as const) {
  const { w, pair, read } = scene(10);
  result(
    w.set(pair[0], {
      kind: "emit",
      grains: [{ number: 0, at: at(0), velocity: { ...still, xPerSecond: 2 } }],
    }),
  );
  result(w.time.advance(1));
  const id = read().member(0)!;
  const launch = { number: 22, at: at(22), velocity: still };
  const submit = () =>
    result(
      w.edit((d) => {
        d.submit(pair[1], "number", launch, captureLaunch);
      }),
    );
  const retire = () => result(w.set(pair[0], { kind: "retire", id }));
  if (order === "same edit")
    result(
      w.edit((d) => {
        d.submit(pair[1], "number", launch, captureLaunch);
        d.set(pair[0], { kind: "retire", id });
      }),
    );
  else if (order === "submit first") {
    submit();
    retire();
  } else {
    retire();
    submit();
  }
  check(w.time.wake?.tick.value === 2, "numbered submission remains due");
  const report = w.time.advance(1);
  result(report);
  check(
    report.transfers.length === 1 && read().get(read().member(22)!)?.x === 22,
    "numbered launch delivered once",
  );
  result(w.dispose());
}

// A current reader can already be waiting for a comparison when the flight
// stops moving. Its comparison survives the demand replacement and a new
// unrelated installation, including a refused interval.
for (const mode of ["current", "accepted"] as const) {
  for (const removing of [false, true]) {
    const { w, pair, read } = scene(10);
    result(
      w.set(pair[0], {
        kind: "emit",
        grains: [
          { number: 0, at: at(0), velocity: { ...still, xPerSecond: 1 } },
          ...(removing ? [{ number: 17, at: at(17), velocity: still }] : []),
        ],
      }),
    );
    const output = result(w.install({ id: Symbol(), initial: -1 }));
    const select = (f: Flight) => (f.member(17) ? 17 : 0);
    result(
      w.edit((d) => {
        d.derive(
          whole(output, Object.is),
          (v: number) => v,
          [0],
          [
            mode === "current"
              ? current(pair[0], select)
              : accepted(pair[0], select),
          ],
          (v) => v,
        );
      }),
    );
    result(w.time.advance(1));
    const a = read().member(0)!;
    if (removing)
      result(w.set(pair[0], { kind: "retire", id: read().member(17)! }));
    else
      result(
        w.set(pair[0], {
          kind: "emit",
          grains: [{ number: 17, at: at(17), velocity: still }],
        }),
      );
    const owner = result(w.inspect()).work.find(
      (work) =>
        work.kind === "receiver" &&
        work.outputs.some((o) => o.target === pair[0]),
    );
    check(
      owner?.trigger?.kind === "advance",
      "inspection retains the first demand reason",
    );
    result(w.set(pair[0], { kind: "retire", id: a }));
    result(w.install({ id: Symbol(), initial: 1 }));
    const expected = removing ? 0 : 17;
    const guard = result(
      w.connect([{ role: "value", accepts: (v: number) => v !== expected }], {
        value: output,
      }),
    );
    check(!w.time.elapse(host(10)).accepted, "refuse the comparison");
    result(w.withdraw(guard));
    result(w.time.elapse(host(0)));
    check(
      result(w.read(output)) === expected && select(read()) === expected,
      "reader observes the edit",
    );
    result(w.dispose());
  }
}
