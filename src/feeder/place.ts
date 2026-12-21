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
import { publishByRename } from "../utils/atomic-write.js";
import { failed, ok, type Outcome } from "../utils/outcome.js";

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

// A process the place names: its pid and its kernel start time, so a pid
// another process reuses is never taken for it.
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
      readonly feeder: Named;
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
const named = (dir: string, pid: number) => path.join(dir, `${pid}.json`);

const publish = (file: string, value: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  publishByRename(file, JSON.stringify(value), 0o600);
};

// [LAW:parse-dont-validate] A file's process, or why it names none.
function parseNamed(value: unknown): Named | null {
  const record = value as { pid?: unknown; startTime?: unknown } | null;
  const pid = record?.pid;
  const startTime = record?.startTime;
  return typeof pid === "number" &&
    Number.isInteger(pid) &&
    pid > 0 &&
    typeof startTime === "string"
    ? { pid, startTime }
    : null;
}

// A file's text, absent when there is no file; any other failure throws.
function readIfPresent(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

// [LAW:no-silent-failure] Every way the lease can fail to say a feeder is
// `unreadable` with its reason; only no file at all is `absent`.
export function readLease(place: FeederPlace): LeaseRead {
  let text: string | null;
  try {
    text = readIfPresent(leaseFile(place));
  } catch (error) {
    return { kind: "unreadable", detail: (error as Error).message };
  }
  if (text === null) return { kind: "absent" };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return { kind: "unreadable", detail: (error as Error).message };
  }
  const feeder = parseNamed(value);
  const state = (value as { state?: unknown }).state;
  return feeder !== null && (state === "holding" || state === "ending")
    ? { kind: "named", state, feeder }
    : { kind: "unreadable", detail: `${leaseFile(place)} names no feeder` };
}

// [LAW:no-ambient-temporal-coupling] Published by rename, so a reader sees
// the old lease or the whole new one. Nothing removes a lease: there is no
// unlink-if-still-mine, so a feeder gives the place up by saying it ends.
export const writeLease = (
  place: FeederPlace,
  state: LeaseState,
  feeder: Named,
): void => publish(leaseFile(place), { ...feeder, state });

// Each process a file under `dir` names; a file that names none is skipped
// and said.
function namedIn(dir: string): {
  readonly named: readonly Named[];
  readonly unreadable: readonly string[];
} {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { named: [], unreadable: [] };
    throw error;
  }
  const read = names
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      const file = path.join(dir, name);
      try {
        const text = readIfPresent(file);
        return text === null ? null : (parseNamed(JSON.parse(text)) ?? file);
      } catch {
        return file;
      }
    });
  return {
    named: read.filter((r): r is Named => r !== null && typeof r !== "string"),
    unreadable: read.filter((r): r is string => typeof r === "string"),
  };
}

// The processes the feeder was started for.
export const readStarts = (place: FeederPlace) => namedIn(startsDir(place));
export const writeStart = (place: FeederPlace, process: Named): void =>
  publish(named(startsDir(place), process.pid), process);
// A start file is removed only by a feeder holding the place, once its
// process has gone; a start of a new process under the pid writes it again.
export const forgetStart = (place: FeederPlace, pid: number): void =>
  fs.rmSync(named(startsDir(place), pid), { force: true });

// The feeders running for the place, each by its own file, which only it
// writes and removes.
export const readFeeders = (place: FeederPlace) => namedIn(feedersDir(place));
export const register = (place: FeederPlace, feeder: Named): void =>
  publish(named(feedersDir(place), feeder.pid), feeder);
export const unregister = (place: FeederPlace, feeder: Named): void =>
  fs.rmSync(named(feedersDir(place), feeder.pid), { force: true });

// [LAW:one-source-of-truth] Install's record as its file holds it: the
// environment every feeder of the place runs in.
export const recordText = (env: Environment): string =>
  `${JSON.stringify({ env }, null, 2)}\n`;

export function writeRecord(place: FeederPlace, env: Environment): void {
  fs.mkdirSync(place.dir, { recursive: true, mode: 0o700 });
  publishByRename(place.record, recordText(env), 0o600);
}

// [LAW:parse-dont-validate] The environment install recorded, or why there
// is none to run a feeder in.
export function readRecord(place: FeederPlace): Outcome<Environment> {
  let text: string | null;
  try {
    text = readIfPresent(place.record);
  } catch (error) {
    return failed((error as Error).message, "read");
  }
  if (text === null)
    return failed(
      `${place.record} is missing: run \`cc-candybar install\``,
      "read",
    );
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return failed(`${place.record}: ${(error as Error).message}`, "parse");
  }
  const env = (value as { env?: unknown } | null)?.env;
  return typeof env === "object" &&
    env !== null &&
    !Array.isArray(env) &&
    Object.values(env).every((v) => typeof v === "string")
    ? ok(env as Environment)
    : failed(`${place.record} holds no environment`, "parse");
}
