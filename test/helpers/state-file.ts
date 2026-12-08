// Fixture setup can publish a state document without a click. Use the
// host's actual plan and transaction so it is written as a click writes it.
import type { Planned } from "../../src/daemon/state-file";
import { writeRevisions } from "../../src/daemon/file-rewrites";

export function writeStatePlan<T>({ setAside, rewrite, value }: Planned<T>): T {
  const written = writeRevisions({
    setAside,
    rewrites: rewrite === null ? [] : [rewrite],
  });
  if (written.kind !== "ok") throw written.error;
  return value;
}
