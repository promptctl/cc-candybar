// What the latest start of each shipped feeder's place came to when it was
// refused, as files in the daemon's state directory: a start that is refused
// writes its place's file, and one that holds or starts a feeder removes it.
// The daemon reads them when it starts serving and whenever a start tells it
// to, and each one stands on every bar. It polls the files it shows, so a
// file removed by hand clears its row within the poll's period.
//
// [LAW:one-source-of-truth] The file is the refusal. A refusal said only to
// a running daemon would be lost to a daemon that starts later, or restarts
// while it stands, and a Muse start is said once, at its session's start.
// The start writes the file before it tells the daemon, so the daemon reads
// what the latest start left whatever order the tellings arrive in.
//
// [LAW:effects-at-boundaries] This module is the files and nothing else: a
// start (src/feeder/start.ts) decides what to write, the daemon what to show.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { publishByRename } from "../utils/atomic-write.js";
import { readTextIfPresent } from "../utils/regular-text.js";
import type { FeederRefusedWarning } from "./foundations/feeder-refused.js";

// [LAW:types-are-the-program] A refused start: the feeder's command, its
// place's directory, and why, in full.
export interface FeederRefusal {
  readonly feeder: string;
  readonly place: string;
  readonly reason: string;
}

// [LAW:parse-dont-validate] What one file of the directory holds: a refusal,
// or why it cannot be read as one, which stands in its place rather than
// vanishing.
export type RefusalRead =
  | {
      readonly kind: "refusal";
      readonly file: string;
      readonly refusal: FeederRefusal;
    }
  | {
      readonly kind: "unreadable";
      readonly file: string;
      readonly reason: string;
    };

// One file per place: named by its directory's digest, since a path holds
// separators no file name can.
export const refusalFile = (dir: string, place: string): string =>
  path.join(
    dir,
    `${createHash("sha256").update(place).digest("hex").slice(0, 32)}.json`,
  );

// Where a start can leave its outcome. A daemon reads the state directory of
// whichever shell spawned it, which no starter can ask. The starter names the
// one install's record gives (`daemon`), which is the environment its feeder
// delivers in, and its own.
export interface RefusalDirs {
  readonly daemon: string;
  readonly starter: string;
}

// [LAW:single-enforcer] What a start leaves for its place: its refusal, in
// the daemon's directory, or nothing once a feeder holds or was started, in
// either. A refusal left in the starter's own directory before install
// recorded the place is cleared by the first start that succeeds there.
// Throws what the disk refuses.
export function leaveRefusal(
  dirs: RefusalDirs,
  place: string,
  refusal: FeederRefusal | null,
): void {
  if (refusal === null) {
    for (const dir of [dirs.daemon, dirs.starter])
      fs.rmSync(refusalFile(dir, place), { force: true });
    return;
  }
  const file = refusalFile(dirs.daemon, place);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  publishByRename(file, `${JSON.stringify(refusal, null, 2)}\n`, 0o600);
}

// Every refusal the directory holds, in file order. A directory that is not
// there holds none.
// [LAW:no-silent-failure] One that cannot be listed may hold any number, so
// it stands as one unreadable entry of its own.
export function readRefusals(dir: string): readonly RefusalRead[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? []
      : [{ kind: "unreadable", file: dir, reason: (error as Error).message }];
  }
  return names
    .filter((name) => name.endsWith(".json"))
    .sort()
    .flatMap((name): RefusalRead[] => {
      const file = path.join(dir, name);
      const read = refusalOf(file);
      // A file removed between the listing and its read is a refusal a
      // start cleared meanwhile.
      return read === null ? [] : [read];
    });
}

function refusalOf(file: string): RefusalRead | null {
  let text: string | null;
  try {
    text = readTextIfPresent(file);
  } catch (error) {
    return { kind: "unreadable", file, reason: (error as Error).message };
  }
  if (text === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return { kind: "unreadable", file, reason: (error as Error).message };
  }
  const { feeder, place, reason } = (value ?? {}) as Record<string, unknown>;
  return typeof feeder === "string" &&
    typeof place === "string" &&
    typeof reason === "string"
    ? { kind: "refusal", file, refusal: { feeder, place, reason } }
    : {
        kind: "unreadable",
        file,
        reason: "it names no feeder, place and reason",
      };
}

// [LAW:single-enforcer] The words a refusal stands on a bar in: what was
// refused and why, what it costs, and how it clears.
export function refusalWarning(read: RefusalRead): FeederRefusedWarning {
  const message =
    read.kind === "refusal"
      ? `The ${read.refusal.feeder} feeder for ${read.refusal.place} could not start, so the sessions it was started for draw no bar: ${read.refusal.reason}\n` +
        `This clears when a start for that place next succeeds, or once ${read.file} is deleted.`
      : `A feeder's refusal at ${read.file} cannot be read: ${read.reason}\n` +
        `Delete it to clear this. The next refused start writes it again.`;
  return { kind: "feeder-refused", file: read.file, message };
}
