// Fixture setup can publish a state document without a click. Use the
// host's actual plan and transaction so it is written as a click writes it.
import type { Planned } from "../../src/daemon/state-file";
import { writeRevisions } from "../../src/daemon/file-rewrites";

export function writeStatePlan<T>({ value, write }: Planned<T>): T {
  const written = writeRevisions({ rewrites: [], state: write });
  if (written.kind !== "ok") throw written.error;
  return value;
}
