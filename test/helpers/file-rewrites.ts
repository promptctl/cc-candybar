import type { RewriteRecovery } from "../../src/daemon/file-rewrites";

// The recovery of a batch nobody retries for: a restoration that fails is
// said by the batch's own outcome, kept nowhere, and guards no file.
export const NO_RECOVERY: Pick<RewriteRecovery, "holds" | "remember"> = {
  holds: () => false,
  remember: () => {},
};
