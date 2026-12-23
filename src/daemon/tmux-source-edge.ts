import { OWNER_CONTEXT, type Launcher } from "../proc/launcher.js";
import type { PaneProcess } from "./pane-visibility.js";
import type { SourceEdges, SourceProof } from "./tmux-source-authority.js";
import { KeyedSerialQueue } from "../utils/keyed-serial-queue.js";
import type { Kernel, TerminalProcess as Member } from "../proc/kernel.js";
import { PS_BOUND } from "../proc/process-fingerprint.js";
import { sleep } from "../time.js";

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

// Where a process descends from, whatever its terminal: its parent, or null
// for a process that is gone, which stands in no pane.
type ParentOf = (pid: number) => Promise<number | null>;

type Processes =
  | {
      readonly ok: true;
      readonly terminals: Map<string, Map<number, Member>>;
      readonly parentOf: ParentOf;
    }
  | Unread;

// [LAW:parse-dont-validate] Partition once, so a pane's foreground is read off
// its tty alone: a parent on another tty cannot complete this pane's ancestry
// or count towards its process limit.
export function processesByTty(listing: string): Processes {
  const terminals = new Map<string, Map<number, Member>>();
  const parents = new Map<number, number>();
  for (const line of listing.trim().split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(\S+)\s*$/.exec(line);
    if (!match)
      return { ok: false, reason: "invalid source tty process metadata" };
    const [, id, parent, group, foreground, tty] = match;
    const path = `/dev/${tty}`;
    let members = terminals.get(path);
    if (!members) {
      members = new Map();
      terminals.set(path, members);
    }
    parents.set(Number(id), Number(parent));
    members.set(Number(id), {
      pid: Number(id),
      parent: Number(parent),
      group: Number(group),
      foreground: Number(foreground),
    });
  }
  return {
    ok: true,
    terminals,
    parentOf: async (pid) => parents.get(pid) ?? null,
  };
}

// The processes on a pane's tty, those of them that stand in its foreground
// (in the tty's foreground group, descended from the pane's root), and where
// any process descends from.
export type Foreground =
  | {
      readonly ok: true;
      readonly onTty: ReadonlyMap<number, Member>;
      readonly members: readonly Member[];
      readonly parentOf: ParentOf;
    }
  | Unread;
export function foregroundMembers(
  pane: PaneProcess,
  listing: Processes,
): Foreground {
  if (!listing.ok) return listing;
  return foregroundOn(pane, listing.terminals.get(pane.tty), listing.parentOf);
}

function foregroundOn(
  pane: PaneProcess,
  members: ReadonlyMap<number, Member> | undefined,
  parentOf: ParentOf,
): Foreground {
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
    onTty: members,
    members: [...members.values()].filter(
      (p) =>
        p.group === root.foreground &&
        p.foreground === root.foreground &&
        rooted(p.pid, pane.pid, members),
    ),
    parentOf,
  };
}

// [LAW:one-source-of-truth] A process stands in a pane when the first
// process of its ancestry on the pane's tty is in the pane's foreground: the
// process itself, or a pty wrapper that shows it from a terminal of its own.
// A suspended or background job on the pane's tty is that first process
// itself, outside the foreground, so it stands nowhere.
async function standsIn(
  pane: Extract<Foreground, { ok: true }>,
  pid: number,
): Promise<boolean> {
  const foreground = new Set(pane.members.map((m) => m.pid));
  const seen = new Set<number>();
  for (
    let at: number | null = pid;
    at !== null && at > 1 && !seen.has(at);
    at = await pane.parentOf(at)
  ) {
    if (pane.onTty.has(at)) return foreground.has(at);
    seen.add(at);
  }
  return false;
}

// A process the kernel cannot read is one that is gone.
const kernelParent =
  (info: Kernel["info"]): ParentOf =>
  async (pid) => {
    try {
      return (await info(pid)).parent;
    } catch {
      return null;
    }
  };

export function createTmuxSourceEdges(
  launcher: Pick<Launcher, "launch" | "clock">,
  kernel?: Pick<Kernel, "info" | "terminal" | "terminals">,
): SourceEdges {
  // [LAW:no-ambient-temporal-coupling] For whole-table readers,
  // collect requests until the 75 ms window and the previous scan both
  // end. A group seals before launch, so no later check inherits old data.
  const scans = new KeyedSerialQueue(
    launcher.clock.detach,
    () => "foreground scan",
  );
  let pending: Promise<Processes> | undefined;
  let ttys = new Set<string>();
  async function read(): Promise<Processes> {
    await sleep(launcher.clock, "collect pane foreground checks", 75);
    return scans.run("foreground", scan);
  }
  async function scan(): Promise<Processes> {
    pending = undefined;
    const requested = ttys;
    ttys = new Set();
    if (kernel?.terminals)
      return {
        ok: true,
        terminals: await kernel.terminals(requested),
        parentOf: kernelParent(kernel.info),
      };
    const result = await launcher.launch({
      ...OWNER_CONTEXT,
      bin: "ps",
      args: ["-A", "-o", "pid=,ppid=,pgid=,tpgid=,tty="],
      category: "process-fingerprint",
      timeoutMs: PS_BOUND,
    });
    return result.ok
      ? processesByTty(result.stdout)
      : { ok: false, reason: `source tty lookup failed: ${result.reason}` };
  }
  async function foregroundOf(pane: PaneProcess): Promise<Foreground> {
    try {
      if (!kernel?.terminal) {
        ttys.add(pane.tty);
        pending ??= read();
        return foregroundMembers(pane, await pending);
      }
      const rows = kernel.terminal(pane.tty, MAX_TTY_PROCESSES + 1);
      return foregroundOn(
        pane,
        new Map(rows.map((row) => [row.pid, row])),
        kernelParent(kernel.info),
      );
    } catch (error) {
      return {
        ok: false,
        reason: `source tty lookup failed: ${String(error)}`,
      };
    }
  }
  return {
    async inspect(pane, claims) {
      if (!/^\/dev\/(?:tty[a-zA-Z0-9]+|pts\/\d+)$/.test(pane.tty))
        return unknown("invalid source pane tty");
      const foreground = await foregroundOf(pane);
      if (!foreground.ok) return unknown(foreground.reason);
      // [LAW:one-source-of-truth] The one bar, for every agent: the agent
      // process a claim names confirms its session by standing in the
      // pane's foreground. No record outranks it and no agent is held to
      // a stronger proof.
      const standing = await Promise.all(
        claims.map((c) => standsIn(foreground, c.pid)),
      );
      const byPid = claims.filter((_, i) => standing[i]);
      if (byPid.length === 1) return { kind: "confirmed", sid: byPid[0]!.sid };
      if (byPid.length > 1)
        return unknown("ambiguous reported processes in the source pane");
      return unknown("no reported process in the source pane foreground");
    },
  };
}
