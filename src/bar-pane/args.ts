import { INSTANCE } from "../daemon/pane-subscription.js";
import { PANE_ID } from "../tmux-hint.js";
import { parseServerPid, type TmuxHint } from "../tmux-hint.js";

const USAGE =
  "usage: cc-candybar bar-pane <source pane> <server pid> <managed instance>";

export interface BarPaneArgs {
  readonly pane: string;
  readonly server: number;
  readonly instance: string;
}

// [LAW:locality-or-seam] The bar pane's argv is spelled here and read here, so
// a field added to it is one edit, not one in the host and one in the child.
export const barPaneArgv = (
  { pane, server }: Pick<TmuxHint, "pane" | "server">,
  instance: string,
): string[] => [pane, String(server), instance];

// [LAW:parse-dont-validate] The host names the source's server: the pane is
// split on it, so it is also the server of this pane's own tmux calls.
export function parseBarPaneArgv(argv: readonly string[]): BarPaneArgs {
  const [pane, serverText, instance] = argv;
  const server = parseServerPid(serverText ?? "");
  if (
    argv.length !== 3 ||
    !pane ||
    !PANE_ID.test(pane) ||
    server === null ||
    !instance ||
    !INSTANCE.test(instance)
  )
    throw new Error(USAGE);
  return { pane, server, instance };
}
