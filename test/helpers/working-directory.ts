import type { WorkingDirectory } from "../../src/dsl/render";

// A test's place with no checkout root, for a config that joins no
// `{ checkout }` path: one statement of that choice, so a field the place
// gains is added here.
export const withoutCheckout = (cwd: string): WorkingDirectory => ({
  cwd,
  checkout: null,
});
