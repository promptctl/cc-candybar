import type { RefreshLedger } from "../../../src/utils/refresh-ledger";
import { manualWatcherRegistry } from "./directory-watches";
import {
  createLauncher,
  LIFELINE_PROGRAM,
  type LaunchOwner,
  type TestableLauncher,
} from "../../../src/proc/launch";
import {
  fakeSpawner,
  readsStdin,
  type FakeSpawner,
  type Spawn,
} from "../../../src/proc/spawner-fake";
import { type Timekeeper } from "../../../src/time";
import { systemTimekeeper } from "../system-clock";
import { SourceRuns } from "../../../src/daemon/source-runs";

// The programs a test scripts, and the real launcher over them for whoever
// owns the launches.
export interface ScriptedPrograms<C extends Timekeeper = Timekeeper> {
  // The clock the programs answer on and the launcher times its launches on,
  // typed as it was given. A start that takes the programs alone reads its
  // daemon's clock here, so that daemon and its programs ride one. A case that
  // hands a daemon the launcher and a clock itself is what keeps those the
  // same.
  readonly clock: C;
  // Where a test says what each program does, and reads what was started.
  readonly spawner: FakeSpawner;
  // The programs the test's own launches started: the launcher's lifeline is
  // its own and is in `spawner.spawned`, where the whole record is.
  readonly started: () => readonly Spawn[];
  // [LAW:no-silent-failure] The starts of programs nobody scripted, each as
  // its command line. Such a start fails as a missing binary's does, and its
  // source draws as any failed source does, so a case that means every program
  // it starts to be scripted asserts this empty.
  readonly unscripted: () => readonly string[];
  // A daemon's launcher factory: the daemon calls it with the owner of its
  // launches, which exists only once the daemon is being built.
  readonly launcher: (owner: LaunchOwner) => TestableLauncher;
  // Each owner a launcher was built for, oldest first, on record as the
  // starts are: what its daemon handed over, the environment its children
  // inherit from included.
  readonly owners: readonly LaunchOwner[];
}

export interface FakeLauncher extends Pick<
  ScriptedPrograms,
  "spawner" | "started"
> {
  readonly launcher: TestableLauncher;
}

// A stream finishes its work on the next-tick queue, which a chain of resolved
// promises never leaves room for, so each turn waits on that queue itself.
export const turns = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await new Promise<void>((resolve) => process.nextTick(resolve));
  }
};

const isLifeline = (s: Pick<Spawn, "bin" | "args">): boolean =>
  s.bin === "awk" && s.args[0] === LIFELINE_PROGRAM;

// [LAW:one-source-of-truth] The REAL launcher over a spawner a test scripts, so
// the timeout, the abort, the output bound, the rate limit and the owner's gate
// a test depends on are the production code, run on the clock it hands in. A
// program nobody registered fails to start, as a missing binary does.
//
// The lifeline's `awk` is registered the way any program is, from the program
// the launcher itself spawns it with: if the launcher changes how it starts the
// lifeline, that spawn stops matching and fails in every case that launches.
//
// [LAW:no-ambient-temporal-coupling] Built from the clock alone, so a test
// scripts its programs and holds their record before the daemon that launches
// them exists. The launcher is built over the same spawner and clock when the
// daemon hands over its owner.
export function scriptedPrograms<C extends Timekeeper>(
  clock: C,
): ScriptedPrograms<C> {
  const spawner = fakeSpawner(clock);
  spawner.program(
    (bin, args) => isLifeline({ bin, args }),
    readsStdin("until-end"),
  );
  const owners: LaunchOwner[] = [];
  return {
    clock,
    spawner,
    started: () => spawner.spawned.filter((s) => !isLifeline(s)),
    unscripted: () =>
      spawner.spawned
        .filter(({ pid }) => pid === undefined)
        .map(({ bin, args }) => [bin, ...args].join(" ")),
    launcher: (owner) => {
      owners.push(owner);
      return createLauncher(owner, clock, spawner);
    },
    owners,
  };
}

// The launcher of an owner the caller already holds.
export function fakeLauncher(
  clock: Timekeeper,
  owner: LaunchOwner,
): FakeLauncher {
  const { spawner, started, launcher } = scriptedPrograms(clock);
  return { launcher: launcher(owner), spawner, started };
}

// A source-runs owner over the unscripted launcher, for owners whose runs a
// case never starts: one per caller, so no test's holds reach another's.
export const unscriptedRuns = (ledger: RefreshLedger): SourceRuns =>
  new SourceRuns({
    ledger,
    watchers: manualWatcherRegistry(systemTimekeeper),
    launcher: {
      launch: async ({ bin }) => ({
        ok: false,
        reason: "spawn-error",
        exitCode: null,
        signal: null,
        stdout: "",
        stderr: "",
        error: `spawn ${bin} ENOENT`,
      }),
    },
    clock: systemTimekeeper,
  });
