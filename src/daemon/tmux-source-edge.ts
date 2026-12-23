import { OWNER_CONTEXT, type Launcher } from "../proc/launcher.js";
import type { PaneProcess } from "./pane-visibility.js";
import type {
  SourceClaim,
  SourceEdges,
  SourceProof,
} from "./tmux-source-authority.js";
import { KeyedSerialQueue } from "../utils/keyed-serial-queue.js";
import type { Kernel, TerminalProcess as Member } from "../proc/kernel.js";
import { firstAncestor } from "../proc/ancestry.js";
import {
  PS_BOUND,
  systemProbe,
  type ProcessProbe,
} from "../proc/process-fingerprint.js";
import { sleep } from "../time.js";

const MAX_TTY_PROCESSES = 128;
const unknown = (reason: string): SourceProof => ({ kind: "unknown", reason });

interface Unread {
  readonly ok: false;
  readonly reason: string;
}

// Where a process descends from, whatever its terminal.
type ParentOf = ProcessProbe["parentOf"];

type Processes =
  | {
      readonly ok: true;
      readonly terminals: Map<string, Map<number, Member>>;
      readonly parentOf: ParentOf;
    }
  | Unread;

// [LAW:parse-dont-validate] Partition once, so a pane's foreground is read off
// its tty alone: a process on another tty cannot join it or count towards its
// process limit. Ancestry crosses terminals, and the listing holds every
// process, so a pid it lacks has ended.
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
    parentOf: async (pid) => {
      const parent = parents.get(pid);
      return parent === undefined
        ? { kind: "gone" }
        : { kind: "parent", pid: parent };
    },
  };
}

// The processes on a pane's tty, those of them in its foreground (in the
// tty's foreground group, descended from the pane's root through the tty),
// and where any process descends from: from the same listing on the ps path,
// and read live after the tty's rows on the kernel's.
export type Foreground =
  | {
      readonly ok: true;
      readonly onTty: ReadonlySet<number>;
      readonly foreground: ReadonlySet<number>;
      readonly parentOf: ParentOf;
    }
  | Unread;
export async function foregroundMembers(
  pane: PaneProcess,
  listing: Processes,
): Promise<Foreground> {
  if (!listing.ok) return listing;
  return foregroundOn(pane, listing.terminals.get(pane.tty), listing.parentOf);
}

async function foregroundOn(
  pane: PaneProcess,
  members: ReadonlyMap<number, Member> | undefined,
  parentOf: ParentOf,
): Promise<Foreground> {
  if (members && members.size > MAX_TTY_PROCESSES)
    return { ok: false, reason: "too many processes on the source tty" };
  const root = members?.get(pane.pid);
  if (!members || !root || root.foreground < 1)
    return {
      ok: false,
      reason: "source pane root has no matching foreground tty",
    };
  // A parent off the tty cannot join the pane's foreground: the walk from a
  // member stops at the pane's root or at the first pid off the tty, so it
  // reads parents of the tty's own rows alone.
  const ofRow: ParentOf = async (pid) => ({
    kind: "parent",
    pid: members.get(pid)!.parent,
  });
  const inGroup = [...members.values()].filter(
    (p) => p.group === root.foreground && p.foreground === root.foreground,
  );
  const descent = await Promise.all(
    inGroup.map((p) =>
      firstAncestor(p.pid, (at) => at === pane.pid || !members.has(at), ofRow),
    ),
  );
  return {
    ok: true,
    onTty: new Set(members.keys()),
    foreground: new Set(
      inGroup
        .filter((_, i) => {
          const walk = descent[i]!;
          return walk.kind === "found" && walk.pid === pane.pid;
        })
        .map((p) => p.pid),
    ),
    parentOf,
  };
}

// Whether a claimed process stands in a pane, and through which of the
// pane's foreground processes; or why it does not; or that nobody can tell.
type Standing =
  | { readonly kind: "stands"; readonly through: number }
  | { readonly kind: "not" | "unread"; readonly why: string };

// [LAW:one-source-of-truth] A process stands in a pane when the first
// process of its ancestry on the pane's tty is in the pane's foreground: the
// process itself, or a pty wrapper that shows it from a terminal of its own.
// A suspended or background job on the pane's tty is that first process
// itself, outside the foreground, so it stands nowhere.
async function standing(
  pane: Extract<Foreground, { ok: true }>,
  pid: number,
): Promise<Standing> {
  const walk = await firstAncestor(
    pid,
    (at) => pane.onTty.has(at),
    pane.parentOf,
  );
  switch (walk.kind) {
    case "found":
      return pane.foreground.has(walk.pid)
        ? { kind: "stands", through: walk.pid }
        : {
            kind: "not",
            why: `process ${walk.pid} on the pane's tty is outside its foreground`,
          };
    case "elsewhere":
    case "gone":
      return { kind: "not", why: walk.why };
    case "unread":
      return { kind: "unread", why: walk.why };
  }
}

export function createTmuxSourceEdges(
  launcher: Pick<Launcher, "launch" | "clock">,
  kernel?: Pick<Kernel, "terminal" | "terminals"> &
    Pick<ProcessProbe, "parentOf">,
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
        parentOf: kernel.parentOf,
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
        kernel.parentOf,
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
      const read = await Promise.all(
        claims.map(async (claim) => ({
          claim,
          standing: await standing(foreground, claim.pid),
        })),
      );
      const stand: Array<SourceClaim & { through: number }> = [];
      const not: string[] = [];
      for (const { claim, standing } of read)
        switch (standing.kind) {
          case "stands":
            stand.push({ ...claim, through: standing.through });
            break;
          case "not":
            not.push(`${claim.pid}: ${standing.why}`);
            break;
          // [LAW:no-silent-failure] A claim nobody can place might stand,
          // so the pane's owner cannot be told while it is unread.
          case "unread":
            return unknown(
              `cannot tell whether process ${claim.pid} stands in the source pane: ${standing.why}`,
            );
        }
      if (stand.length > 1)
        return unknown("ambiguous reported processes in the source pane");
      if (stand.length === 1) return { kind: "confirmed", ...stand[0]! };
      // [LAW:nothing-unseen] Why each claim stands nowhere, so the log tells
      // an exited agent from a background job.
      return unknown(
        `no reported process in the source pane foreground (${not.join("; ")})`,
      );
    },
  };
}

// [LAW:single-enforcer] The edges the machine runs: its kernel's terminal
// readers and the process probe's parent read where it has a kernel reader,
// and the ps listing for both where it does not.
export const machineSourceEdges = (
  launcher: Pick<Launcher, "launch" | "clock">,
  kernel: Kernel | undefined,
): SourceEdges =>
  createTmuxSourceEdges(
    launcher,
    kernel && { ...kernel, parentOf: systemProbe(launcher, kernel).parentOf },
  );
