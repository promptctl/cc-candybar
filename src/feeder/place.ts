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
// recorded with, so a pid another process reuses is never taken for it. Only
// this build writes the place's files, and it names every process whole.
export type Named = ProcessIdentity & { readonly startTime: string };

// [LAW:types-are-the-program] Which feeder holds the place: one that relays
// it, or one that has decided to end and takes a last look at the starts
// before it does. A start that finds no feeder holding starts one.
export type LeaseState = "holding" | "ending";

// [LAW:parse-dont-validate] What a read of the lease found. A lease that
// names no feeder whole, in a state this build knows, is `malformed` with
// why, and is no holder. A read that failed throws PlaceUnreadable: it says
// nothing about the lease, so nothing may act on it.
export type LeaseRead =
  | { readonly kind: "absent" }
  | { readonly kind: "malformed"; readonly detail: string }
  | {
      readonly kind: "named";
      readonly state: LeaseState;
      readonly feeder: Named;
    };

// [LAW:types-are-the-program] A file of the place that could not be read,
// for a reason other than its absence: a read that says nothing of what the
// file holds, told apart from every other failure, since a reader may wait
// it out where it would end on a defect.
export class PlaceUnreadable extends Error {}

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

const isLeaseState = (state: unknown): state is LeaseState =>
  state === "holding" || state === "ending";

// Read as every file naming a process is (src/proc/process-record.ts), and
// stamped whole: a record with no start time is none this build wrote.
export function readLease(place: FeederPlace): LeaseRead {
  const file = leaseFile(place);
  const read = readProcessRecord(file);
  switch (read.kind) {
    case "absent":
      return read;
    case "failed":
      throw new PlaceUnreadable(`${file}: ${read.detail}`);
    case "malformed":
      return { kind: "malformed", detail: `${file}: ${read.detail}` };
    case "named": {
      const { pid, startTime } = read;
      const { state } = read.record;
      if (startTime === null)
        return {
          kind: "malformed",
          detail: `${file} names feeder ${pid} with no start time`,
        };
      return isLeaseState(state)
        ? { kind: "named", state, feeder: { pid, startTime } }
        : {
            kind: "malformed",
            detail: `${file} records a feeder state this build does not recognise (${JSON.stringify(state)})`,
          };
    }
  }
}

// [LAW:single-enforcer] The feeder a lease says holds the place, whether or
// not it still runs: that is its reader's to ask.
export const holderOf = (lease: LeaseRead): Named | null =>
  lease.kind === "named" && lease.state === "holding" ? lease.feeder : null;

// [LAW:no-ambient-temporal-coupling] Published by rename, so a reader sees
// the old lease or the whole new one. Nothing removes a lease: there is no
// unlink-if-still-mine, so a feeder gives the place up by saying it ends.
export const writeLease = (
  place: FeederPlace,
  state: LeaseState,
  feeder: Named,
): void => {
  fs.mkdirSync(place.dir, { recursive: true, mode: 0o700 });
  publishByRename(
    leaseFile(place),
    JSON.stringify({ ...feeder, state }),
    0o600,
  );
};

// [LAW:one-source-of-truth] A start or a registration is an empty file whose
// name is the process it names, whole: its pid, then its start time in
// base64url, since the start time holds spaces and colons. The name is the
// one record of the process, so there are no contents to read, tear or
// disagree with it, and forgetting one process never removes a file another
// process wrote under its pid.
const nameOf = (process: Named): string =>
  `${process.pid}-${Buffer.from(process.startTime).toString("base64url")}`;

// [LAW:parse-dont-validate] The process a name says, or null for a name this
// build never writes.
function namedBy(name: string): Named | null {
  const match = /^([1-9]\d*)-([A-Za-z0-9_-]+)$/.exec(name);
  if (match === null) return null;
  const startTime = Buffer.from(match[2]!, "base64url").toString("utf8");
  const named = { pid: Number(match[1]), startTime };
  return Number.isSafeInteger(named.pid) && nameOf(named) === name
    ? named
    : null;
}

// [LAW:types-are-the-program] The processes a directory of the place names,
// and each entry in it whose name names none.
export interface Listing {
  readonly named: readonly Named[];
  readonly strays: readonly string[];
}

function listed(dir: string): Listing {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { named: [], strays: [] };
    throw new PlaceUnreadable(`${dir}: ${(error as Error).message}`);
  }
  const named: Named[] = [];
  const strays: string[] = [];
  for (const name of names) {
    const process = namedBy(name);
    if (process === null) strays.push(path.join(dir, name));
    else named.push(process);
  }
  return { named, strays };
}

const mark = (dir: string, process: Named): void => {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dir, nameOf(process)), "", { mode: 0o600 });
};
const unmark = (dir: string, process: Named): void =>
  fs.rmSync(path.join(dir, nameOf(process)), { force: true });

// The processes the feeder was started for. A start is removed only by a
// feeder holding the place, once its process has gone.
export const readStarts = (place: FeederPlace) => listed(startsDir(place));
export const writeStart = (place: FeederPlace, process: Named): void =>
  mark(startsDir(place), process);
export const forgetStart = (place: FeederPlace, process: Named): void =>
  unmark(startsDir(place), process);

// The feeders running for the place, each by its own file, which only it
// writes and removes.
export const readFeeders = (place: FeederPlace) => listed(feedersDir(place));
export const register = (place: FeederPlace, feeder: Named): void =>
  mark(feedersDir(place), feeder);
export const unregister = (place: FeederPlace, feeder: Named): void =>
  unmark(feedersDir(place), feeder);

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
