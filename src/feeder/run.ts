// The two commands of a shipped feeder: `feed`, the start a launch or an
// agent's hook makes, and the feeder itself, run detached by a start.

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { agentOf, REGISTERED_AGENTS } from "../agents/registry.js";
import type { ShippedFeeder, ShippedFeederCommand } from "../agents/types.js";
import { readHostBundle } from "../daemon/host-bundle.js";
import { sanitizePid } from "../daemon/foundations/protocol.js";
import type { World } from "../host.js";
import { readOwnStartTime } from "../proc/process-fingerprint.js";
import { holdPlace, type FeederRun, type HoldEnd } from "./hold.js";
import { appendFeederLog } from "./log.js";
import { feederPlace, readRecord, type FeederPlace } from "./place.js";
import { spawnFeeder, startFeeder, type StartWorld } from "./start.js";

export const FEED_USAGE =
  "usage: cc-candybar feed <agent> --for <pid> --data-dir <absolute directory>";

// [LAW:one-source-of-truth] The feeder a command runs, as the definition
// that declares it states it.
export function shippedFeederOf(command: ShippedFeederCommand): ShippedFeeder {
  for (const agent of REGISTERED_AGENTS)
    if (
      agent.client.kind === "feeder" &&
      agent.client.shipped?.command === command
    )
      return agent.client.shipped;
  throw new Error(`no registered agent declares the feeder ${command}`);
}

// The shipped feeder an agent's definition declares, or why it has none.
function shippedOf(id: string): ShippedFeeder | string {
  const agent = agentOf(id);
  return agent.client.kind === "feeder" && agent.client.shipped !== null
    ? agent.client.shipped
    : `${id} has no feeder candybar ships`;
}

// [LAW:parse-dont-validate] `feed`'s words: an agent with a shipped feeder,
// the process the start is for, and the agent's data directory, absolute.
export function feedWords(args: readonly string[]):
  | {
      readonly feeder: ShippedFeeder;
      readonly pid: number;
      readonly dataDir: string;
    }
  | { readonly problem: string } {
  const [id, ...rest] = args;
  const flags = new Map<string, string>();
  for (let i = 0; i < rest.length; i += 2) {
    const [flag, value] = [rest[i]!, rest[i + 1]];
    if ((flag !== "--for" && flag !== "--data-dir") || value === undefined)
      return { problem: FEED_USAGE };
    flags.set(flag, value);
  }
  const pid = sanitizePid(Number(flags.get("--for")));
  const dataDir = flags.get("--data-dir");
  if (id === undefined || pid === undefined || dataDir === undefined)
    return { problem: FEED_USAGE };
  if (!path.isAbsolute(dataDir))
    return { problem: `--data-dir is not absolute: ${dataDir}` };
  const feeder = shippedOf(id);
  return typeof feeder === "string"
    ? { problem: feeder }
    : { feeder, pid, dataDir };
}

// The start a world makes: the process's own interpreter, home and launcher.
export const startWorldOf = (world: World): StartWorld => ({
  host: world.host,
  probe: world.probe,
  launcher: world.launcher,
  clock: world.clock,
  node: process.execPath,
});

// `cc-candybar feed`: 0 once a feeder holds or was started for the place, 1
// when the start was refused, 2 for words it cannot read.
export async function runFeed(
  args: readonly string[],
  world: World,
): Promise<number> {
  const words = feedWords(args);
  if ("problem" in words) {
    process.stderr.write(`cc-candybar feed: ${words.problem}\n`);
    return 2;
  }
  const outcome = await startFeeder(
    startWorldOf(world),
    words.feeder,
    words.pid,
    words.dataDir,
  );
  if (outcome.kind !== "refused") return 0;
  process.stderr.write(`cc-candybar feed: ${outcome.reason}\n`);
  return 1;
}

// What a feeder process knows of the bundle it runs from: the file and its
// identity when it started, so an install that replaces it, or repoints the
// install's record, is seen.
function bundleWatch(world: World, bundle: string): () => boolean {
  const identity = (): string => {
    const stat = fs.statSync(bundle, { throwIfNoEntry: false });
    return stat === undefined ? "gone" : `${stat.ino}:${stat.mtimeMs}`;
  };
  const started = identity();
  return () => {
    const recorded = readHostBundle(world.host);
    return (
      identity() !== started ||
      recorded.kind !== "ok" ||
      recorded.value !== bundle
    );
  };
}

// The feeder process: holds its place and relays what `runOf` relays until
// its life ends, and exits 1 only for a failure. Its whole life is said in
// its place's log, since its stderr goes nowhere.
export async function runFeeder(
  world: World,
  command: ShippedFeederCommand,
  args: readonly string[],
  bundle: string,
  dataDir: string,
  runOf: (place: FeederPlace, log: (line: string) => void) => FeederRun,
): Promise<number> {
  const feeder = shippedFeederOf(command);
  const place = feederPlace(feeder.placeOf(dataDir));
  const log = (line: string): void =>
    appendFeederLog(place, world.clock.now(), `[${process.pid}] ${line}`);
  let end: HoldEnd;
  try {
    const self = {
      pid: process.pid,
      startTime: await readOwnStartTime(process.pid, world.probe.startTime),
    };
    log(`started for ${dataDir} from ${bundle} (${args.join(" ")})`);
    end = await holdPlace(
      {
        probe: world.probe,
        clock: world.clock,
        self,
        bundleChanged: bundleWatch(world, bundle),
        handOver: () => {
          const record = readRecord(place);
          return record.kind === "ok"
            ? spawnFeeder(startWorldOf(world), feeder, record.value, dataDir)
            : {
                kind: "refused",
                reason:
                  record.kind === "failed"
                    ? record.reason
                    : `${place.record} is missing`,
              };
        },
        log,
      },
      place,
      runOf(place, log),
    );
  } catch (error) {
    end = { kind: "failed", reason: (error as Error).stack ?? String(error) };
  }
  log(`ended: ${end.kind === "failed" ? `failed: ${end.reason}` : end.kind}`);
  return end.kind === "failed" ? 1 : 0;
}

// [LAW:parse-dont-validate] A feeder's one argument, its agent's data
// directory, absolute: a start names it, never a person.
export function feederDataDir(args: readonly string[]): string {
  const { values } = parseArgs({
    args: [...args],
    options: { "data-dir": { type: "string" } },
    strict: true,
  });
  const dataDir = values["data-dir"];
  if (dataDir === undefined || !path.isAbsolute(dataDir))
    throw new Error(
      `a feeder takes --data-dir <absolute directory>: got ${JSON.stringify(dataDir)}`,
    );
  return dataDir;
}
