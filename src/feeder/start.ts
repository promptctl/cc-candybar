// A feeder's start: a launch of the agent, or the agent's own session-start
// hook, records the process it was started for in the feeder's place, and
// starts a feeder unless one holds the place. Both run the same steps, so
// one agent process started both ways is the same start.
//
// [LAW:no-ambient-temporal-coupling] A start writes its process before it
// reads the lease, and a feeder says it ends before its last look at the
// starts (hold.ts), so of a start and an ending feeder one always sees the
// other: the start finds the lease ending and starts a feeder, or the feeder
// finds the start and holds on.

import { OWNER_CONTEXT, type Launcher } from "../proc/launcher.js";
import {
  sameLiveProcess,
  type ProcessProbe,
} from "../proc/process-fingerprint.js";
import type { Host } from "../host.js";
import type { Timekeeper } from "../time.js";
import type { ShippedFeeder } from "../agents/types.js";
import type { Environment } from "../daemon/foundations/session-env.js";
import { readHostBundle, whyUnusable } from "../daemon/host-bundle.js";
import { leaveRefusal, type FeederRefusal } from "../daemon/feeder-refusals.js";
import { feederRefusalsDir } from "../daemon/paths.js";
import type { Asked } from "../utils/outcome.js";
import {
  feederPlace,
  holderOf,
  readLease,
  readRecord,
  writeStart,
  type FeederPlace,
  type Named,
} from "./place.js";
import { appendFeederLog } from "./log.js";

export interface StartWorld {
  // The starter's own machine. Its state directory holds a refusal only
  // where install recorded none (startFeeder).
  readonly host: Host;
  readonly probe: Pick<ProcessProbe, "alive" | "startTime">;
  readonly launcher: Pick<Launcher, "launchDetachedSync">;
  readonly clock: Pick<Timekeeper, "now">;
  // The interpreter a feeder runs under: the starter's own, so a feeder a
  // launch starts and one a hook starts may run under different Nodes. The
  // bundle it runs, and the environment, are install's.
  readonly node: string;
  // Tells the daemon `daemon` names that a start left its outcome in the
  // refusals (src/daemon/feeder-refusals.ts), so it reads them again.
  readonly tell: (daemon: Host) => Promise<Told>;
}

// [LAW:types-are-the-program] Whether the daemon heard a start's telling, or
// why not: none listens, or one of another build refused it.
export type Told =
  | { readonly kind: "told" }
  | { readonly kind: "untold"; readonly reason: string };

// [LAW:types-are-the-program] What a start came to: a feeder already holds
// the place, one was started, or the start was refused with why.
export type StartOutcome =
  | { readonly kind: "held"; readonly feeder: Named }
  | { readonly kind: "started" }
  | { readonly kind: "refused"; readonly reason: string };

// The arguments a feeder of `dataDir` runs with.
export const feederArgs = (
  feeder: ShippedFeeder,
  dataDir: string,
): readonly string[] => [feeder.command, "--data-dir", dataDir];

// [LAW:single-enforcer] The one start of a shipped feeder, for a hook and a
// launch alike. `dataDir` is the agent's data directory, absolute.
export async function startFeeder(
  world: StartWorld,
  feeder: ShippedFeeder,
  pid: number,
  dataDir: string,
): Promise<StartOutcome> {
  const place = feederPlace(feeder.placeOf(dataDir));
  const record = readRecord(place, dataDir);
  // [LAW:no-silent-failure] A start ends in an outcome, never a throw: a
  // launch holds its start's promise while its agent runs, and a hook's
  // `feed` says the outcome in its exit code.
  const outcome = await started(
    world,
    feeder,
    place,
    record,
    pid,
    dataDir,
  ).catch(
    (error: unknown): StartOutcome => ({
      kind: "refused",
      reason: (error as Error).stack ?? String(error),
    }),
  );
  // [LAW:nothing-unseen] Every start is said in the place's own log, since a
  // hook's stderr goes wherever its agent puts it: a start that found a
  // feeder holding is told from one that never ran.
  appendFeederLog(
    place,
    world.clock.now(),
    outcome.kind === "refused" ? "warn" : "info",
    `start for ${pid}: ${outcomeLine(outcome)}`,
  );
  // [LAW:one-source-of-truth] The environment the feeder delivers in: the one
  // install's record names, as the feeder runs in it alone. Its socket is the
  // daemon's, which is per user. Its state directory is the daemon's only
  // where the daemon was spawned under the same one, which nothing a start
  // can read says.
  // [LAW:one-source-of-truth] exception: a place install never recorded has
  // no such environment, so its refusal goes to the starter's own.
  const daemon: Host = {
    ...world.host,
    env: record.kind === "ok" ? record.value : world.host.env,
  };
  await told(
    world,
    daemon,
    place,
    outcome.kind === "refused"
      ? { feeder: feeder.command, place: place.dir, reason: outcome.reason }
      : null,
  );
  return outcome;
}

