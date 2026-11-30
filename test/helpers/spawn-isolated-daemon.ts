// The suite's isolated daemons: scripts/lib/daemon/isolated.ts's over the
// worker's environment (test/setup.ts isolated it from the developer's), each
// started from the machine-wide daemon pool, so every real daemon a test
// starts counts against the ceiling.
import {
  prepareIsolatedDaemonEnv as prepareOver,
  startDaemonWithEnv,
  startIsolatedDaemon,
  type IsolatedDaemonEnv,
  type IsolatedDaemonHandle,
  type RunningDaemon,
} from "../../scripts/lib/daemon/isolated";
import type { DaemonEntry } from "../../scripts/lib/daemon/process";
import { fromThePool, startedFromThePool } from "./spawn-test-daemon";
import { atTestEnd } from "./test-end";

// [LAW:single-enforcer] A test's daemon directories, removed at the end of
// whatever prepared them. A daemon started in them registers its stop later,
// so it is gone before they are, and a caller holds no removal of its own.
export type TestDaemonEnv = Omit<IsolatedDaemonEnv, "removeTmpDirs">;

export function prepareIsolatedDaemonEnv(tmpPrefix: string): TestDaemonEnv {
  const { removeTmpDirs, ...prepared } = prepareOver(tmpPrefix, process.env);
  atTestEnd(`the daemon directories under ${prepared.root}`, removeTmpDirs);
  return prepared;
}

export const spawnDaemonWithEnv = (
  env: NodeJS.ProcessEnv,
  entry?: DaemonEntry,
): Promise<RunningDaemon> =>
  startedFromThePool(
    (ended) => startDaemonWithEnv(env, fromThePool(ended), ended, entry),
    (daemon) => ({
      what: `the daemon at ${daemon.sockPath}`,
      stop: () => daemon.stop(),
    }),
  );

export const spawnIsolatedDaemon = (
  tmpPrefix: string,
  entry?: DaemonEntry,
): Promise<IsolatedDaemonHandle> =>
  startedFromThePool(
    (ended) =>
      startIsolatedDaemon(
        tmpPrefix,
        process.env,
        fromThePool(ended),
        ended,
        entry,
      ),
    (handle) => ({
      what: `the daemon at ${handle.sockPath}`,
      stop: () => handle.cleanup(),
    }),
  );
