// A feeder's life over its place: it holds the place while any process it
// was started for runs, relays them pass by pass, and ends once none runs,
// another feeder takes the place, or the installed bundle changes under it.
//
// [LAW:no-ambient-temporal-coupling] Every ordering here is the place's
// state, never timing:
// - A feeder registers itself before it writes the lease, so a feeder that
//   reads the lease after can see it run.
// - A feeder runs a pass only while the lease names it holding and no other
//   registered feeder runs, so a new holder delivers nothing until an old one
//   has stood down, which it does only once its own deliveries settled.
// - A feeder stands down only for another that holds the lease and runs. One
//   whose lease says it ends gives the place to whoever takes it.
// - A feeder says it ends before its last look at the starts, and a start
//   writes its process before it reads the lease (start.ts), so of the two
//   one always sees the other.

import {
  sameLiveProcess,
  sameProcess,
  type ProcessProbe,
} from "../proc/process-fingerprint.js";
import type { Timekeeper } from "../time.js";
import type { DaemonLogger } from "../utils/logger.js";
import {
  forgetStart,
  holderOf,
  PlaceUnreadable,
  readFeeders,
  readLease,
  readStarts,
  register,
  unregister,
  writeLease,
  type FeederPlace,
  type Listing,
  type Named,
} from "./place.js";
import type { StartOutcome } from "./start.js";

// How long after one step settles the next begins.
export const PASS_MS = 1_000;

// What one feeder relays: a pass over the processes it was started for that
// run now, and the settling of every delivery its passes began.
export interface FeederRun {
  pass(running: readonly Named[]): Promise<void>;
  settled(): Promise<void>;
}

export interface HoldWorld {
  readonly probe: Pick<ProcessProbe, "alive" | "startTime">;
  readonly clock: Pick<Timekeeper, "after">;
  // This feeder.
  readonly self: Named;
  // The installed bundle's stamp, when it is no longer the one this feeder
  // runs from; null while it is.
  readonly bundleChange: () => string | null;
  // Starts the installed feeder in this place, as a start does.
  readonly handOver: () => StartOutcome;
  readonly log: DaemonLogger;
}

// [LAW:types-are-the-program] How a feeder's life ended. Only a failure is
// the feeder's to exit non-zero on.
export type HoldEnd =
  | { readonly kind: "idle" }
  | { readonly kind: "taken"; readonly by: Named }
  | { readonly kind: "handed-over" }
  | { readonly kind: "failed"; readonly reason: string };

const key = (process: Named): string => `${process.pid}@${process.startTime}`;
const same = (a: Named, b: Named): boolean => sameProcess(a, b) === "same";
const failed = (error: unknown): HoldEnd => ({
  kind: "failed",
  reason: (error as Error).stack ?? String(error),
});

// [LAW:nothing-unseen] A failure that stands from step to step: said when
// it starts or changes (by its message, whatever its stack), and its end
// said, so a failure that clears and comes back is said again.
function standing(log: DaemonLogger, cleared: string) {
  let current: string | null = null;
  return {
    failed: (error: unknown, what: string): void => {
      const fact = String(error);
      if (fact !== current)
        log("warn", `${what}: ${(error as Error).stack ?? fact}`);
      current = fact;
    },
    ok: (): void => {
      if (current !== null) log("info", cleared);
      current = null;
    },
  };
}

// Whether a named process runs: judged by its start time the first time it
// is asked of (process-fingerprint.ts), and by `kill(pid, 0)` after, which
// every step asks of every start and every feeder it reads. A pid is reused
// only after its process exits, so a verified process is taken for another
// only when its pid is reused between two steps a second apart. A process
// found gone stays gone, so a file left by a feeder that died costs one
// read, ever.
function livenessOf(probe: HoldWorld["probe"]) {
  const verified = new Set<string>();
  const gone = new Set<string>();
  return async (process: Named): Promise<boolean> => {
    const id = key(process);
    if (gone.has(id)) return false;
    const live = verified.has(id)
      ? probe.alive(process.pid)
      : await sameLiveProcess(process.pid, process.startTime, probe);
    (live ? verified : gone).add(id);
    if (!live) verified.delete(id);
    return live;
  };
}

