// The life of a feeder candybar ships: it delivers while it holds its lease
// and while a process it was started for runs, and it ends itself otherwise,
// so a machine where no process of its agent runs has no feeder at all.
//
// [LAW:single-enforcer] "One feeder delivers" is enforced here alone: before
// each pass the feeder reads its lease, and ends once the lease names another
// process. Each feeder writes its own lease as it starts, so the one that
// started last holds it and the one it replaced ends before its next pass.
// Two feeders overlap by at most the one pass the older one had begun.
// Nothing removes a lease: POSIX has no unlink-if-still-mine, so a removal
// could take a newer feeder's lease (src/daemon/socket-lease.ts says the same
// of the daemon's).

import fs from "node:fs";

import { BUNDLE_WATCH_MS, makeBinaryWatch } from "../daemon/binary-watch.js";
import { PROTOCOL_VERSION } from "../daemon/foundations/protocol.js";
import { DaemonLog } from "../daemon/log.js";
import { feederPaths, type FeederPaths } from "../daemon/paths.js";
import {
  leaseNames,
  readLease,
  writeLease,
  type LeaseRead,
  type LeaseRecord,
} from "../daemon/socket-lease.js";
import {
  readHostBundle,
  watchedFiles,
  whyUnusable,
} from "../daemon/host-bundle.js";
import type { World } from "../host.js";
import {
  liveness,
  readOwnStartTime,
  type ProcessIdentity,
} from "../proc/process-fingerprint.js";
import type { DaemonLogger } from "../utils/logger.js";
import { spawnFeeder, type StartOutcome } from "./start.js";
import { forgetStart, makeFeederDirs, readStarts } from "./starts.js";
import type {
  FeederDelivery,
  FeederPass,
  FeederStart,
  ShippedFeeder,
} from "./types.js";

const POLL_MS = 1_000;

// [LAW:types-are-the-program] Why a feeder ended: in its course (another
// feeder took over, nothing is left to deliver), or because something
// failed, which its exit says.
export interface FeederEnd {
  readonly failed: boolean;
  readonly why: string;
}

export interface FeederHold {
  readonly world: World;
  readonly paths: FeederPaths;
  readonly self: ProcessIdentity & { readonly startTime: string };
  // The bundle this feeder runs from, which its lease names.
  readonly bundle: string;
  readonly pass: FeederPass;
  // Starts the feeder from the installed bundle, once the one this feeder
  // runs from has changed.
  readonly handOver: () => StartOutcome;
  readonly log: DaemonLogger;
}

const holderOf = (lease: LeaseRead): string =>
  lease.kind === "owned"
    ? `the feeder ${lease.pid}`
    : lease.kind === "absent"
      ? "nothing (its lease is gone)"
      : `an unreadable lease (${lease.detail})`;

