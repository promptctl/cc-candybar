// The two commands of a shipped feeder: `feed`, the start a launch or an
// agent's hook makes, and the feeder itself, run detached by a start.

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { agentOf } from "../agents/registry.js";
import type { ShippedFeeder } from "../agents/types.js";
import { mtimeOf, stampMoved } from "../daemon/binary-watch.js";
import { watchedFiles } from "../daemon/host-bundle.js";
import { sanitizePid } from "../daemon/foundations/protocol.js";
import type { World } from "../host.js";
import type { DaemonLogger } from "../utils/logger.js";
import { readOwnStartTime } from "../proc/process-fingerprint.js";
import { holdPlace, type FeederRun, type HoldEnd } from "./hold.js";
import { appendFeederLog } from "./log.js";
import { feederPlace, readRecord, type FeederPlace } from "./place.js";
import {
  spawnFeeder,
  startFeeder,
  type StartWorld,
  type Told,
} from "./start.js";
import {
  describeFailure,
  requestOutcome,
  type RoundTripBudgets,
} from "../daemon/client-transport.js";
import type { Host } from "../host.js";
import type { Timekeeper } from "../time.js";

export const FEED_USAGE =
  "usage: cc-candybar feed <agent> --for <pid> --place <the agent's plugin data directory>";

// The shipped feeder an agent's definition declares, or why it has none.
function shippedOf(id: string): ShippedFeeder | string {
  const agent = agentOf(id);
  return agent.client.kind === "feeder" && agent.client.shipped !== null
    ? agent.client.shipped
    : `${id} has no feeder candybar ships`;
}

// [LAW:parse-dont-validate] `feed`'s words: an agent with a shipped feeder,
// the process the start is for, and the place the agent gave the feeder's
// plugin, whose data directory is read through the definition's own inverse
// of its place.
export function feedWords(args: readonly string[]):
  | {
      readonly feeder: ShippedFeeder;
      readonly pid: number;
      readonly dataDir: string;
    }
  | { readonly problem: string } {
  let parsed: ReturnType<typeof parseFeedArgs>;
  try {
    parsed = parseFeedArgs(args);
  } catch (error) {
    return { problem: `${(error as Error).message}\n${FEED_USAGE}` };
  }
  const { values, positionals } = parsed;
  const [id, ...extra] = positionals;
  const pid = sanitizePid(Number(values.for));
  const place = values.place;
  if (id === undefined || extra.length > 0 || pid === undefined || !place)
    return { problem: FEED_USAGE };
  const feeder = shippedOf(id);
  if (typeof feeder === "string") return { problem: feeder };
  const dataDir = feeder.dataDirOfPlace(place);
  return dataDir === null
    ? { problem: `--place ${place} is no place of ${id}'s feeder` }
    : { feeder, pid, dataDir };
}

const parseFeedArgs = (args: readonly string[]) =>
  parseArgs({
    args: [...args],
    options: { for: { type: "string" }, place: { type: "string" } },
    allowPositionals: true,
    strict: true,
  });

// A start's telling waits as long as an operator's command does
// (client-stats.ts): a hook holds its agent's session start while it waits,
// and a daemon that is busy past this reads the refusals at its next telling
// or its next start.
const TELL_BUDGETS: RoundTripBudgets = { connectMs: 200, budgetMs: 500 };

// [LAW:effects-at-boundaries] The one telling of a start to a daemon: any
// answer it is glad of means it read the refusals again. It starts no daemon,
// since the next one to serve reads them anyway.
const tellDaemon =
  (clock: Timekeeper) =>
  async (daemon: Host): Promise<Told> => {
    const outcome = await requestOutcome(
      { host: daemon, clock },
      () => ({ kind: "feeder-start" }),
      TELL_BUDGETS,
      () => true,
    );
    return outcome.kind === "ok"
      ? { kind: "told" }
      : { kind: "untold", reason: describeFailure(outcome) };
  };

// The start a world makes: the process's own interpreter, home and launcher.
export const startWorldOf = (world: World): StartWorld => ({
  host: world.host,
  probe: world.probe,
  launcher: world.launcher,
  clock: world.clock,
  node: process.execPath,
  tell: tellDaemon(world.clock),
});