export function holdPlace(
  world: HoldWorld,
  place: FeederPlace,
  run: FeederRun,
): Promise<HoldEnd> {
  const runs = livenessOf(world.probe);
  // [LAW:nothing-unseen] A fact that stands from step to step is said when
  // it is first seen, not once a step.
  const said = new Set<string>();
  const sayOnce = (line: string): void => {
    if (said.has(line)) return;
    said.add(line);
    world.log("warn", line);
  };
  const reads = standing(world.log, "its place reads again");
  const passes = standing(world.log, "its passes run again");
  // An entry no start or feeder of this build wrote names no process, so it
  // holds nothing: it is said, and left as it is.
  const named = (listing: Listing): readonly Named[] => {
    for (const stray of listing.strays)
      sayOnce(`${stray} names no process; left as it is`);
    return listing.named;
  };
  // The installed stamp a hand-over was refused for: tried again only once
  // the install changes again.
  let refusedFor: string | null = null;
  const running = async (): Promise<readonly Named[]> => {
    const live: Named[] = [];
    for (const process of named(readStarts(place))) {
      if (await runs(process)) live.push(process);
      else forgetStart(place, process);
    }
    return live;
  };
  // [LAW:no-ambient-temporal-coupling] Whether another feeder may still be
  // delivering.
  const othersRun = async (): Promise<boolean> => {
    for (const feeder of named(readFeeders(place)))
      if (!same(feeder, world.self) && (await runs(feeder))) return true;
    return false;
  };

  // One step of the feeder's life: an end, or nothing, to step again after.
  const step = async (): Promise<HoldEnd | null> => {
    const lease = readLease(place);
    // [LAW:no-silent-failure] A lease that names no feeder is replaced like
    // an absent one, and said: a start that read it started this feeder,
    // and no feeder holds the place until one writes its own.
    if (lease.kind === "malformed")
      sayOnce(`its lease named no feeder (${lease.detail}); replaced`);
    const holder = holderOf(lease);
    const mine = holder !== null && same(holder, world.self);
    if (holder !== null && !mine && (await runs(holder)))
      return { kind: "taken", by: holder };
    if (!mine) writeLease(place, "holding", world.self);
    // Another feeder still delivering: its deliveries come first.
    if (await othersRun()) return null;
    const installed = world.bundleChange();
    if (installed !== null && installed !== refusedFor) {
      writeLease(place, "ending", world.self);
      const handed = world.handOver();
      if (handed.kind !== "refused") return { kind: "handed-over" };
      refusedFor = installed;
      world.log(
        "warn",
        `the installed feeder could not take over: ${handed.reason}; this one holds on until the install changes again`,
      );
      writeLease(place, "holding", world.self);
    }
    let live = await running();
    if (live.length === 0) {
      writeLease(place, "ending", world.self);
      live = await running();
      if (live.length === 0) return { kind: "idle" };
      writeLease(place, "holding", world.self);
    }
    // [LAW:no-silent-failure] A pass that threw is said, and the next one
    // runs: one bad pass ends no relay.
    await run
      .pass(live)
      .then(passes.ok, (error: unknown) =>
        passes.failed(error, "a pass threw"),
      );
    return null;
  };

  // [LAW:no-silent-failure] An end never rejects: a throw on the way out is
  // the end's failure, and the registration goes either way.
  const ended = async (end: HoldEnd): Promise<HoldEnd> => {
    const settled = await run.settled().then(() => end, failed);
    try {
      unregister(place, world.self);
      return settled;
    } catch (error) {
      return failed(error);
    }
  };

  return new Promise((resolve) => {
    const again = (): void =>
      void world.clock.after("feeder pass", PASS_MS, next);
    // An end resolves the life; `ended` never rejects.
    const finish = (end: HoldEnd): Promise<void> => ended(end).then(resolve);
    const next = (): void => {
      step().then(
        (end) => {
          reads.ok();
          return end === null ? again() : finish(end);
        },
        (error: unknown) => {
          // [LAW:no-silent-failure] A file of the place that could not be
          // read acted on nothing it would have said: the step is said and
          // tried again, so one failed read darkens no session. A feeder
          // whose place stays unreadable cannot tell that its processes
          // ended, so it holds on, said. Any other throw is a defect, and
          // ends the feeder failed, so the next start replaces it.
          if (!(error instanceof PlaceUnreadable)) return finish(failed(error));
          reads.failed(error, "a step could not read its place");
          return again();
        },
      );
    };
    register(place, world.self);
    next();
  });
}
