import {
  NO_FINISH,
  type RestorationStanding,
  type Revisions,
  type RewriteRecovery,
} from "../../src/daemon/file-rewrites";
import { readTextIfPresent } from "../../src/utils/regular-text";

// The recovery of a batch nobody retries for: a restoration that fails is
// said by the batch's own outcome, kept nowhere, and guards no file.
export const NO_RECOVERY: Pick<RewriteRecovery, "holds" | "remember"> = {
  holds: () => false,
  remember: () => {},
};

// What a batch a test publishes by itself hands in beside its files: nothing
// lands after them, no restoration is kept, and a file is read where it is.
export const FILES_ONLY: Pick<Revisions, "finish" | "recovery" | "read"> = {
  finish: NO_FINISH,
  recovery: NO_RECOVERY,
  read: readTextIfPresent,
};

// The home of a landing whose rig states none: a rebased landing's chain
// loads against a path that names nothing.
export const NO_HOME = "/nonexistent/this-rig-has-no-home";

// The bar of a rig that draws none: a restoration left standing there would
// be the rig's bug, said.
export const NO_BAR = ({ file, unrestored }: RestorationStanding): void => {
  throw new Error(
    `a restoration's standing no bar holds: ${file}: ${unrestored?.message ?? "restored"}`,
  );
};
