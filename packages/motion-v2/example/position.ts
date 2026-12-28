import "@promptctl/candymotion";
import { horizontal } from "./horizontal.js";

if (horizontal({ x: 3 }) !== 3) throw Error("position");
const point = {
  x: -1,
  get y(): never {
    throw Error("unrelated coordinate read");
  },
};
if (horizontal(point) !== -1) throw Error("horizontal coordinate");

// @ts-expect-error Length alone cannot locate a body along the x axis.
const missingPosition: Parameters<typeof horizontal>[0] = { length: 3 };
