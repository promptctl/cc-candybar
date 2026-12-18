import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import path from "node:path";
import type { DaemonLogger } from "../utils/logger.js";
import { parseSessionId, type SessionId } from "./foundations/session-id.js";

const MAX_RECORD_BYTES = 64 * 1024;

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
