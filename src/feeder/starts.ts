// The record of each start of a feeder: one file per agent process, named by
// its pid, holding the facts that start saw (src/feeder/types.ts). A start
// writes it before the feeder starts, so the feeder that takes the lease
// finds the process it was started for; the feeder forgets it once that
// process has ended.

import fs from "node:fs";
import path from "node:path";

import { ensureOwnedPrivateDir, type FeederPaths } from "../daemon/paths.js";
import { sameProcess } from "../proc/process-fingerprint.js";
import { publishByRename } from "../utils/atomic-write.js";
import type { FeederStart } from "./types.js";

// [LAW:single-enforcer] The socket's private directory is certified by the
// enforcer every path under it goes through, then the feeder's own is made.
export function makeFeederDirs(paths: FeederPaths): void {
  ensureOwnedPrivateDir(paths.parent);
  fs.mkdirSync(paths.starts, { recursive: true });
}

const fileOf = (paths: FeederPaths, pid: number): string =>
  path.join(paths.starts, String(pid));

// [LAW:parse-dont-validate] A record's text as the start it says, or why it
// is not one.
function parseStart(
  name: string,
  text: string,
): FeederStart | { readonly unreadable: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { unreadable: `${name}: ${(error as Error).message}` };
  }
  const r = raw as Partial<Record<keyof FeederStart, unknown>>;
  const nullableString = (v: unknown) => v === null || typeof v === "string";
  if (
    typeof raw !== "object" ||
    raw === null ||
    String(r.pid) !== name ||
    !Number.isSafeInteger(r.pid) ||
    (r.pid as number) <= 0 ||
    !nullableString(r.startTime) ||
    typeof r.dataDir !== "string" ||
    !nullableString(r.config)
  )
    return { unreadable: `${name}: not a start record: ${text.slice(0, 200)}` };
  return raw as FeederStart;
}

// [LAW:one-source-of-truth] The first start for a process holds its facts: a
// launch records the person's own, and the hook that process runs later
// records only what an environment of the agent's choosing could see. A
// record of an earlier process that had the same pid is replaced.
export function recordStart(paths: FeederPaths, start: FeederStart): void {
  const file = fileOf(paths, start.pid);
  let held: string | undefined;
  try {
    held = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (held !== undefined) {
    const was = parseStart(String(start.pid), held);
    if (!("unreadable" in was) && sameProcess(was, start) !== "different")
      return;
  }
  publishByRename(file, `${JSON.stringify(start)}\n`);
}

export interface StartsRead {
  readonly starts: readonly FeederStart[];
  // Each entry that is no start record, and why.
  readonly unreadable: readonly string[];
}

export function readStarts(paths: FeederPaths): StartsRead {
  let names: string[];
  try {
    names = fs.readdirSync(paths.starts);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { starts: [], unreadable: [] };
    throw error;
  }
  const starts: FeederStart[] = [];
  const unreadable: string[] = [];
  for (const name of names) {
    // A record is named by its pid; a write in flight (published by rename)
    // and anything else in the directory is no record.
    if (!/^[1-9][0-9]*$/.test(name)) continue;
    let text: string;
    try {
      text = fs.readFileSync(path.join(paths.starts, name), "utf8");
    } catch (error) {
      // Forgotten since it was listed.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    const read = parseStart(name, text);
    if ("unreadable" in read) unreadable.push(read.unreadable);
    else starts.push(read);
  }
  return { starts, unreadable };
}

export function forgetStart(paths: FeederPaths, pid: number): void {
  fs.rmSync(fileOf(paths, pid), { force: true });
}
