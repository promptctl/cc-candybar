import { Region, type Point, type Face } from "@promptctl/candymotion";

export const sheet = Symbol("material");
export const at = (x: number, y: number): Point<typeof sheet> => ({
  frame: sheet,
  x,
  y,
});
export const front: Face<typeof sheet> = {
  representation: sheet,
  domain: "face",
  id: Symbol("face"),
};
export const mark = (x: number, y: number) => ({
  face: front,
  local: at(x, y),
});
const square = (a: number, b: number) => [
  at(a, a),
  at(b, a),
  at(b, b),
  at(a, b),
];
export const plate = new Region(sheet, [square(0, 4), square(1, 3)]);
