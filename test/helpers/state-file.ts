// Fixture setup can publish a state document without a click. Use the
// host's actual plan and transaction so it is written as a click writes it.
import type { Planned } from "../../src/daemon/state-file";
import {
  NO_FINISH,
  writeConfigFile,
  writeRevisions,
} from "../../src/daemon/file-rewrites";
import { NO_RECOVERY } from "./file-rewrites";

export function writeStatePlan<T>({ value, write }: Planned<T>): T {
  const written = writeRevisions(
    { rewrites: [], state: write, finish: NO_FINISH, recovery: NO_RECOVERY },
    writeConfigFile,
  );
  if (written.kind !== "ok") throw written.error;
  return value;
}
