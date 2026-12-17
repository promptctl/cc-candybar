import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import path from "node:path";
import { OWNER_CONTEXT, type Launcher } from "../proc/launcher.js";
import type { DaemonLogger } from "../utils/logger.js";
import { parseSessionId, type SessionId } from "./foundations/session-id.js";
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
const MAX_RECORD_BYTES = 64 * 1024;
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
export function foregroundMembers(
  pane: PaneProcess,
  listing: string,
): Member[] {
  const lines = listing.trim().split("\n");
  if (lines.length > MAX_TTY_PROCESSES)
    throw new Error("too many processes on the source tty");
  const members = new Map<number, Member>();
  for (const line of lines) {
    const match =
      /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    if (!match) throw new Error("invalid source tty process metadata");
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
    throw new Error("source pane root has no matching foreground tty");
  return [...members.values()].filter(
    (p) =>
      p.tty === pane.tty &&
      p.group === root.foreground &&
      p.foreground === root.foreground &&
      rooted(p.pid, pane.pid, members),
  );
}

interface RecordFact {
  readonly sid: SessionId;
  readonly pid: number;
  readonly start: string;
  readonly domain: string;
}

// [LAW:one-source-of-truth] When the interactive Claude Code process `pid`
// started, by its own record in `recordDir`: null for a process that
// keeps none.
// [LAW:no-silent-failure] A record that is there and does not read ties the
// process to no start either, and the log says why, since a `/clear` then
// carries nothing over.
export function claudeProcessStart(
  recordDir: string,
  pid: number,
  log: DaemonLogger,
): string | null {
  const file = path.join(recordDir, `${pid}.json`);
  let fact: RecordFact | null;
  try {
    fact = record(file);
  } catch (e) {
    log(
      "warn",
      `Claude Code's record of process ${pid} did not read, so a session new to it continues none: ${e instanceof Error ? e.message : String(e)}`,
    );
    return null;
  }
  return fact !== null && fact.pid === pid ? fact.start : null;
}

// Whether the process record an agent writes for `pid`, in the directory its
// definition names (processRecordDir), names session `sid`.
export function recordNamesSession(
  recordDir: string,
  pid: number,
  sid: SessionId,
): boolean {
  const fact = record(path.join(recordDir, `${pid}.json`));
  return fact?.pid === pid && fact.sid === sid;
}

// No directory scan and no unbounded read. A missing PID file is ordinary for
// every foreground helper that is not Claude.
function record(file: string): RecordFact | null {
  let fd: number;
  try {
    fd = openSync(
      file,
      constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_RECORD_BYTES)
      throw new Error(`invalid Claude record at ${file}`);
    const buffer = Buffer.alloc(stat.size + 1);
    let size = 0;
    while (size < buffer.length) {
      const read = readSync(fd, buffer, size, buffer.length - size, null);
      if (!read) break;
      size += read;
    }
    if (size !== stat.size)
      throw new Error(`Claude record changed during read at ${file}`);
    const data = JSON.parse(buffer.toString("utf8", 0, size));
    if (data?.kind !== "interactive" || data.entrypoint !== "cli") return null;
    const sid = parseSessionId(data.sessionId);
    if (
      !sid.ok ||
      !Number.isSafeInteger(data.pid) ||
      typeof data.procStart !== "string" ||
      typeof data.pidDomain !== "string"
    )
      throw new Error(`invalid identity in Claude record at ${file}`);
    return {
      sid: sid.id,
      pid: data.pid,
      domain: data.pidDomain,
      start: data.procStart,
    };
  } finally {
    closeSync(fd);
  }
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
      const members = foregroundMembers(pane, result.stdout);
      const table = new Map(members.map((p) => [p.pid, p]));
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
