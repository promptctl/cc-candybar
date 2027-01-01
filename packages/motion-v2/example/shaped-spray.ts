import {
  ballistic,
  captureLaunch,
  createTimedWorld,
  emitter,
  flight,
  type Bearing,
  type Emitter,
  type Flight,
  type GrainRows,
  type Point,
  type Spray,
  type StreamingEmitter,
  type Velocity,
} from "@promptctl/candymotion";
import { addressed } from "./grain-rows.js";
import { result } from "./result.js";

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}
function close(actual: readonly number[], expected: readonly number[]) {
  check(
    actual.length === expected.length &&
      actual.every((n, i) => Math.abs(n - expected[i]!) < 1e-12),
    `expected ${expected}, received ${actual}`,
  );
}
const point = (x: number, y: number): Point<"world"> => ({
  frame: "world",
  x,
  y,
});
const rate = (value: number) => ({ unit: "1/s" as const, value });
const host = (value: number) => ({ unit: "host ms" as const, value });
const speed = { unit: "m/s", value: 2 } as const;
const fan = {
  aim: "world",
  speed,
  direction: [1, 0],
  halfAngle: { unit: "rad", value: Math.PI / 6 },
} as const satisfies Spray<"world">;
const zero = { unit: "m/s²", value: 0 } as const;
const law = ballistic({ frame: "world", x: zero, y: zero });

function reversed(rows: GrainRows = addressed()): GrainRows {
  return {
    copy: () => reversed(rows.copy()),
    get: (name, into) => rows.get(name, into),
    put: (name, x, y) => rows.put(name, x, y),
    remove: (name) => rows.remove(name),
    visit(read) {
      const seen: Array<readonly [number, number, number]> = [];
      rows.visit((name, x, y) => seen.push([name, x, y]));
      for (let i = seen.length - 1; i >= 0; i--) read(...seen[i]!);
    },
  };
}

function velocity<P extends symbol>(frame: Flight<P>, number: number) {
  const id = frame.member(number);
  check(id, `missing grain ${number}`);
  const v = frame.velocity(id)!;
  return [v.xPerSecond, v.yPerSecond] as const;
}

// The original two-argument stream ignores unrelated extra JavaScript data.
// Only sprayStream opts into reading a shaped distribution.
{
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 100 });
  const sparks = result(emitter(w));
  const extra = {
    get aim(): never {
      throw Error("legacy stream must not inspect spray metadata");
    },
  };
  const stream = result(
    Reflect.apply(sparks.stream, undefined, [
      point(0, 0),
      rate(10),
      extra,
    ]) as ReturnType<typeof sparks.stream>,
  );
  result(w.time.advance(1));
  close(velocity(result(w.read(sparks.grains.state)), 0), [0, 2]);
  result(stream.stop());
  result(w.dispose());
}

// An explicit shaped stream requires a pattern even when called from JS.
{
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 });
  const sparks = result(emitter(w));
  const before = w.inspect();
  const wake = w.time.wake;
  const missing = Reflect.apply(sparks.sprayStream, undefined, [
    point(0, 0),
    rate(100),
    undefined,
  ]) as ReturnType<typeof sparks.sprayStream>;
  check(!missing.accepted, "a shaped stream requires a pattern");
  check(w.inspect().revision === before.revision, "refusal changed revision");
  check(w.time.wake === wake, "refusal scheduled a wake");
  const stream = result(
    sparks.sprayStream(point(0, 0), rate(100), {
      aim: "world",
      speed: { unit: "m/s", value: 9 },
      direction: [1, 0],
      halfAngle: { unit: "rad", value: 0 },
    }),
  );
  result(w.time.advance(1));
  close(velocity(result(w.read(sparks.grains.state)), 0), [9, 0]);
  result(stream.stop());
  result(w.dispose());
}

// A numbered arrival changes allocation, and a veto changes the attempted
// revision. Neither changes the three requested directions.
for (const reverse of [false, true]) {
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 100 });
  const scope = Symbol("calibration");
  const [cloud, port] = result(
    w.edit((d) => flight(d, scope, law, reverse ? reversed() : addressed())),
  );
  const sparks = result(emitter(w, [cloud, port]));
  result(
    w.edit((d) =>
      d.submit(
        port,
        "reserved",
        {
          number: 1,
          at: point(9, 9),
          velocity: { frame: "world", xPerSecond: 0, yPerSecond: 0 },
        },
        captureLaunch,
      ),
    ),
  );
  result(sparks.spray(point(3, 4), 3, fan));
  let refused = false;
  const guard = result(
    w.connect(
      [
        {
          role: "hold",
          accepts(frame: Flight<typeof scope>) {
            if (frame.member(0)) {
              refused = true;
              return false;
            }
            return true;
          },
        },
      ] as const,
      { hold: cloud },
    ),
  );
  const attempt = w.time.elapse(host(134));
  check(
    !attempt.accepted && refused && w.time.tick.value === 0,
    "veto the proposed spray",
  );
  check(!result(w.read(cloud)).member(0), "no speculative grain escaped");
  result(w.withdraw(guard));
  result(w.time.elapse(host(0)));
  const born = result(w.read(cloud));
  for (const [number, x, y] of [
    [0, Math.sqrt(3), -1],
    [2, 2, 0],
    [3, Math.sqrt(3), 1],
  ] as const) {
    const v = velocity(born, number);
    close(v, [x, y]);
    close([Math.hypot(...v)], [2]);
    const p = born.get(born.member(number)!)!;
    close([p.x, p.y], [3, 4]);
  }
  result(sparks.spray(point(5, 6), 3, fan));
  result(w.time.advance(1));
  const flying = result(w.read(cloud));
  const first = flying.get(flying.member(0)!)!;
  close([first.x, first.y], [3 + 0.1 * Math.sqrt(3), 3.9]);
  for (const [number, x, y] of [
    [4, Math.sqrt(3), -1],
    [5, 2, 0],
    [6, Math.sqrt(3), 1],
  ] as const)
    close(velocity(flying, number), [x, y]);
  result(w.dispose());
}

