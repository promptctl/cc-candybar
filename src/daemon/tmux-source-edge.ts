import { OWNER_CONTEXT, type Launcher } from "../proc/launcher.js";
import type { PaneProcess } from "./pane-visibility.js";
import type { SourceEdges, SourceProof } from "./tmux-source-authority.js";
import { PROCESS_START_ENV, PS_BOUND } from "../proc/process-fingerprint.js";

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

// [LAW:parse-dont-validate] ps -t reads one controlling terminal. Both the
// terminal and the ancestry back to tmux's exact pane root must agree.
// [LAW:no-silent-failure] A listing that names no foreground is a state of
// the pane, returned with its cause; a throw from here is a defect.
export type Foreground =
  | { readonly ok: true; readonly members: readonly Member[] }
  | { readonly ok: false; readonly reason: string };
export function foregroundMembers(
  pane: PaneProcess,
  listing: string,
): Foreground {
  const lines = listing.trim().split("\n");
  if (lines.length > MAX_TTY_PROCESSES)
    return { ok: false, reason: "too many processes on the source tty" };
  const members = new Map<number, Member>();
  for (const line of lines) {
    const match =
      /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    if (!match)
      return { ok: false, reason: "invalid source tty process metadata" };
    const [, id, parent, group, foreground, tty, start] = match;
    members.set(Number(id), {
      pid: Number(id),
      parent: Number(parent),
      group: Number(group),
      foreground: Number(foreground),
      tty: `/dev/${tty}`,
      start: start!,
    });
  }
  const root = members.get(pane.pid);
  if (!root || root.tty !== pane.tty || root.foreground < 1)
    return {
      ok: false,
      reason: "source pane root has no matching foreground tty",
    };
  return {
    ok: true,
    members: [...members.values()].filter(
      (p) =>
        p.tty === pane.tty &&
        p.group === root.foreground &&
        p.foreground === root.foreground &&
        rooted(p.pid, pane.pid, members),
    ),
  };
}

export function createTmuxSourceEdges(
  launcher: Pick<Launcher, "launch">,
): SourceEdges {
  return {
    async inspect(pane, claims) {
      if (!/^\/dev\/(?:tty[a-zA-Z0-9]+|pts\/\d+)$/.test(pane.tty))
        return unknown("invalid source pane tty");
      const result = await launcher.launch({
        ...OWNER_CONTEXT,
        bin: "ps",
        args: [
          "-t",
          pane.tty.slice(5),
          "-o",
          "pid=,ppid=,pgid=,tpgid=,tty=,lstart=",
        ],
        category: "process-fingerprint",
        timeoutMs: PS_BOUND,
        envOverlay: PROCESS_START_ENV,
      });
      if (!result.ok)
        return unknown(`source tty lookup failed: ${result.reason}`);
      const foreground = foregroundMembers(pane, result.stdout);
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
