import {
  acceleratedFlight,
  ballistic,
  captureGrainAcceleration,
  captureLaunch,
  createTimedWorld,
  emitter,
  flight,
  PackedGrains,
  type Flight,
  type Point,
} from "@promptctl/candymotion";
import { result } from "./result.js";

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}
function close(actual: number | undefined, expected: number) {
  check(
    actual !== undefined && Math.abs(actual - expected) < 1e-12,
    `expected ${expected}, got ${actual}`,
  );
}
const at = (x: number, y: number): Point<"world"> => ({ frame: "world", x, y });
const right = { frame: "world", xPerSecond: 2, yPerSecond: 0 } as const;
const step = { unit: "simulation ms", value: 100 } as const;

// Read each part of the pair once, then validate it against the live world.
{
  const w = createTimedWorld(Symbol(), step);
  const installed = result(
    w.edit((d) =>
      flight(
        d,
        Symbol(),
        ballistic({
          frame: "world",
          x: { unit: "m/s²", value: 0 },
          y: { unit: "m/s²", value: 0 },
        }),
      ),
    ),
  );
  const pair = [...installed] as [(typeof installed)[0], (typeof installed)[1]];
  const reads = [0, 0];
  for (const i of [0, 1] as const)
    Object.defineProperty(pair, i, {
      get() {
        if (++reads[i]! > 1) throw Error("a tuple entry was read twice");
        return installed[i];
      },
    });
  result(emitter(w, pair));
  check(reads[0] === 1 && reads[1] === 1, "capture the pair once");
  const revoking = [...installed] as [
    (typeof installed)[0],
    (typeof installed)[1],
  ];
  Object.defineProperty(revoking, 1, {
    get() {
      result(w.withdraw(installed[1]));
      return installed[1];
    },
  });
  check(!emitter(w, revoking).accepted, "a withdrawn receiver cannot bind");
  result(w.dispose());
}

// A button needs only a point and count. A new flight uses the default fan.
{
  const w = createTimedWorld(Symbol(), step);
  const sparks = result(emitter(w));
  result(w.time.advance(1)); // Settle the flight's installation.
  const revision = w.revision;
  const { members, work } = result(w.inspect());
  for (const invalid of [
    undefined,
    null,
    false,
    0,
    {},
    sparks.grains,
    [],
    [sparks.grains.state],
    [undefined, undefined],
  ]) {
    const binding = Reflect.apply(emitter, undefined, [w, invalid]);
    check(!binding.accepted, "an invalid population must be refused");
    const current = result(w.inspect());
    check(
      w.revision === revision &&
        current.members.length === members.length &&
        current.work.length === work.length,
      "an invalid population must not install a flight",
    );
  }
  check(
    result(sparks.emit(at(3, 4), 0)) === undefined,
    "empty burst has no handle",
  );
  check(w.time.wake === undefined, "empty burst must leave the world asleep");
  check(!sparks.emit(at(3, 4), 0.5).accepted, "fractional count must fail");
  result(sparks.emit(at(3, 4), 12));
  result(w.time.advance(1));
  const born = result(w.read(sparks.grains.state));
  const ids = Array.from({ length: 12 }, (_, n) => {
    const id = born.member(n);
    check(id, `missing default spark ${n}`);
    return id;
  });
  check(
    new Set(ids).size === 12 && !born.member(12),
    "twelve independent lives",
  );
  for (const [n, id] of ids.entries()) {
    const v = born.velocity(id);
    check(v, "a newborn has velocity");
    close(born.get(id)?.x, 3);
    close(born.get(id)?.y, 4);
    close(Math.hypot(v.xPerSecond, v.yPerSecond), 2);
    close(
      Math.atan2(v.xPerSecond, v.yPerSecond),
      (((2 * n) / 11 - 1) * Math.PI) / 6,
    );
  }
  close(born.velocity(ids[0]!)?.xPerSecond, -1);
  close(born.velocity(ids[11]!)?.xPerSecond, 1);
  const middle = ids[5]!;
  const middleVelocity = born.velocity(middle)!;
  result(w.time.advance(1));
  const later = result(w.read(sparks.grains.state));
  close(later.get(middle)?.x, 3 + middleVelocity.xPerSecond * 0.1);
  close(later.get(middle)?.y, 3.95 + middleVelocity.yPerSecond * 0.1);
  result(w.dispose());
}