// A provider can reuse one row for every direction. Capture it in index
// order before the stream starts, even if it is overwritten before birth.
{
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 100 });
  const sparks = result(emitter(w));
  const scratch: [number, number] = [0, 0];
  const directions: Bearing[] = [scratch, scratch, scratch];
  const source = [
    [0, 1],
    [-1, 0],
    [0, -1],
  ] as const;
  source.forEach((row, i) =>
    Object.defineProperty(directions, i, {
      get() {
        scratch[0] = row[0];
        scratch[1] = row[1];
        return scratch;
      },
    }),
  );
  const stream = result(
    sparks.sprayStream(point(0, 0), rate(30), {
      aim: "world",
      speed,
      directions,
    }),
  );
  scratch[0] = 100;
  scratch[1] = 100;
  result(w.time.advance(1));
  const frame = result(w.read(sparks.grains.state));
  close(velocity(frame, 0), [0, 2]);
  close(velocity(frame, 1), [-2, 0]);
  close(velocity(frame, 2), [0, -2]);
  result(stream.setRate(rate(10)));
  result(w.time.advance(1));
  close(velocity(result(w.read(sparks.grains.state)), 3), [0, 2]);
  result(stream.stop());
  result(w.dispose());
}

// Zero spread is parallel; malformed directions and units fail before a
// request can enter the flight. A single fan member points along its axis.
{
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 100 });
  const sparks = result(emitter(w));
  const parallel = { ...fan, halfAngle: { unit: "rad", value: 0 } } as const;
  result(sparks.spray(point(0, 0), 3, parallel));
  check(
    !sparks.spray(point(0, 0), 1, { ...fan, direction: [0, 0] } as const)
      .accepted,
    "reject zero bearing",
  );
  check(
    !sparks.spray(point(0, 0), 1, {
      ...fan,
      halfAngle: { unit: "rad", value: -1 },
    } as const).accepted,
    "reject angle",
  );
  check(
    !sparks.spray(point(0, 0), 1, { ...fan, speed: { unit: "m/s", value: -1 } })
      .accepted,
    "reject speed",
  );
  check(
    !sparks.spray(point(0, 0), 1, { aim: "world", speed, directions: [] })
      .accepted,
    "reject empty sequence",
  );
  const ambiguous = {
    aim: "world",
    speed,
    directions: [[1, 0]],
    direction: [0, 1],
    halfAngle: { unit: "rad", value: -2 },
  } as unknown as Spray<"world">;
  check(
    !sparks.spray(point(0, 0), 1, ambiguous).accepted,
    "reject two distributions in a burst",
  );
  check(
    !sparks.sprayStream(point(0, 0), rate(10), ambiguous).accepted,
    "reject two distributions in a stream",
  );
  const twoLaunches = {
    ...fan,
    frame: "world",
    xPerSecond: 1,
    yPerSecond: 0,
  } as const;
  const old: Emitter<symbol, symbol> = {
    grains: sparks.grains,
    emit: (at, count, velocity?: Velocity) => sparks.emit(at, count, velocity),
  };
  const oldStream: StreamingEmitter<symbol, symbol> = {
    ...old,
    stream: (at, rate) => sparks.stream(at, rate),
  };
  const stopped = result(oldStream.stream(point(0, 0), rate(0)));
  result(stopped.stop());
  result(old.emit(point(1, 2), 1, twoLaunches));
  const extraMetadata = {
    ...twoLaunches,
    get aim(): never {
      throw Error("legacy velocity must not inspect spray metadata");
    },
  };
  result(old.emit(point(1, 2), 1, extraMetadata));
  result(sparks.spray(point(0, 0), 1, { ...fan, directions: undefined }));
  result(
    sparks.spray(point(0, 0), 1, {
      aim: "world",
      speed,
      directions: [[0, 1]],
      direction: undefined,
      halfAngle: undefined,
    }),
  );
  if (false) {
    // @ts-expect-error A fixed source cannot aim in a body's local frame.
    sparks.spray(point(0, 0), 1, { ...fan, aim: "local" });
    // @ts-expect-error The legacy stream has no shaped argument.
    oldStream.stream(point(0, 0), rate(10), fan);
  }
  result(w.time.advance(1));
  const frame = result(w.read(sparks.grains.state));
  for (const number of [0, 1, 2]) close(velocity(frame, number), [2, 0]);
  for (const number of [3, 4]) close(velocity(frame, number), [1, 0]);
  close(velocity(frame, 5), [2, 0]);
  close(velocity(frame, 6), [0, 2]);
  result(w.dispose());
}

// Rotating a unit vector can round a component above 1. Scaling that rounded
// value by the largest finite speed must still produce finite launch data.
{
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 100 });
  const sparks = result(emitter(w));
  const angle = (3 * Math.PI) / 2000;
  result(
    sparks.spray(point(0, 0), 2, {
      aim: "world",
      speed: { unit: "m/s", value: Number.MAX_VALUE },
      direction: [Math.cos(angle), Math.sin(angle)],
      halfAngle: { unit: "rad", value: angle },
    }),
  );
  result(w.time.advance(1));
  const frame = result(w.read(sparks.grains.state));
  for (const n of [0, 1])
    check(velocity(frame, n).every(Number.isFinite), "finite scaled fan");
  result(w.dispose());
}
