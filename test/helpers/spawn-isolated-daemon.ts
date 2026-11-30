// The suite's isolated daemons: scripts/lib/daemon/isolated.ts's over the
// worker's environment (test/setup.ts isolated it from the developer's), each
// started from the machine-wide daemon pool, so every real daemon a test
// starts counts against the ceiling. A start waits for its slot and its first
// answer until its test ends.
//
// [LAW:single-enforcer] A daemon is stopped at the end of whatever started it,
// its test or its file, registered the moment it serves: a boot can outlive the
// hook that awaited it, and that caller's own stop never sees the daemon. A
// caller that stops it sooner leaves the end's stop nothing to do.
import {
  prepareIsolatedDaemonEnv as prepareOver,
  startDaemonWithEnv,
  startIsolatedDaemon,
  type IsolatedDaemonEnv,
  type IsolatedDaemonHandle,
  type RunningDaemon,
} from "../../scripts/lib/daemon/isolated";
import type { DaemonEntry } from "../../scripts/lib/daemon/process";
import { fromThePool } from "./spawn-test-daemon";
import { atTestEnd, untilTestEnds } from "./test-end";

export const prepareIsolatedDaemonEnv = (
  tmpPrefix: string,
): IsolatedDaemonEnv => prepareOver(tmpPrefix, process.env);

export const spawnDaemonWithEnv = (
  env: NodeJS.ProcessEnv,
  entry?: DaemonEntry,
): Promise<RunningDaemon> =>
  untilTestEnds(async (ended) => {
    const daemon = await startDaemonWithEnv(
      env,
      fromThePool(ended),
      ended,
      entry,
    );
    atTestEnd(`the daemon at ${daemon.sockPath}`, () => daemon.stop());
    return daemon;
  }, "the isolated daemon to start");

export const spawnIsolatedDaemon = (
  tmpPrefix: string,
  entry?: DaemonEntry,
): Promise<IsolatedDaemonHandle> =>
  untilTestEnds(async (ended) => {
    const handle = await startIsolatedDaemon(
      tmpPrefix,
      process.env,
      fromThePool(ended),
      ended,
      entry,
    );
    atTestEnd(`the daemon at ${handle.sockPath}`, () => handle.cleanup());
    return handle;
  }, "the isolated daemon to start");
