import {
  NO_FINISH,
  RewriteRecovery,
  writeConfigFile,
  type RestorationStanding,
  type Revisions,
} from "../../src/daemon/file-rewrites";
import { nothing } from "../../src/utils/nothing";
import { readTextIfPresent } from "../../src/utils/regular-text";

// The recovery of a batch nobody retries for: a restoration that fails is
// said by the batch's own outcome, kept nowhere, and guards no file.
export const NO_RECOVERY: Pick<RewriteRecovery, "holds" | "remember"> = {
  holds: () => false,
  remember: nothing,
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

// The bar of a rig that draws none: a restoration's standing told there is
// shown to nobody. The batch's own outcome still says the failure.
export const NO_BAR: (standing: RestorationStanding) => void = nothing;

// A rig's recovery over `stateDir`, beside a bar nobody draws. A rig has no
// start, so its journal is read as a host reads its own when the rig first
// uses the recovery: one that never lands or clicks opens no file, as the
// unit tier requires. A journal there that does not read is the rig's bug,
// said.
export function recoveryOver(
  stateDir: string,
): Pick<RewriteRecovery, "holds" | "recover" | "remember"> {
  let read: RewriteRecovery | null = null;
  const recovery = (): RewriteRecovery => {
    if (read !== null) return read;
    read = new RewriteRecovery(stateDir, writeConfigFile, NO_BAR);
    const [refused] = read.load();
    if (refused !== undefined)
      throw new Error(`this rig's recovery did not read: ${refused.file}`);
    return read;
  };
  return {
    holds: (file) => recovery().holds(file),
    recover: () => recovery().recover(),
    remember: (restoration, error) => recovery().remember(restoration, error),
  };
}