// [LAW:no-silent-failure] Every start leaves its outcome where every bar
// reads it, then says so to the daemon. Neither changes the outcome: a start
// whose bars cannot hear of it has still held, started or been refused, so
// what could not be said is said in the place's own log. No daemon listening
// is the ordinary case for a start, and the next daemon reads what was left.
async function told(
  world: Pick<StartWorld, "host" | "clock" | "tell">,
  daemon: Host,
  place: FeederPlace,
  refusal: FeederRefusal | null,
): Promise<void> {
  const dirs = {
    daemon: feederRefusalsDir(daemon),
    starter: feederRefusalsDir(world.host),
  };
  try {
    leaveRefusal(dirs, place.dir, refusal);
  } catch (error) {
    appendFeederLog(
      place,
      world.clock.now(),
      "warn",
      `this start's outcome was not left for the bars in ${dirs.daemon}: ${(error as Error).message}`,
    );
  }
  const heard = await world.tell(daemon);
  if (heard.kind === "untold")
    appendFeederLog(
      place,
      world.clock.now(),
      "info",
      `no daemon received notification of this start; the next daemon to start will read the recorded outcome: ${heard.reason}`,
    );
}

const outcomeLine = (outcome: StartOutcome): string => {
  switch (outcome.kind) {
    case "held":
      return `held by feeder ${outcome.feeder.pid}`;
    case "started":
      return "started a feeder";
    case "refused":
      return `refused: ${outcome.reason}`;
  }
};

async function started(
  world: StartWorld,
  feeder: ShippedFeeder,
  place: FeederPlace,
  record: Asked<Environment>,
  pid: number,
  dataDir: string,
): Promise<StartOutcome> {
  if (record.kind === "failed")
    return { kind: "refused", reason: record.reason };
  const read = await world.probe.startTime(pid);
  // [LAW:no-silent-failure] A process the place cannot tell from another
  // under its pid is never recorded.
  if (read.kind !== "start")
    return {
      kind: "refused",
      reason: `process ${pid}'s start time cannot be read: ${read.detail}`,
    };
  try {
    writeStart(place, { pid, startTime: read.token });
  } catch (error) {
    return {
      kind: "refused",
      reason: `cannot record process ${pid}: ${(error as Error).message}`,
    };
  }
  // A lease that could not be read throws, and the start is refused with
  // why: it cannot know whether a feeder holds the place.
  const holder = holderOf(readLease(place));
  if (
    holder !== null &&
    (await sameLiveProcess(holder.pid, holder.startTime, world.probe))
  )
    return { kind: "held", feeder: holder };
  return spawnFeeder(world, feeder, record.value, dataDir);
}

// [LAW:one-source-of-truth] A feeder runs detached, in its own session so
// it outlives the hook and the agent that started it, in install's recorded
// environment alone, from the home, and from the bundle the install records,
// as a client's cold start of the daemon does: never the starter's
// environment or bundle. Only the interpreter is the starter's.
export function spawnFeeder(
  world: StartWorld,
  feeder: ShippedFeeder,
  env: Environment,
  dataDir: string,
): StartOutcome {
  const bundle = readHostBundle({ ...world.host, env });
  if (bundle.kind !== "ok")
    return { kind: "refused", reason: whyUnusable(bundle) };
  const result = world.launcher.launchDetachedSync({
    ...OWNER_CONTEXT,
    cwd: world.host.home,
    environment: env,
    bin: world.node,
    args: [bundle.value, ...feederArgs(feeder, dataDir)],
    category: "feeder.spawn",
  });
  return result.ok
    ? { kind: "started" }
    : {
        kind: "refused",
        reason: `the feeder could not be started: ${result.reason}`,
      };
}
