import type {
  RestorationStanding,
  RewriteRecovery,
} from "../../src/daemon/file-rewrites";

// The recovery of a batch nobody retries for: a restoration that fails is
// said by the batch's own outcome, kept nowhere, and guards no file.
export const NO_RECOVERY: Pick<RewriteRecovery, "holds" | "remember"> = {
  holds: () => false,
  remember: () => {},
};

// The bar of a rig that draws none: a restoration left standing there would
// be the rig's bug, said.
export const NO_BAR = ({ file, unrestored }: RestorationStanding): void => {
  throw new Error(
    `a restoration's standing no bar holds: ${file}: ${unrestored?.message ?? "restored"}`,
  );
};
