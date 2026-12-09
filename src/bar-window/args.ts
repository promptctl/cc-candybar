import { PANE_ID } from "../daemon/pane-subscription.js";
import {
  parseSessionId,
  type SessionId,
} from "../daemon/foundations/session-id.js";
import { parseServerPid } from "../tmux-hint.js";
import type { TmuxTarget } from "./layout.js";

const USAGE =
  "usage: cc-candybar bar-window <session> <tmux-socket> <server-pid> <pane>";

export interface BarWindowArgs {
  readonly session: SessionId;
  readonly target: TmuxTarget;
}

// [LAW:locality-or-seam] The follower's argv is spelled here and read here, so
// a field added to it is one edit, not one in the host and one in the child.
export const barWindowArgv = (
  session: string,
  { socket, server, pane }: TmuxTarget,
): string[] => [session, socket, String(server), pane];

// [LAW:parse-dont-validate] The one reading of the follower's argv. What it
// returns identifies the session, server process and source pane.
export function parseBarWindowArgv(argv: readonly string[]): BarWindowArgs {
  const [session, socket, serverText, pane] = argv;
  const id = parseSessionId(session);
  const server = parseServerPid(serverText ?? "");
  if (
    argv.length !== 4 ||
    !id.ok ||
    !socket ||
    server === null ||
    !pane ||
    !PANE_ID.test(pane)
  )
    throw new Error(USAGE);
  return {
    session: id.id,
    target: { socket, server, pane },
  };
}
