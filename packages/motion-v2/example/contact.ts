import {
  accepted,
  createTimedWorld,
  exchange,
  whole,
  type Evolved,
  type Evolution,
} from "@promptctl/candymotion";
import { step } from "./drive.js";
import { result } from "./result.js";

type Pair = readonly [number, number];
function wrong() {
  const invalid: Evolved<number, Pair> = {
    next: 1,
    output: [0, 1],
    needs: [],
    exchanges: [
      // @ts-expect-error Debit and credit cannot point at one output.
      exchange(1, 1, "self", 1),
      // @ts-expect-error There is no third covered quantity.
      exchange(1, 2, "outside", 1),
      // @ts-expect-error A structured measurement needs its own capture.
      exchange(0, 1, "temporary", { value: 4 }),
    ],
  };
  return invalid;
}
void wrong;
for (const sign of [-1, 1]) {
  const w = createTimedWorld(Symbol(), step);
  const scalar = (initial: number) =>
    result(w.install({ id: Symbol(), initial }));
  const a = scalar(0),
    b = scalar(0),
    drive = scalar(sign);
  const load = {
    at: { frame: "world", x: 0, y: 2 },
    x: { unit: "N s", value: sign * 4 },
    y: { unit: "N s", value: 0 },
  };
  const contact: Evolution<number, number, Pair> = {
    initial: 0,
    evolve(n, direction) {
      const impulse = exchange(0, 1, "collision", load, (v) => ({
        at: { ...v.at },
        x: { ...v.x },
        y: { ...v.y },
      }));
      load.at.y = 3;
      load.x.value = 0;
      return {
        next: n + 1,
        output: [-direction * 4, direction * 4],
        needs: [],
        exchanges: [impulse],
      };
    },
  };
  result(
    w.edit((d) => {
      d.evolve([a, b], contact, [0], [accepted(drive)], (v) => v);
    }),
  );
  const round = w.time.advance(2);
  result(round);
  const [fact] = round.transfers;
  if (
    round.transfers.length !== 1 ||
    fact?.kind !== "solved" ||
    result(w.read(a)) !== -4 * sign ||
    result(w.read(b)) !== 4 * sign
  )
    throw Error("second impulse");
  const evidence = fact.amount as typeof load;
  if (
    evidence.at.frame !== "world" ||
    evidence.at.y !== 2 ||
    evidence.x.unit !== "N s" ||
    evidence.x.value !== sign * 4 ||
    evidence.y.value !== 0
  )
    throw Error("lost contact");
}

for (const release of ["read", "source"]) {
  const w = createTimedWorld(Symbol(), step);
  const scalar = () => result(w.install({ id: Symbol(), initial: 1 }));
  const a = scalar(),
    b = scalar(),
    x = scalar();
  const log: string[] = [];
  function inspect(field: string) {
    log.push(field);
    if (field === release) result(w.dispose());
  }
  const contact: Evolution<number, number, Pair> = {
    initial: 0,
    evolve() {
      return {
        next: 1,
        output: [0, 2],
        needs: [],
        exchanges: [
          {
            from: 0,
            to: 1,
            get source() {
              inspect("source");
              return "hit";
            },
            get read() {
              inspect("read");
              return () => {
                log.push("after");
                return 1;
              };
            },
          },
        ],
      };
    },
  };
  result(
    w.edit((d) => {
      d.evolve([a, b], contact, [0], [accepted(x)], (v) => v);
    }),
  );
  const interrupted = w.time.advance(1);
  if (
    interrupted.accepted ||
    interrupted.cause !== "disposed world" ||
    interrupted.transfers.length ||
    log.at(-1) !== release
  )
    throw Error("retired solver accessed");
}

// Two reservoirs use one packed output and report only the liquid moved.
for (const copy of [false, true]) {
  const w = createTimedWorld(Symbol(), step);
  const left = Symbol(),
    right = Symbol();
  let to = Symbol();
  const packed = result(
    w.install(
      {
        id: Symbol(),
        initial: new Map([
          [left, 8],
          [right, 2],
        ]),
      },
      (rows) => (copy ? new Map(rows) : rows),
    ),
  );
  const drive = result(w.install({ id: Symbol(), initial: 3 }));
  const output = whole(
    packed,
    (a, b) => a.get(left) === b.get(left) && a.get(right) === b.get(right),
    {
      has: (rows, key) => rows.has(key),
      exchanges: () => [exchange(left, to, "flow", 3)],
    },
  );
  result(
    w.edit((d) => {
      d.evolve(
        [output],
        {
          initial: 0,
          evolve: (n) => ({
            next: n + 1,
            output: [
              new Map([
                [left, 5],
                [right, 5],
              ]),
            ],
            needs: [],
          }),
        },
        [0],
        [accepted(drive)],
        (v) => v,
      );
    }),
  );
  for (const target of [to, left]) {
    to = target;
    const invalid = w.time.advance(1);
    if (
      invalid.accepted ||
      invalid.transfers.length ||
      w.time.tick.value ||
      result(w.read(packed)).get(left) !== 8
    )
      throw Error("invalid group accepted");
  }
  to = right;
  const report = w.time.advance(1);
  result(report);
  const [move] = report.transfers;
  if (
    report.transfers.length !== 1 ||
    move?.kind !== "solved" ||
    move.members?.from !== left ||
    move.members.to !== right ||
    move.amount !== 3 ||
    result(w.read(packed)).get(right) !== 5
  )
    throw Error("lost flow");
  result(w.set(packed, result(w.read(packed))));
  const idle = w.time.advance(1);
  result(idle);
  if (idle.transfers.length)
    throw Error("repeated exchange on unchanged stock");
  result(
    w.set(
      packed,
      new Map([
        [left, 8],
        [right, 2],
      ]),
    ),
  );
  const moved = w.time.advance(1);
  result(moved);
  if (moved.transfers.length !== 1 || result(w.read(packed)).get(right) !== 5)
    throw Error("missed replenishment");
  result(w.dispose());
}
