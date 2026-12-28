import {
  accepted,
  area,
  Region,
  sameRegion,
  createWorld,
  type Location,
  type Point,
} from "@promptctl/candymotion";
import { result } from "./result.js";

const sheet = Symbol("sheet");
type Shape = Region<typeof sheet>;
type Panel = { shape: Shape; paint: string };
const at = (x: number, y: number): Point<typeof sheet> => ({
  frame: sheet,
  x,
  y,
});
function plate(open: number) {
  const square = (a: number, b: number) => [
    at(a, a),
    at(b, a),
    at(b, b),
    at(a, b),
  ];
  return new Region(sheet, [square(1, 1 + open), square(0, 4)]);
}

function run(neighbors: number, readers: number, copyAll = false) {
  const world = createWorld(Symbol());
  const size = 16;
  const rows = new Float64Array(size * (3 + neighbors));
  let reads = 0,
    coordinates = 0,
    writes = 0,
    copiedBytes = 0,
    snapshots = 0,
    evaluations = 0;
  const observed = () => {
    const cost = {
      reads,
      coordinates,
      bytes: coordinates * Float64Array.BYTES_PER_ELEMENT,
      writes,
      copiedBytes,
      snapshots,
      evaluations,
    };
    reads = coordinates = writes = copiedBytes = snapshots = evaluations = 0;
    return cost;
  };
  function part(index: number, initial: Shape) {
    let start = size * index,
      paint = "blue";
    function store({ shape, paint: next }: Panel) {
      let i = start;
      for (const loop of shape.contours)
        for (const p of loop) {
          rows[i++] = p.x;
          rows[i++] = p.y;
          writes += 2;
        }
      paint = next;
    }
    function* points(data: Float64Array, i: number) {
      for (let j = 0; j < 4; j++) {
        coordinates += 2;
        yield at(data[i++]!, data[i++]!);
      }
    }
    store({ shape: initial, paint });
    function allocate(): Location<Panel> {
      return {
        read() {
          reads++;
          const storage = copyAll ? rows.slice() : rows;
          if (storage.buffer !== rows.buffer) copiedBytes += storage.byteLength;
          snapshots++;
          return {
            shape: new Region(sheet, [
              points(storage, start),
              points(storage, start + 8),
            ]),
            paint,
          };
        },
        prepare(next) {
          if (
            next.shape.contours.length !== 2 ||
            next.shape.contours.some((loop) => loop.length !== 4)
          )
            throw Error("unsupported slot");
          return {
            read: () => next,
            publish() {
              store(next);
            },
          };
        },
        retire() {
          rows.fill(NaN, start, start + size);
        },
      };
    }
    return {
      ref: result(world.admit(allocate)),
      move(target: number) {
        const to = target * size;
        rows.copyWithin(to, start, start + size);
        rows.fill(NaN, start, start + size);
        start = to;
      },
    };
  }
  const first = part(0, plate(2)),
    second = part(1, plate(1));
  for (let i = 0; i < neighbors; i++) part(3 + i, plate(1));
  const label = result(world.install({ id: Symbol(), initial: "blue" }));

  function bind(part: typeof first) {
    const answer = result(world.install({ id: Symbol(), initial: 0 }));
    const provider = {
      shape: accepted(part.ref, (p) => p.shape, sameRegion),
      paint: accepted(label),
      get unused(): never {
        throw Error("read unrelated property");
      },
    };
    result(
      world.edit((d) => {
        d.derive(
          answer,
          (s: Shape) => {
            evaluations++;
            return area(s);
          },
          ["shape"],
          provider,
          (s) => s,
        );
      }),
    );
    return answer;
  }
  const answers = Array.from({ length: readers }, () => bind(first));
  const other = bind(second);
  result(world.withdraw(label));
  result(world.calculate());
  const original = result(world.read(first.ref)).shape;
  if (
    area(original) !== 12 ||
    answers.some((ref) => result(world.read(ref)) !== 12) ||
    result(world.read(other)) !== 15
  )
    throw Error("initial readings");
  first.move(2);
  second.move(0);
  observed();
  const equivalent = new Region(
    sheet,
    [...original.contours].reverse().map((loop) => [...loop].reverse()),
  );
  result(world.set(first.ref, { shape: equivalent, paint: "blue" }));
  if (world.needsCalculation) throw Error("copy woke measurement");
  const copy = observed();
  result(world.set(first.ref, { shape: original, paint: "red" }));
  if (world.needsCalculation) throw Error("paint woke measurement");
  const equal = observed();
  result(world.set(first.ref, { shape: plate(1), paint: "red" }));
  result(world.calculate());
  const changed = observed();
  const sample = world.read(first.ref);
  for (const ref of answers) {
    const reading = world.read(ref);
    if (
      reading.revision !== sample.revision ||
      result(reading) !== 15 ||
      area(result(sample).shape) !== 15
    )
      throw Error("different accepted measurements");
  }
  if (result(world.read(other)) !== 15 || area(original) !== 12)
    throw Error("lost original");
  observed();
  result(world.set(second.ref, { shape: plate(2), paint: "green" }));
  result(world.calculate());
  const peer = observed();
  if (
    peer.evaluations !== 1 ||
    result(world.read(other)) !== 12 ||
    answers.some((ref) => result(world.read(ref)) !== 15)
  )
    throw Error("disjoint edit");
  result(world.dispose());
  if (
    area(original) !== 12 ||
    equal.evaluations !== 0 ||
    changed.evaluations !== readers
  )
    throw Error("copy, evaluation or lifetime");
  if (
    copy.evaluations ||
    equal.reads !== readers ||
    changed.reads !== 2 * readers ||
    changed.coordinates !== 2 * size * readers ||
    changed.writes !== size
  )
    throw Error("unexpected selected work");
  return { copy, equal, changed, peer };
}
for (const readers of [1, 2]) {
  const baseline = run(0, readers);
  if (baseline.changed.copiedBytes) throw Error("unexpected storage copy");
  for (const neighbors of [32, 64])
    if (JSON.stringify(run(neighbors, readers)) !== JSON.stringify(baseline))
      throw Error("unrelated packed work");

  // Calibration. Keep reader and operation counts identical while copying
  // unrelated rows before selecting. Only the byte count can see this.
  const copied = run(32, readers, true);
  if (
    copied.changed.evaluations !== baseline.changed.evaluations ||
    copied.changed.reads !== baseline.changed.reads ||
    copied.changed.copiedBytes !==
      copied.changed.reads * 35 * 16 * Float64Array.BYTES_PER_ELEMENT
  )
    throw Error("missed a whole-buffer copy");
}