// Holds the feeder's lease and runs its passes until it ends; resolves with
// why it ended.
export function holdFeeder(hold: FeederHold): Promise<FeederEnd> {
  const { world, paths, pass, log } = hold;
  const own: LeaseRecord = {
    ...hold.self,
    version: PROTOCOL_VERSION,
    binPath: hold.bundle,
  };
  // Each start whose process was told by its start time from a later one
  // with its pid, by the record's pid and start time. A pid is given again
  // only once its process has ended, so after that one look `kill(pid, 0)`
  // answers each pass, with no `ps` per pass.
  const confirmed = new Set<string>();
  // Each unreadable record said, so it is said once.
  const unreadableSaid = new Set<string>();
  // [LAW:no-ambient-temporal-coupling] The processes the feeder was started
  // for that still run. A start's process keeps the feeder alive until it
  // ends, which covers a session whose log does not exist yet (Muse writes
  // none while it waits at its trust prompt). A start whose process has
  // ended is forgotten.
  const running = async (): Promise<FeederStart[]> => {
    const { starts, unreadable } = readStarts(paths);
    for (const why of unreadable)
      if (!unreadableSaid.has(why)) {
        unreadableSaid.add(why);
        log(
          "warn",
          `a start record is unreadable, so it is not followed: ${why}`,
        );
      }
    const live: FeederStart[] = [];
    for (const start of starts) {
      const key = `${start.pid} ${start.startTime}`;
      const runs = confirmed.has(key)
        ? world.probe.alive(start.pid)
        : (await liveness(start.pid, start.startTime, world.probe)).live;
      if (runs) {
        confirmed.add(key);
        live.push(start);
        continue;
      }
      confirmed.delete(key);
      forgetStart(paths, start.pid);
      log("info", `process ${start.pid}, which it was started for, has ended`);
    }
    return live;
  };
  return new Promise((resolve) => {
    const unwritten = writeLease(paths.lease, own);
    if (unwritten !== null) {
      resolve({
        failed: true,
        why: `its lease could not be written: ${unwritten}`,
      });
      return;
    }
    log("info", `feeder ${own.pid} holds the lease, running ${hold.bundle}`);
    let ended = false;
    const end = (how: FeederEnd): void => {
      if (ended) return;
      ended = true;
      stopPolling();
      watch.close();
      resolve(how);
    };
    // [LAW:one-source-of-truth] The bundle's own watch, as the daemon's: a
    // feeder running code an install has replaced starts the installed one,
    // which takes its lease and every process it was started for, and ends.
    const watch = makeBinaryWatch({
      clock: world.clock,
      targets: watchedFiles(world.host, hold.bundle, undefined),
      intervalMs: BUNDLE_WATCH_MS,
      stat: fs.statSync,
      exit: () => {
        const handed = hold.handOver();
        end(
          handed.kind === "refused"
            ? {
                failed: true,
                why: `the bundle it runs from changed, and the installed one did not start: ${handed.reason}`,
              }
            : {
                failed: false,
                why: "the bundle it runs from changed, so it started the installed one",
              },
        );
      },
      log,
    });
    let passing = false;
    const step = async (): Promise<void> => {
      if (passing || ended) return; // a slow pass finishes before the next
      passing = true;
      try {
        const lease = readLease(paths.lease);
        if (lease.kind !== "owned" || !leaseNames(lease, own)) {
          end({ failed: false, why: `its lease names ${holderOf(lease)}` });
          return;
        }
        const live = await running();
        if (live.length === 0) {
          end({ failed: false, why: "no process it was started for runs" });
          return;
        }
        await pass(live);
      } catch (error) {
        // [LAW:no-silent-failure] A detached feeder's stderr reaches no one,
        // so what ends it is said where its log is.
        end({
          failed: true,
          why: `a pass threw: ${error instanceof Error ? error.stack : String(error)}`,
        });
      } finally {
        passing = false;
      }
    };
    const stopPolling = world.clock.every("feeder pass", POLL_MS, step);
    watch.arm();
    world.clock.detach("feeder pass", step);
  });
}

// [LAW:locality-or-seam] The process of the feeder an agent's definition
// ships: its lease, starts and log by its subcommand, its log rotated as the
// daemon's is (a detached feeder's own streams reach no one), and its hold
// over the pass the definition makes. Resolves with why it ended, once that
// is written.
export async function runFeeder(
  world: World,
  shipped: ShippedFeeder,
  delivery: Omit<FeederDelivery, "log">,
): Promise<FeederEnd> {
  const paths = feederPaths(world.host, shipped.command);
  makeFeederDirs(paths);
  const feederLog = new DaemonLog(paths.log, world.clock);
  const log = feederLog.log;
  let ended: FeederEnd;
  try {
    ended = await holdFeeder({
      world,
      paths,
      self: {
        pid: process.pid,
        startTime: await readOwnStartTime(process.pid, world.probe.startTime),
      },
      bundle: delivery.clientEntry,
      pass: shipped.pass(world, { ...delivery, log }),
      handOver: () => {
        const installed = readHostBundle(world.host);
        return installed.kind === "ok"
          ? spawnFeeder(world, installed.value, shipped.command)
          : { kind: "refused", reason: whyUnusable(installed) };
      },
      log,
    });
  } catch (error) {
    ended = {
      failed: true,
      why: `it could not start: ${error instanceof Error ? error.stack : String(error)}`,
    };
  }
  log(
    ended.failed ? "warn" : "info",
    `feeder ${process.pid} ends: ${ended.why}`,
  );
  await feederLog.drained();
  return ended;
}