// A measuring instrument can use an existing flight and a specified velocity.
// Two identical requests stay distinct, and a later numbered launch reserves 2.
{
  const w = createTimedWorld(Symbol(), step);
  const gravity = ballistic({
    frame: "world",
    x: { unit: "m/s²", value: 0 },
    y: { unit: "m/s²", value: -10 },
  });
  const installed = result(
    w.edit((d) => flight(d, Symbol(), gravity, new PackedGrains())),
  );
  const other = result(w.edit((d) => flight(d, Symbol(), gravity)));
  const pair: [(typeof installed)[0], (typeof installed)[1]] = [
    installed[0],
    installed[1],
  ];
  const spray = result(emitter(w, pair));
  const grains = spray.grains;
  pair[1] = other[1]; // Binding retains the original live receiver.
  check(
    !emitter(w, [grains.state, other[1]]).accepted,
    "mismatched receiver must fail",
  );
  result(w.withdraw(other[1]));
  check(!emitter(w, other).accepted, "a withdrawn receiver cannot bind");
  const read = () => result(w.read(grains.state));
  result(
    w.set(grains.state, {
      kind: "emit",
      grains: [{ number: 0, at: at(0, 0), velocity: right }],
    }),
  );
  const resident = read().member(0)!;
  const mark = { frame: "world" as const, x: 2, y: 1 };
  result(spray.emit(mark, 3, right));
  result(spray.emit(mark, 3, right));
  const cancelled = result(spray.emit(mark, 2, right));
  check(cancelled, "nonempty burst has a cancellation handle");
  mark.x = 99; // The request owns the point captured at admission.
  result(
    w.edit((d) =>
      d.submit(
        grains.launches,
        "numbered launch",
        {
          number: 2,
          at: at(8, 8),
          velocity: right,
        },
        captureLaunch,
      ),
    ),
  );

  let refused: symbol | undefined;
  const guard = result(
    w.connect(
      [
        {
          role: "flight" as const,
          accepts(frame: Flight) {
            refused = frame.member(1);
            return !refused;
          },
        },
      ] as const,
      { flight: grains.state },
    ),
  );
  check(
    !w.time.elapse({ unit: "host ms", value: 137 }).accepted,
    "publication must be refused",
  );
  check(refused, "the guard saw a speculative life");
  close(read().get(resident)?.x, 0);
  result(w.withdraw(guard));
  result(w.withdraw(cancelled)); // Cancel only this request after refusal.
  const retry = w.time.elapse({ unit: "host ms", value: 0 });
  result(retry);
  check(
    retry.accepted &&
      retry.transfers.filter((t) => t.source === "Grain burst").length === 2,
    "each live burst contributes once",
  );
  const born = read();
  check(
    born.member(1) !== refused && born.member(1),
    "retry issues a fresh life",
  );
  for (const n of [1, 3, 4, 5, 6, 7]) {
    const id = born.member(n);
    check(id, `missing birth ${n}`);
    close(born.get(id)?.x, 2);
    close(born.get(id)?.y, 1);
  }
  check(!born.member(8), "cancelled burst must not arrive");
  close(born.get(born.member(2)!)?.x, 8);
  close(born.get(resident)?.x, 0.2);
  close(born.get(resident)?.y, -0.05);
  const travel = w.time.advance(1);
  result(travel);
  check(
    travel.accepted &&
      !travel.transfers.some((t) => t.source === "Grain burst"),
    "accepted bursts must not repeat",
  );
  const later = read(),
    first = born.member(1)!;
  close(later.get(first)?.x, 2.2);
  close(later.get(first)?.y, 0.95);
  close(later.velocity(first)?.yPerSecond, -1);
  close(later.get(resident)?.x, 0.4);
  result(w.dispose());
}

// An existing flight retains its own law, even when it differs from the default.
{
  const w = createTimedWorld(Symbol(), step);
  const zero = { unit: "m/s²", value: 0 } as const;
  const installed = result(
    w.edit((d) =>
      acceleratedFlight(
        d,
        Symbol(),
        ballistic({ frame: "world", x: zero, y: zero }),
        new PackedGrains(),
      ),
    ),
  );
  const spray = result(emitter(w, installed));
  const grains = spray.grains;
  result(spray.emit(at(1, 2), 1, right));
  result(w.time.advance(1));
  const id = result(w.read(grains.state)).member(0)!;
  result(w.time.advance(1));
  const frame = result(w.read(grains.state));
  close(frame.get(id)?.x, 1.2);
  close(frame.get(id)?.y, 2);
  close(frame.velocity(id)?.yPerSecond, 0);
  result(
    w.edit((d) =>
      d.submit(
        installed[2],
        "acceleration",
        {
          id,
          value: { frame: "world", x: { unit: "m/s²", value: 3 }, y: zero },
        },
        captureGrainAcceleration,
      ),
    ),
  );
  result(w.time.advance(1));
  close(result(w.read(grains.state)).velocity(id)?.xPerSecond, 2.3);
  check(!spray.emit(at(Infinity, 0), 1).accepted, "nonfinite point must fail");
  check(
    !spray.emit(at(0, 0), 1, { ...right, xPerSecond: NaN }).accepted,
    "nonfinite velocity must fail",
  );
  result(w.dispose());
}

// A spent burst releases its link; a veto keeps the same link cancellable.
{
  const w = createTimedWorld(Symbol(), step);
  const zero = { unit: "m/s²", value: 0 } as const;
  const installed = result(
    w.edit((d) =>
      flight(d, Symbol(), ballistic({ frame: "world", x: zero, y: zero })),
    ),
  );
  const spray = result(emitter(w, installed));
  result(w.time.advance(1));
  const size = () => {
    const { members, work } = result(w.inspect());
    return [members.length, work.length].join(",");
  };
  const baseline = size();
  const still = { frame: "world", xPerSecond: 0, yPerSecond: 0 } as const;
  const pending = result(spray.emit(at(2, 3), 3, still));
  check(pending, "pending burst has a lifetime");
  const guard = result(
    w.connect(
      [
        {
          role: "flight",
          accepts: (frame: Flight) => !frame.member(0),
        },
      ] as const,
      { flight: installed[0] },
    ),
  );
  check(
    !w.time.elapse({ unit: "host ms", value: 100 }).accepted,
    "refuse the burst",
  );
  result(w.withdraw(guard));
  result(w.time.elapse({ unit: "host ms", value: 0 }));
  check(size() === baseline, "a spent burst must release its link and work");
  check(
    w.time.wake?.tick.value === 12,
    "a stationary flight sleeps until expiry",
  );
  result(w.time.advance(10));
  check(w.time.wake === undefined, "the expired flight must sleep");
  check(!w.withdraw(pending).accepted, "a spent lifetime has ended");
  result(w.withdraw(installed[1])); // No spent burst may retain the receiver.
  result(w.dispose());
}