// `cc-candybar feed`: 0 once a feeder holds or was started for the place, 1
// when the start was refused, 2 for words it cannot read.
export async function runFeed(
  args: readonly string[],
  world: StartWorld,
): Promise<number> {
  const words = feedWords(args);
  if ("problem" in words) {
    process.stderr.write(`cc-candybar feed: ${words.problem}\n`);
    return 2;
  }
  const outcome = await startFeeder(
    world,
    words.feeder,
    words.pid,
    words.dataDir,
  );
  if (outcome.kind !== "refused") return 0;
  process.stderr.write(`cc-candybar feed: ${outcome.reason}\n`);
  return 1;
}

// [LAW:one-source-of-truth] The installed bundle's stamp when it is no longer
// the one this feeder started from, else null: the files the daemon ends a
// host on, judged by the daemon's own rule (host-bundle.ts, binary-watch.ts).
// A stat that fails moves nothing, and the daemon watching the same files
// says it.
function bundleWatch(world: World, bundle: string): () => string | null {
  const targets = watchedFiles(world.host, bundle, undefined);
  const stamps = () => targets.map((target) => mtimeOf(target, fs.statSync));
  const started = stamps();
  return () => {
    const now = stamps();
    return now.some((stamp, i) => stampMoved(started[i]!, stamp))
      ? JSON.stringify(now)
      : null;
  };
}

// The feeder process: holds its place and relays what `runOf` relays until
// its life ends, and exits 1 only for a failure. Its whole life is said in
// its place's log, since its stderr goes nowhere.
export async function runFeeder(
  world: World,
  feeder: ShippedFeeder,
  args: readonly string[],
  bundle: string,
  dataDir: string,
  runOf: (place: FeederPlace, log: DaemonLogger) => FeederRun,
): Promise<number> {
  const place = feederPlace(feeder.placeOf(dataDir));
  const log: DaemonLogger = (level, line) =>
    appendFeederLog(
      place,
      world.clock.now(),
      level,
      `[${process.pid}] ${line}`,
    );
  let end: HoldEnd;
  try {
    const self = {
      pid: process.pid,
      startTime: await readOwnStartTime(process.pid, world.probe.startTime),
    };
    log("info", `started for ${dataDir} from ${bundle} (${args.join(" ")})`);
    end = await holdPlace(
      {
        probe: world.probe,
        clock: world.clock,
        self,
        bundleChange: bundleWatch(world, bundle),
        handOver: () => {
          const record = readRecord(place, dataDir);
          return record.kind === "ok"
            ? spawnFeeder(startWorldOf(world), feeder, record.value, dataDir)
            : { kind: "refused", reason: record.reason };
        },
        log,
      },
      place,
      runOf(place, log),
    );
  } catch (error) {
    end = { kind: "failed", reason: (error as Error).stack ?? String(error) };
  }
  log(
    end.kind === "failed" ? "error" : "info",
    `ended: ${end.kind === "failed" ? `failed: ${end.reason}` : end.kind}`,
  );
  return end.kind === "failed" ? 1 : 0;
}

// [LAW:parse-dont-validate] A feeder's one argument, its agent's data
// directory, absolute: a start names it (feederArgs), never a person. Its
// log is in the place that directory names, so words it cannot read have no
// log to go to and are the process's own to say, as `feed`'s are.
export function feederWords(
  args: readonly string[],
): { readonly dataDir: string } | { readonly problem: string } {
  let dataDir: string | undefined;
  try {
    ({
      values: { "data-dir": dataDir },
    } = parseArgs({
      args: [...args],
      options: { "data-dir": { type: "string" } },
      strict: true,
    }));
  } catch (error) {
    return { problem: (error as Error).message };
  }
  return dataDir !== undefined && path.isAbsolute(dataDir)
    ? { dataDir }
    : {
        problem: `a feeder takes --data-dir <absolute directory>: got ${JSON.stringify(dataDir)}`,
      };
}
