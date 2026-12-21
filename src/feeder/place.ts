// A shipped feeder's place: the directory its agent gives candybar's plugin
// inside the agent's data directory, which every starter of the feeder knows
// from the directory the agent runs under. It holds install's record of the
// environment the feeder runs in, the processes it was started for, the
// feeders running for it, the lease that says which of them holds it, its
// log, and the transcripts it writes.
//
// [LAW:effects-at-boundaries] This module is the place's files and nothing
// else: what they mean to a start and to a feeder's life is start.ts and
// hold.ts.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { SHELL_BASE_ENV } from "../config/shell-env.js";
import type { Environment } from "../daemon/foundations/session-env.js";
import type { ProcessIdentity } from "../proc/process-fingerprint.js";
import { readProcessRecord } from "../proc/process-record.js";
import { publishByRename } from "../utils/atomic-write.js";
import type { Asked } from "../utils/outcome.js";
import { readTextIfPresent } from "../utils/regular-text.js";

// [LAW:one-source-of-truth] The variables of install's environment the
// record keeps: the machine-user variables every program candybar runs is
// given (src/config/shell-env.ts), and the daemon's socket when install ran
// against an isolated one. Nothing a session sets, so a feeder relaying many
// sessions carries none of theirs.
export const RECORDED_VARIABLES: readonly string[] = [
  ...SHELL_BASE_ENV,
  "CC_CANDYBAR_SOCKET",
];

// The environment install records for a feeder: each recorded variable its
// own environment sets, non-empty.
export function recordedEnvironment(
  env: Readonly<Record<string, string | undefined>>,
): Environment {
  return Object.fromEntries(
    RECORDED_VARIABLES.flatMap((name) => {
      const value = env[name];
      return value === undefined || value === "" ? [] : [[name, value]];
    }),
  );
}

// A process the place names: its pid and the kernel start time it was
// recorded with, so a pid another process reuses is never taken for it.
// Every file this place writes names one; a read of one may find a record
// without a start time, which sameProcess finds incomparable.
export type Named = ProcessIdentity & { readonly startTime: string };

// [LAW:types-are-the-program] Which feeder holds the place: one that relays
// it, or one that has decided to end and takes a last look at the starts
// before it does. A start that finds no feeder holding starts one.
export type LeaseState = "holding" | "ending";

export type LeaseRead =
  | { readonly kind: "absent" }
  | { readonly kind: "unreadable"; readonly detail: string }
  | {
      readonly kind: "named";
      readonly state: LeaseState;
      readonly feeder: ProcessIdentity;
    };

export interface FeederPlace {
  readonly dir: string;
  readonly record: string;
  readonly log: string;
  readonly transcripts: string;
}

export const feederPlace = (dir: string): FeederPlace => ({
  dir,
  record: path.join(dir, "install.json"),
  log: path.join(dir, "feeder.log"),
  transcripts: path.join(dir, "transcripts"),
});

const startsDir = (place: FeederPlace) => path.join(place.dir, "starts");
const feedersDir = (place: FeederPlace) => path.join(place.dir, "feeders");
const leaseFile = (place: FeederPlace) => path.join(place.dir, "lease.json");

const publish = (file: string, value: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  publishByRename(file, JSON.stringify(value), 0o600);
};

const isLeaseState = (state: unknown): state is LeaseState =>
  state === "holding" || state === "ending";

// [LAW:no-silent-failure] Read as every file naming a process is
// (src/proc/process-record.ts); a lease that names one in no state this
// build knows is `unreadable` with why.
export function readLease(place: FeederPlace): LeaseRead {
  const read = readProcessRecord(leaseFile(place));
  if (read.kind !== "named") return read;
  const { state } = read.record;
  return isLeaseState(state)
    ? {
        kind: "named",
        state,
        feeder: { pid: read.pid, startTime: read.startTime },
      }
    : {
        kind: "unreadable",
        detail: `${leaseFile(place)} names a feeder in no state this build knows (${JSON.stringify(state)})`,
      };
}

// [LAW:no-ambient-temporal-coupling] Published by rename, so a reader sees
// the old lease or the whole new one. Nothing removes a lease: there is no
// unlink-if-still-mine, so a feeder gives the place up by saying it ends.
export const writeLease = (
  place: FeederPlace,
  state: LeaseState,
  feeder: Named,
): void => publish(leaseFile(place), { ...feeder, state });

