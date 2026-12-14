// [LAW:one-source-of-truth] The top-level keys the config language once read.
// The loader takes a file that still names one and reads nothing from it, and
// the published schema takes the key the same way, marked deprecated. Files in
// use still carry these (the bundled default did), and refusing one would stop
// a whole bar over a key that asks for nothing.
export const RETIRED_TOP_LEVEL_KEYS: ReadonlySet<string> = new Set([
  "editGlobals",
]);
