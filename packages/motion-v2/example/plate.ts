import { Region, type Point, type Face } from "@promptctl/candymotion";

export function hollowPlate<S extends symbol>(frame: S) {
  const at = (x: number, y: number): Point<S> => ({ frame, x, y });
  const front: Face<S> = {
    representation: frame,
    domain: "face",
    id: Symbol("front"),
  };
  const mark = (x: number, y: number) => ({ face: front, local: at(x, y) });
  const square = (a: number, b: number) => [
    at(a, a),
    at(b, a),
    at(b, b),
    at(a, b),
  ];
  const plate = new Region(frame, [square(0, 4), square(1, 3)]);
  return { plate, front, at, mark };
}

export const sheet = Symbol("material");
export const { plate, front, at, mark } = hollowPlate(sheet);
