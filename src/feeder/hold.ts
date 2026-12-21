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
  type ProcessIdentity,
  type ProcessProbe,
} from "../proc/process-fingerprint.js";
import type { Timekeeper } from "../time.js";
import {
  forgetStart,
  forgetUnreadable,
  readFeeders,
  readLease,
  readStarts,
  register,
  unregister,
  writeLease,
  type FeederPlace,
  type Named,
} from "./place.js";
import type { StartOutcome } from "./start.js";

// How long after one pass settles the next begins.
export const PASS_MS = 1_000;

// What one feeder relays: a pass over the processes it was started for that
// run now, and the settling of every delivery its passes began.
export interface FeederRun {
  pass(running: readonly ProcessIdentity[]): Promise<void>;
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
  readonly log: (line: string) => void;
}

// [LAW:types-are-the-program] How a feeder's life ended. Only a failure is
// the feeder's to exit non-zero on.
export type HoldEnd =
  | { readonly kind: "idle" }
  | { readonly kind: "taken"; readonly by: ProcessIdentity }
  | { readonly kind: "handed-over" }
  | { readonly kind: "failed"; readonly reason: string };

const key = (process: ProcessIdentity): string =>
  `${process.pid}@${process.startTime}`;
const same = (a: ProcessIdentity, b: ProcessIdentity): boolean =>
  sameProcess(a, b) === "same";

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
  return async (process: ProcessIdentity): Promise<boolean> => {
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
    world.log(line);
  };
  // The installed stamp a hand-over was refused for: tried again only once
  // the install changes again.
  let refusedFor: string | null = null;
  const running = async (): Promise<readonly ProcessIdentity[]> => {
    const { named, unreadable } = readStarts(place);
    // A start that names no process can relay nothing: it is said and
    // removed by the feeder holding the place, the one remover of starts.
    for (const file of unreadable) {
      world.log(
        `start ${file.file} names no process (${file.detail}); removed`,
      );
      forgetUnreadable(file);
    }
    const live: ProcessIdentity[] = [];
    for (const process of named) {
      if (await runs(process)) live.push(process);
      else forgetStart(place, process);
    }
    return live;
  };
  // [LAW:no-ambient-temporal-coupling] Whether another feeder may still be
  // delivering. A registration that names no process is judged by the pid
  // its file is named for: while that runs, its deliveries may too.
  const othersRun = async (): Promise<boolean> => {
    const { named, unreadable } = readFeeders(place);
    for (const feeder of named)
      if (!same(feeder, world.self) && (await runs(feeder))) return true;
    for (const file of unreadable) {
      const live =
        file.pid !== null &&
        file.pid !== world.self.pid &&
        world.probe.alive(file.pid);
      sayOnce(
        `registration ${file.file} names no process (${file.detail}); ${live ? `held as a feeder while ${file.pid} runs` : "no feeder runs under its name"}`,
      );
      if (live) return true;
    }
    return false;
  };

  // One step of the feeder's life: an end, or nothing, to step again after.
  const step = async (): Promise<HoldEnd | null> => {
    const lease = readLease(place);
    // [LAW:no-silent-failure] A lease that names no feeder is replaced like
    // an absent one, and said: a start that read it started this feeder,
    // and no feeder holds the place until one writes its own.
    if (lease.kind === "unreadable")
      sayOnce(`its lease named no feeder (${lease.detail}); replaced`);
    const mine =
      lease.kind === "named" &&
      lease.state === "holding" &&
      same(lease.feeder, world.self);
    if (
      !mine &&
      lease.kind === "named" &&
      lease.state === "holding" &&
      (await runs(lease.feeder))
    )
      return { kind: "taken", by: lease.feeder };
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
    try {
      await run.pass(live);
    } catch (error) {
      // [LAW:no-silent-failure] A pass that threw is said, and the next one
      // runs: one bad pass ends no relay.
      world.log(`a pass threw: ${(error as Error).stack ?? String(error)}`);
    }
    return null;
  };

  return new Promise((resolve) => {
    const ended = async (end: HoldEnd): Promise<void> => {
      await run.settled();
      unregister(place, world.self);
      resolve(end);
    };
    const next = (): void => {
      step().then(
        (end) =>
          end === null
            ? void world.clock.after("feeder pass", PASS_MS, next)
            : ended(end),
        (error: unknown) =>
          ended({
            kind: "failed",
            reason: (error as Error).stack ?? String(error),
          }),
      );
    };
    register(place, world.self);
    next();
  });
}
