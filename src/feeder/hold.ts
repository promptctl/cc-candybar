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
  type ProcessProbe,
} from "../proc/process-fingerprint.js";
import type { Timekeeper } from "../time.js";
import {
  forgetStart,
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
  pass(running: readonly Named[]): Promise<void>;
  settled(): Promise<void>;
}

export interface HoldWorld {
  readonly probe: Pick<ProcessProbe, "alive" | "startTime">;
  readonly clock: Pick<Timekeeper, "after">;
  // This feeder.
  readonly self: Named;
  // Whether the bundle this feeder runs from is still the one installed.
  readonly bundleChanged: () => boolean;
  // Starts the installed feeder in this place, as a start does.
  readonly handOver: () => StartOutcome;
  readonly log: (line: string) => void;
}

// [LAW:types-are-the-program] How a feeder's life ended. Only a failure is
// the feeder's to exit non-zero on.
export type HoldEnd =
  | { readonly kind: "idle" }
  | { readonly kind: "taken"; readonly by: Named }
  | { readonly kind: "handed-over" }
  | { readonly kind: "failed"; readonly reason: string };

const key = (process: Named): string => `${process.pid}@${process.startTime}`;
const same = (a: Named, b: Named): boolean => key(a) === key(b);

// [LAW:single-enforcer] Whether a named process runs: judged by its start
// time the first time it is asked of, and by its pid alone after, since a
// process found live keeps its pid until it exits. A process found gone
// stays gone, so a file left by a feeder that died costs one read, ever.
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
  const running = async (): Promise<readonly Named[]> => {
    const { named, unreadable } = readStarts(place);
    for (const file of unreadable) world.log(`start ${file} names no process`);
    const live: Named[] = [];
    for (const process of named) {
      if (await runs(process)) live.push(process);
      else forgetStart(place, process.pid);
    }
    return live;
  };
  const othersRun = async (): Promise<boolean> => {
    for (const feeder of readFeeders(place).named)
      if (!same(feeder, world.self) && (await runs(feeder))) return true;
    return false;
  };

  // One step of the feeder's life: an end, or nothing, to step again after.
  const step = async (): Promise<HoldEnd | null> => {
    const lease = readLease(place);
    if (lease.kind === "unreadable")
      return { kind: "failed", reason: `its lease: ${lease.detail}` };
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
    if (world.bundleChanged()) {
      writeLease(place, "ending", world.self);
      const handed = world.handOver();
      if (handed.kind !== "refused") return { kind: "handed-over" };
      world.log(`the installed feeder could not take over: ${handed.reason}`);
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
