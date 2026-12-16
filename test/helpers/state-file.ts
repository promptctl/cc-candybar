// Fixture setup can publish a state document without a click. Use the
// host's actual plan and transaction so it is written as a click writes it.
import type { Planned } from "../../src/daemon/state-file";
import {
  writeConfigFile,
  writeRevisions,
} from "../../src/daemon/file-rewrites";
import { FILES_ONLY } from "./file-rewrites";

export function writeStatePlan<T>({ value, write }: Planned<T>): T {
  const written = writeRevisions(
    { rewrites: [], state: write, ...FILES_ONLY },
    writeConfigFile,
  );
  if (written.kind !== "ok") throw written.error;
  return value;
}
