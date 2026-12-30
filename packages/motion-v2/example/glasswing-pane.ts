import { materialFrame, Region, type Point } from "@promptctl/candymotion";

export const probes = [
  { label: "In the glass", x: 0.75, y: 2 },
  { label: "In the opening", x: 1.25, y: 2 },
  { label: "Beyond the pane", x: 4.25, y: 2 },
  { label: "On the rim", x: 1, y: 2 },
  { label: "Two equally near rims", x: 0.5, y: 2 },
  { label: "Centre of the opening", x: 2, y: 2 },
  { label: "Corner with two edges", x: 1, y: 1 },
] as const;

const outer = [0, 0, 4, 0, 4, 4, 0, 4];
const inner = [1, 1, 3, 1, 3, 3, 1, 3];
const ledge = [0, 0, 1, 0, 1, 2, 2, 2, 3, 2, 3, 4, 0, 4];

export function packedRegion<F extends symbol>(
  frame: F,
  at: (x: number, y: number) => Point<NoInfer<F>>,
  contours: ReadonlyArray<readonly number[]>,
  reverse: boolean,
) {
  const lengths = contours.map((loop) => loop.length);
  const storage = new Float64Array(contours.flat());
  if (reverse) {
    const before = storage.slice();
    for (let i = 0; i < storage.length; i += 2) {
      const from = storage.length - 2 - i;
      storage.set(before.subarray(from, from + 2), i);
    }
    lengths.reverse();
  }
  function* vertices(start: number, count: number) {
    const row = { frame, x: 0, y: 0 };
    for (let i = start; i < start + count; i += 2) {
      Object.assign(row, at(storage[i]!, storage[i + 1]!));
      yield row;
    }
  }
  let start = 0;
  const rows = lengths.map((count) => {
    const loop = vertices(start, count);
    start += count;
    return loop;
  });
  const captured = new Region(frame, rows);
  storage.fill(NaN);
  return captured;
}

export function hollowPane<F extends symbol>(
  frame: F,
  at: (x: number, y: number) => Point<NoInfer<F>>,
  reverse: boolean,
) {
  return packedRegion(frame, at, [outer, inner], reverse);
}

export function pane<F extends symbol>(
  frame: F,
  { reverse = false, offset = 0, scale = 1 } = {},
) {
  const placement = materialFrame({ frame, x: offset, y: offset }, 1 / scale);
  const at = (x: number, y: number) =>
    placement.material(placement.local(x, y));
  const shape = hollowPane(frame, at, reverse);
  const local = (point: Point<F>) => {
    const { x, y } = placement.metres(point);
    return [x, y] as const;
  };
  const solid = () => packedRegion(frame, at, [outer], reverse);
  return { shape, at, local, solid };
}

export function shoulder<F extends symbol>(
  frame: F,
  at: (x: number, y: number) => Point<NoInfer<F>>,
  reverse: boolean,
) {
  return packedRegion(frame, at, [ledge], reverse);
}
