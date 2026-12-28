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
interface Panel {
  shape: Shape;
  paint: string;
}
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

const triangle = (height: number) =>
  new Region(sheet, [[at(0, 0), at(3, 0), at(0, height)]]);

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
    const lengths = initial.contours.map((loop) => loop.length);
    if (lengths.reduce((a, b) => a + b) * 2 > size)
      throw Error("slot too small");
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
    function* points(data: Float64Array, i: number, count: number) {
      for (let j = 0; j < count; j++) {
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
          let offset = start;
          const contours = lengths.map((count) => {
            const vertices = points(storage, offset, count);
            offset += 2 * count;
            return vertices;
          });
          return { shape: new Region(sheet, contours), paint };
        },
        prepare(next) {
          if (
            next.shape.contours.length !== lengths.length ||
            next.shape.contours.some((loop, i) => loop.length !== lengths[i])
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
    second = part(1, triangle(2));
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
    result(world.read(other)) !== 3
  )
    throw Error("initial readings");
  first.move(2);
  second.move(0);
  result(world.set(second.ref, { shape: triangle(2), paint: "green" }));
  if (
    world.needsCalculation ||
    area(result(world.read(second.ref)).shape) !== 3
  )
    throw Error("triangle relocation or paint");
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
  if (result(world.read(other)) !== 3 || area(original) !== 12)
    throw Error("lost original");
  observed();
  result(world.set(second.ref, { shape: triangle(4), paint: "green" }));
  result(world.calculate());
  const peer = observed();
  if (
    peer.evaluations !== 1 ||
    result(world.read(other)) !== 6 ||
    peer.coordinates !== 12 ||
    peer.writes !== 6 ||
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
