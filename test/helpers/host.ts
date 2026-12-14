import { locations } from "../../src/daemon/paths";
import type { Host, World } from "../../src/host";
import { HOST } from "../../scripts/lib/host";
import { systemLauncher } from "../../src/proc/system-launcher";
import { UNMETERED } from "../../src/proc/stats-handle";
import { PROCESS_MAIN } from "./process-main";
import type { LaunchOwner, TestableLauncher } from "../../src/proc/launch";
import { systemProbe } from "../../src/proc/process-fingerprint";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import type { Timekeeper } from "../../src/time";

// A test file's environment (test/helpers/fixture-environment.cjs) hands
// its runtime this hook and runs what it is given after the file's last hook.
// Only a test file's runtime loads this module.
declare global {
  function releaseTestFixture(what: string, release: () => Promise<void>): void;
}

// [LAW:no-ambient-temporal-coupling] This module's runtime is one test
// file's, and the file's end is its fixture launchers' one owner. Async
// launches keep a lifeline open until their owner ends, even after every child
// has returned, and a worker runs many files.
const fileEnd = new AbortController();
const fixtureLaunchers: TestableLauncher[] = [];

// [LAW:single-enforcer] The one way a test gets a real launcher it does not
// end itself.
export function fixtureLauncher(
  scope: Pick<LaunchOwner, "inherited">,
  clock: Timekeeper = systemTimekeeper,
) {
  return meteredFixtureLauncher({ ...scope, stats: UNMETERED }, clock);
}

// A fixture launcher whose launches the case counts.
export function meteredFixtureLauncher(
  scope: Pick<LaunchOwner, "inherited" | "stats">,
  clock: Timekeeper = systemTimekeeper,
) {
  const launcher = systemLauncher(
    {
      ...scope,
      signal: fileEnd.signal,
      observeWarnings: PROCESS_MAIN.observeWarnings,
    },
    clock,
  );
  fixtureLaunchers.push(launcher);
  return launcher;
}

releaseTestFixture("the file's fixture launchers", async () => {
  fileEnd.abort();
  const settled = await Promise.all(
    fixtureLaunchers.map((launcher) => launcher.settled()),
  );
  const unreaped = settled.flatMap((result) => result.unreaped);
  if (unreaped.length > 0)
    throw new Error(`Fixture launches still running: ${unreaped.join(", ")}`);
});

// A process main's world over `host`: its launcher's children inherit `host.env`.
// A case that forces when a launch's bound ends hands it a clock it holds.
export function worldOf(
  host: Host,
  clock: Timekeeper = systemTimekeeper,
): World {
  const launcher = fixtureLauncher({ inherited: host.env }, clock);
  return { host, launcher, probe: systemProbe(launcher), clock };
}

export const WORLD: World = worldOf(HOST);

// The launcher a test that spawns for real holds: the worker's own world's.
export const processLauncher = WORLD.launcher;

// The probe a test that means real processes holds: this worker's own machine.
export const processProbe = WORLD.probe;

// Where config and plugins live for this worker's host, read when asked.
export const locs = () => locations(HOST);
