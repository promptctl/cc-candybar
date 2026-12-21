import { OWNER_CONTEXT, type Launcher } from "../proc/launcher.js";
import type { PaneProcess } from "./pane-visibility.js";
import type { SourceEdges, SourceProof } from "./tmux-source-authority.js";
import { PROCESS_START_ENV, PS_BOUND } from "../proc/process-fingerprint.js";
import { sleep } from "../time.js";

interface Member {
  readonly pid: number;
  readonly parent: number;
  readonly group: number;
  readonly foreground: number;
  readonly tty: string;
  readonly start: string;
}

const MAX_TTY_PROCESSES = 128;
const unknown = (reason: string): SourceProof => ({ kind: "unknown", reason });

function rooted(
  pid: number,
  root: number,
  members: ReadonlyMap<number, Member>,
): boolean {
  const seen = new Set<number>();
  while (!seen.has(pid)) {
    if (pid === root) return true;
    seen.add(pid);
    const member = members.get(pid);
    if (!member) return false;
    pid = member.parent;
  }
  return false;
}

interface Unread {
  readonly ok: false;
  readonly reason: string;
}
type Processes =
  | { readonly ok: true; readonly terminals: Map<string, Map<number, Member>> }
  | Unread;

// [LAW:parse-dont-validate] Partition once, so a parent on another tty
// cannot complete this pane's ancestry or count towards its process limit.
export function processesByTty(listing: string): Processes {
  const terminals = new Map<string, Map<number, Member>>();
  for (const line of listing.trim().split("\n")) {
    const match =
      /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    if (!match)
      return { ok: false, reason: "invalid source tty process metadata" };
    const [, id, parent, group, foreground, tty, start] = match;
    const path = `/dev/${tty}`;
    let members = terminals.get(path);
    if (!members) {
      members = new Map();
      terminals.set(path, members);
    }
    members.set(Number(id), {
      pid: Number(id),
      parent: Number(parent),
      group: Number(group),
      foreground: Number(foreground),
      tty: path,
      start: start!,
    });
  }
  return { ok: true, terminals };
}

export type Foreground =
  | { readonly ok: true; readonly members: readonly Member[] }
  | Unread;
export function foregroundMembers(
  pane: PaneProcess,
  listing: Processes,
): Foreground {
  if (!listing.ok) return listing;
  const members = listing.terminals.get(pane.tty);
  if (members && members.size > MAX_TTY_PROCESSES)
    return { ok: false, reason: "too many processes on the source tty" };
  const root = members?.get(pane.pid);
  if (!members || !root || root.foreground < 1)
    return {
      ok: false,
      reason: "source pane root has no matching foreground tty",
    };
  return {
    ok: true,
    members: [...members.values()].filter(
      (p) =>
        p.group === root.foreground &&
        p.foreground === root.foreground &&
        rooted(p.pid, pane.pid, members),
    ),
  };
}

export function createTmuxSourceEdges(
  launcher: Pick<Launcher, "launch" | "clock">,
): SourceEdges {
  // [LAW:no-ambient-temporal-coupling] Collect nearby reports for one
  // fresh read. Seal the group before spawning. A later verification
  // must never use a process snapshot started before it was requested.
  let pending: Promise<Processes> | undefined;
  async function read(): Promise<Processes> {
    await sleep(launcher.clock, "collect pane foreground checks", 75);
    pending = undefined;
    // A vanished tty makes ps -t reject the whole list on macOS.
    const result = await launcher.launch({
      ...OWNER_CONTEXT,
      bin: "ps",
      args: ["-A", "-o", "pid=,ppid=,pgid=,tpgid=,tty=,lstart="],
      category: "process-fingerprint",
      timeoutMs: PS_BOUND,
      envOverlay: PROCESS_START_ENV,
    });
    return result.ok
      ? processesByTty(result.stdout)
      : { ok: false, reason: `source tty lookup failed: ${result.reason}` };
  }
  return {
    async inspect(pane, claims) {
      if (!/^\/dev\/(?:tty[a-zA-Z0-9]+|pts\/\d+)$/.test(pane.tty))
        return unknown("invalid source pane tty");
      pending ??= read();
      const foreground = foregroundMembers(pane, await pending);
      if (!foreground.ok) return unknown(foreground.reason);
      const table = new Map(foreground.members.map((p) => [p.pid, p]));
      // [LAW:one-source-of-truth] The one bar, for every agent: the agent
      // process a claim names confirms its session by standing in the
      // pane's foreground. No record outranks it and no agent is held to
      // a stronger proof.
      const byPid = claims.filter((c) => table.has(c.pid));
      if (byPid.length === 1) return { kind: "confirmed", sid: byPid[0]!.sid };
      if (byPid.length > 1)
        return unknown("ambiguous reported processes in the source pane");
      return unknown("no reported process in the source pane foreground");
    },
  };
}
