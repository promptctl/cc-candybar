import { when } from "mobx";
import type { What } from "../../scripts/lib/until";
import { untilTestEnds } from "./test-end";

// Re-evaluate a source fact when one of the cells it actually read changes.
export const whenObserved = (
  reached: () => boolean,
  what: What,
): Promise<void> => untilTestEnds((signal) => when(reached, { signal }), what);
