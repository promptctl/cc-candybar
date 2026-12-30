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

export function pane<F extends symbol>(frame: F, reverse = false, offset = 0) {
  const placement = materialFrame({ frame, x: offset, y: offset }, 1);
  const at = (x: number, y: number) =>
    placement.material(placement.local(x, y));
  const packed = new Float64Array([
    0, 0, 4, 0, 4, 4, 0, 4, 1, 1, 3, 1, 3, 3, 1, 3,
  ]);
  if (reverse) {
    const before = packed.slice();
    for (let i = 0; i < packed.length; i += 2) {
      const from = packed.length - 2 - i;
      packed.set(before.subarray(from, from + 2), i);
    }
  }
  function* contour(start: number) {
    const row = { frame, x: 0, y: 0 };
    for (let i = start; i < start + 8; i += 2) {
      Object.assign(row, at(packed[i]!, packed[i + 1]!));
      yield row;
    }
  }
  const shape = new Region(frame, [contour(0), contour(8)]);
  packed.fill(NaN);
  const local = (point: Point<F>) => {
    const { x, y } = placement.metres(point);
    return [x, y] as const;
  };
  return { shape, at, local };
}
