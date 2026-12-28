import type { Operation } from "@promptctl/candymotion";

// [LAW:composability] Both plain points and solver readings supply this coordinate.
export const horizontal: Operation<{ readonly x: number }, number> = ({ x }) => x;