// A file under a place directory that names no process: its path, the pid
// its name gives, and why it names none.
export interface Unreadable {
  readonly file: string;
  readonly pid: number | null;
  readonly detail: string;
}

// [LAW:one-source-of-truth] A file's name starts with the pid it was written
// for, so a file whose contents name nothing still says whose it was.
const pidOfName = (name: string): number | null => {
  const pid = Number(/^(\d+)/.exec(name)?.[1]);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
};

// Each process a file under `dir` names, and each file that names none.
function namedIn(dir: string): {
  readonly named: readonly ProcessIdentity[];
  readonly unreadable: readonly Unreadable[];
} {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { named: [], unreadable: [] };
    throw error;
  }
  const named: ProcessIdentity[] = [];
  const unreadable: Unreadable[] = [];
  for (const name of names.filter((n) => n.endsWith(".json"))) {
    const file = path.join(dir, name);
    const read = readProcessRecord(file);
    if (read.kind === "named")
      named.push({ pid: read.pid, startTime: read.startTime });
    // A file removed since it was listed names nothing and is no failure.
    else if (read.kind === "unreadable")
      unreadable.push({ file, pid: pidOfName(name), detail: read.detail });
  }
  return { named, unreadable };
}

// [LAW:one-source-of-truth] A start's file is named by its process's whole
// identity, so a feeder forgetting one process's start can never remove the
// start of another that took its pid. The start time is hashed because it
// holds spaces and colons.
const startFile = (place: FeederPlace, process: ProcessIdentity): string =>
  path.join(
    startsDir(place),
    `${process.pid}-${createHash("sha256")
      .update(process.startTime ?? "")
      .digest("hex")
      .slice(0, 16)}.json`,
  );

// The processes the feeder was started for.
export const readStarts = (place: FeederPlace) => namedIn(startsDir(place));
export const writeStart = (place: FeederPlace, process: Named): void =>
  publish(startFile(place, process), process);
// A start file is removed only by a feeder holding the place: once its
// process has gone, or a file that names no process.
export const forgetStart = (
  place: FeederPlace,
  process: ProcessIdentity,
): void => fs.rmSync(startFile(place, process), { force: true });
export const forgetUnreadable = (file: Unreadable): void =>
  fs.rmSync(file.file, { force: true });

// The feeders running for the place, each by its own file, which only it
// writes and removes.
export const readFeeders = (place: FeederPlace) => namedIn(feedersDir(place));
export const register = (place: FeederPlace, feeder: Named): void =>
  publish(path.join(feedersDir(place), `${feeder.pid}.json`), feeder);
export const unregister = (place: FeederPlace, feeder: Named): void =>
  fs.rmSync(path.join(feedersDir(place), `${feeder.pid}.json`), {
    force: true,
  });

// [LAW:one-source-of-truth] Install's record as its file holds it: the
// environment every feeder of the place runs in. Install writes it, in its
// own transaction.
export const recordText = (env: Environment): string =>
  `${JSON.stringify({ env }, null, 2)}\n`;

// [LAW:parse-dont-validate] The environment install recorded, or why there
// is none to run a feeder in. `dataDir` is the agent's data directory the
// place was found from, named in the refusal: install writes the record for
// the data directory its own environment names, which may not be this one.
export function readRecord(
  place: FeederPlace,
  dataDir: string,
): Asked<Environment> {
  let text: string | null;
  try {
    text = readTextIfPresent(place.record);
  } catch (error) {
    return { kind: "failed", reason: (error as Error).message };
  }
  if (text === null)
    return {
      kind: "failed",
      reason: `${place.record} is missing: \`cc-candybar install\` writes it for the agent's data directory its own environment names, and this start is for ${dataDir}`,
    };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return {
      kind: "failed",
      reason: `${place.record}: ${(error as Error).message}`,
    };
  }
  const env = (value as { env?: unknown } | null)?.env;
  return typeof env === "object" &&
    env !== null &&
    !Array.isArray(env) &&
    Object.values(env).every((v) => typeof v === "string")
    ? { kind: "ok", value: env as Environment }
    : { kind: "failed", reason: `${place.record} holds no environment` };
}
