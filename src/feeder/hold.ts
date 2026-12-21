// The life of a feeder candybar ships: it delivers while it holds its lease
// and while there is something to deliver, and it ends itself otherwise, so
// a machine where no session of its agent runs has no feeder at all.
//
// [LAW:single-enforcer] "One feeder delivers" is enforced here alone: before
// each pass the feeder reads its lease, and ends once the lease names another
// process. Every start publishes its own lease (src/feeder/start.ts), so the
// newest feeder wins and the one it replaced ends before its next pass. Two
// feeders overlap by at most the one pass the older one had begun. Nothing
// removes a lease: POSIX has no unlink-if-still-mine, so a removal could take
// a newer feeder's lease (src/daemon/socket-lease.ts says the same of the
// daemon's).

import fs from "node:fs";
import path from "node:path";

import { watchedFiles } from "../daemon/host-bundle.js";
import { makeBinaryWatch } from "../daemon/binary-watch.js";
import { PROTOCOL_VERSION } from "../daemon/foundations/protocol.js";
import {
  readLease,
  writeLease,
  type LeaseRead,
  type LeaseRecord,
} from "../daemon/socket-lease.js";
import type { World } from "../host.js";
import { readOwnStartTime, sameProcess } from "../proc/process-fingerprint.js";
import type { DaemonLogger } from "../utils/logger.js";
import { DaemonLog } from "../daemon/log.js";
import { feederPlace, type FeederPlace } from "./place.js";

const POLL_MS = 1_000;
// How often the feeder asks whether the bundle it runs from has changed, as
// the daemon asks.
const BUNDLE_WATCH_MS = 60_000;

// One look at the agent's sessions: delivers each live one, and says how
// many are live.
export type FeederPass = () => Promise<number>;

export interface FeederHold {
  readonly world: World;
  readonly place: FeederPlace;
  // The bundle this feeder runs from, which its lease names.
  readonly bundle: string;
  // This process's start time, which its lease names it by.
  readonly startTime: string;
  readonly pass: FeederPass;
  readonly log: DaemonLogger;
}

const holderOf = (lease: LeaseRead): string =>
  lease.kind === "owned"
    ? `the feeder ${lease.pid}`
    : lease.kind === "absent"
      ? "nothing (its lease is gone)"
      : `an unreadable lease (${lease.detail})`;

// [LAW:no-ambient-temporal-coupling] An agent process a start was asked for
// keeps the feeder alive until that process ends, which covers a session
// whose log does not exist yet (Muse writes none while it waits at its trust
// prompt). A request whose process has ended is removed.
function waitingAgents(world: World, requests: string): number {
  let names: string[];
  try {
    names = fs.readdirSync(requests);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
  return names.filter((name) => {
    if (world.probe.alive(Number(name))) return true;
    fs.rmSync(path.join(requests, name), { force: true });
    return false;
  }).length;
}

// Holds the feeder's place and runs its passes until it ends; resolves with
// why it ended.
export function holdFeeder(hold: FeederHold): Promise<string> {
  const { world, place, pass, log } = hold;
  const own: LeaseRecord = {
    pid: process.pid,
    startTime: hold.startTime,
    version: PROTOCOL_VERSION,
    binPath: hold.bundle,
  };
  return new Promise((resolve) => {
    fs.mkdirSync(path.dirname(place.lease), { recursive: true });
    const unwritten = writeLease(place.lease, own);
    if (unwritten !== null) {
      resolve(`its lease could not be written: ${unwritten}`);
      return;
    }
    log("info", `feeder ${own.pid} holds the lease, running ${hold.bundle}`);
    let ended = false;
    const end = (why: string): void => {
      if (ended) return;
      ended = true;
      stopPolling();
      watch.close();
      resolve(why);
    };
    // [LAW:one-source-of-truth] The bundle's own watch, as the daemon's: a
    // feeder running code an install has replaced ends, and the next start
    // runs the new code.
    const watch = makeBinaryWatch({
      clock: world.clock,
      targets: watchedFiles(world.host, hold.bundle, undefined),
      intervalMs: BUNDLE_WATCH_MS,
      stat: fs.statSync,
      exit: () => end("the bundle it runs from changed"),
      log,
    });
    let passing = false;
    const step = async (): Promise<void> => {
      if (passing || ended) return; // a slow pass finishes before the next
      passing = true;
      try {
        const lease = readLease(place.lease);
        if (lease.kind !== "owned" || sameProcess(lease, own) !== "same") {
          end(`its lease names ${holderOf(lease)}`);
          return;
        }
        const live = await pass();
        const waiting = waitingAgents(world, place.requests);
        if (live === 0 && waiting === 0)
          end("no session is live and no agent it was started for runs");
      } catch (error) {
        // [LAW:no-silent-failure] A detached feeder's stderr reaches no one,
        // so what ends it is said where its log is.
        end(
          `a pass threw: ${error instanceof Error ? error.stack : String(error)}`,
        );
      } finally {
        passing = false;
      }
    };
    const stopPolling = world.clock.every("feeder pass", POLL_MS, step);
    watch.arm();
    world.clock.detach("feeder pass", step);
  });
}

// [LAW:locality-or-seam] A shipped feeder's process: its place by its
// subcommand, its log in that place (rotated as the daemon's is, since a
// detached feeder's own streams reach no one), and its hold over the pass
// `passOf` builds with that log. Resolves with why it ended, once that is
// written.
export async function runFeeder(
  world: World,
  command: string,
  bundle: string,
  passOf: (log: DaemonLogger) => FeederPass,
): Promise<string> {
  const place = feederPlace(world.host, command);
  fs.mkdirSync(path.dirname(place.log), { recursive: true });
  const feederLog = new DaemonLog(place.log, world.clock);
  const why = await holdFeeder({
    world,
    place,
    bundle,
    startTime: await readOwnStartTime(process.pid, world.probe.startTime),
    pass: passOf(feederLog.log),
    log: feederLog.log,
  });
  feederLog.log("info", `feeder ${process.pid} ends: ${why}`);
  await feederLog.drained();
  return why;
}
