import os from "node:os";
import type { Launcher } from "./proc/launcher.js";
import { systemLauncher } from "./proc/system-launcher.js";
import { warnOnStderr, warningOf } from "./proc/launch.js";
import type { DaemonLog } from "./daemon/log.js";
import type { WarningChange } from "./proc/launcher.js";
import { UNMETERED } from "./proc/stats-handle.js";
import { systemProbe, type ProcessProbe } from "./proc/process-fingerprint.js";
import {
  clockOver,
  rethrowing,
  systemTimers,
  type Timekeeper,
} from "./time.js";
import { reportingClock, type ReportingClock } from "./daemon/task-throws.js";
import type { Kernel } from "./proc/kernel.js";
import type { Host } from "./host-facts.js";

// [LAW:effects-at-boundaries] The machine's facts (src/host-facts.ts), read
// once below by a process main and handed down as a value.
export type { Host };

// What a process main hands a command that acts on the machine: its facts, the
// launcher over them (so a child inherits the same environment the process
// itself reads), the process table read through that launcher, and the
// machine's clock, which real children and real files run on.
export interface World<C extends Timekeeper = Timekeeper> {
  readonly host: Host;
  readonly launcher: Launcher;
  readonly probe: ProcessProbe;
  readonly clock: C;
}

// The machine's readings alone, with nothing to schedule on: for the renderer
// process, whose held work runs on its own turns.
export const machineReadings: Pick<Timekeeper, "now" | "monotonic"> = {
  now: () => systemTimers.now(),
  monotonic: () => systemTimers.monotonic(),
};

// A command's world: what any of its tasks throws ends the process, naming
// the task (`rethrowing`).
export function processWorld(): World {
  return worldOver(
    clockOver(systemTimers, rethrowing),
    machineHost(),
    warnOnStderr,
  );
}

// [LAW:single-enforcer] The daemon's clock: it carries the inbox its tasks'
// throws land in, so what any of them throws, before the daemon exists too,
// shows on every bar.
export const daemonClock = (): ReportingClock => reportingClock(systemTimers);

// The daemon's world, with the log its paths name. A detached daemon's stderr
// goes nowhere, so its world's launch warnings are said in that log.
export interface DaemonWorld extends World<ReportingClock> {
  readonly log: DaemonLog;
  readonly footprint?: () => number;
}
export function daemonWorld(
  logOf: (host: Host, clock: ReportingClock) => DaemonLog,
  kernel?: Kernel,
): DaemonWorld {
  const clock = daemonClock();
  const host = machineHost();
  const log = logOf(host, clock);
  const intoLog = (change: WarningChange): void => {
    const { level, message } = warningOf(change);
    log.log(level, message);
  };
  return {
    ...worldOver(clock, host, intoLog, kernel),
    log,
    footprint: kernel?.footprint,
  };
}

// [LAW:single-enforcer] The one place src reads the process's environment, home
// and temporary directory (besides the preload's own main, which runs apart
// from the rest). The eslint config keeps every other file from naming them.
// The environment reads alone for a process that must not discover the rest:
// every entry, the renderer's included, checks it before anything else.
export const machineEnv = (): NodeJS.ProcessEnv => process.env;

export const machineHost = (): Host => ({
  env: machineEnv(),
  home: os.homedir(),
  tmp: os.tmpdir(),
});

// A process main has no narrower shutdown signal. Its lifeline ends when the
// process exits. The live environment is resolved separately at each spawn.
// Its launches are not metered: only a daemon keeps stats.
function worldOver<C extends Timekeeper>(
  clock: C,
  host: Host,
  observeWarnings: (change: WarningChange) => void,
  kernel?: Kernel,
): World<C> {
  const launcher = systemLauncher(
    {
      stats: UNMETERED,
      inherited: process.env,
      signal: AbortSignal.any([]),
      observeWarnings,
    },
    clock,
  );
  return {
    host,
    launcher,
    probe: systemProbe(launcher, kernel),
    clock,
  };
}
