import {
  captureDisplacement,
  createTimedWorld,
  grains,
  neighbors,
  population,
  type GrainId,
  type Grains,
} from "@promptctl/candymotion";
import { step } from "./drive.js";
import { addressed, emission } from "./grain-rows.js";
import { result } from "./result.js";

const probes = Symbol("probes"),
  cloud = Symbol("cloud");
type Probe = GrainId<typeof probes>;
const radius = { unit: "m", value: 1 } as const;

// [LAW:behavior-not-structure] Match each delivered lifetime exactly once
// against all distances in the same two accepted readings.
function compare(
  from: Grains<typeof probes>,
  to: Grains<typeof cloud>,
  index = neighbors(to),
) {
  const due = new Map<Probe, Set<GrainId<typeof cloud>>>();
  from.visit((a, x, y) => {
    const partners = new Set<GrainId<typeof cloud>>();
    to.visit((b, u, v) => {
      if (Math.hypot(u - x, v - y) < radius.value) partners.add(b);
    });
    due.set(a, partners);
  });
  index.between(from, radius, (a, b) => {
    if (!due.get(a)?.delete(b)) throw Error("unexpected or repeated pair");
  });
  for (const partners of due.values())
    if (partners.size) throw Error("missing neighbors");
}

// Four probes at 0, 1, 4 and 6 sixteenths of a metre. Each of their six
// pairs has a distinct symmetric weight, 16 for coincidence and 0 at 1 m.
function weights(frame: Grains<typeof probes>, ids: readonly Probe[]) {
  const pairs: string[] = [];
  const index = neighbors(frame);
  index.within(radius, (a, b) => {
    const i = ids.indexOf(a),
      j = ids.indexOf(b);
    const weight = 16 * (1 - Math.abs(frame.get(a)!.x - frame.get(b)!.x));
    pairs.push(`${Math.min(i, j)}${Math.max(i, j)}=${weight}`);
  });
  if (pairs.sort().join() !== "01=15,02=12,03=10,12=13,13=11,23=14")
    throw Error("wrong unordered pairs " + pairs);
  index.between(frame, radius, (a, b) => {
    if (a === b) throw Error("paired a probe with itself");
  });
}

function trial(offset: number, reverse: boolean, packed: boolean) {
  const w = createTimedWorld(Symbol(), step);
  const a = result(w.admit(grains(probes)));
  const [b, move] = result(
    w.edit((d) => population(d, cloud, packed ? undefined : addressed())),
  );
  const readA = () => result(w.read(a)),
    readB = () => result(w.read(b));
  const at = (number: number, x: number, y = 0) =>
    emission(number, x + offset, y - offset);
  const four = [0, 1, 4, 6].map((x, i) => at(i, x / 16));
  const partners = [
    at(0, 0.5),
    at(1, -0.5),
    at(2, 0),
    at(3, 3),
    at(4, 1),
    at(5, 0.75, 0.75),
    ...Array.from({ length: 12 }, (_, i) => at(i + 6, (i + 1) / 32, 0.125)),
  ];
  if (reverse) {
    four.reverse();
    partners.reverse();
  }
  result(w.set(a, { kind: "emit", grains: [at(99, 10), ...four] }));
  result(w.set(b, { kind: "emit", grains: partners }));
  const start = readA(),
    old = readB(),
    held = neighbors(old);
  const ids = [0, 1, 2, 3].map((number) => start.member(number)!);
  compare(start, old, held);
  weights(start, ids);

  // Retiring the distant first row moves the last probe into its place.
  const order = (frame: Grains<typeof probes>) => {
    const rows: Probe[] = [];
    frame.visit((id) => rows.push(id));
    return rows;
  };
  result(w.set(a, { kind: "retire", id: start.member(99)! }));
  if (order(start).at(-1) !== order(readA())[0]) throw Error("no compaction");
  weights(readA(), ids);
  result(w.set(b, { kind: "retire", id: old.member(2)! }));
  result(w.set(b, { kind: "emit", grains: [at(2, 0)] }));
  if (readB().member(2) === old.member(2)) throw Error("reused a lifetime");
  compare(readA(), readB());

  result(
    w.edit((d) => {
      for (const [number, dx, dy] of [
        [0, 1, 0],
        [1, 0, 1],
      ] as const)
        d.submit(
          move,
          "depart",
          { id: old.member(number)!, frame: "world", dx, dy },
          captureDisplacement,
        );
    }),
  );
  result(w.time.advance(1));
  const moved = readB();
  if (
    moved.get(old.member(0)!)?.x !== offset + 1.5 ||
    moved.get(old.member(1)!)?.y !== 1 - offset
  )
    throw Error("partners did not depart");
  compare(readA(), moved);
  result(w.dispose());
  compare(start, old, held);
}

for (const offset of [0, -23.25])
  for (const reverse of [false, true])
    for (const packed of [false, true]) trial(offset, reverse, packed);
