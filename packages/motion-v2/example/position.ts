import "@promptctl/candymotion";
import type { Operation } from "@promptctl/candymotion";

// [LAW:composability] The same operation accepts plain points and solver readings.
export const horizontal: Operation<{ x: number }, number> = (position) =>
  position.x;

if (horizontal({ x: 3 }) !== 3) throw Error("position");
