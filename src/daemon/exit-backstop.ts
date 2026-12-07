import { inspect } from "node:util";
import type { Timekeeper } from "../time.js";
import type { DaemonLog } from "./log.js";

// How long a daemon's close may take. A close still writing what it holds on a
// slow machine finishes inside it, and one that has stopped is killed at its
// end. Its renderers' teardown and the stores' last writes are in the close, so
// a kill inside it loses what the close had not yet written.
export const CLOSE_ALLOWANCE_MS = 5_000;
// How long the kill waits for the line saying why to reach daemon.log. The
// line is written off the loop's thread, so a disk that does not answer costs
// the line, never the kill: a daemon wedged on its own death line would hold
// its socket as one that never ended.
export const DEATH_LINE_WAIT_MS = 1_000;
// The longest a stalled close keeps a daemon alive.
export const SHUTDOWN_BOUND_MS = CLOSE_ALLOWANCE_MS + DEATH_LINE_WAIT_MS;

// What ending the process takes from its shell.
export interface Ending {
  readonly clock: Timekeeper;
  // A SIGKILL runs no handler, so the line saying why the daemon died goes to
  // the log, and the kill waits for it to land.
  readonly log: Pick<DaemonLog, "log" | "drained">;
  readonly kill: () => void;
}

// [LAW:single-enforcer] The one way a daemon's process ends: the close runs
// under its allowance, then the exit. The backstop is armed before the close
// and never disarmed, because process.exit never returns and no timer runs
// after it, so the backstop bounds the close alone. It is not unref'd: a close
// waiting on nothing still holds the loop open until it is killed and said. No
// timer rescues a loop blocked synchronously; only a signal from outside does.
export async function endProcess(
  close: () => Promise<void>,
  exit: () => never,
  { clock, log, kill }: Ending,
): Promise<never> {
  clock.after("close backstop", CLOSE_ALLOWANCE_MS, async () => {
    log.log(
      "error",
      `shutdown: the close did not end within ${CLOSE_ALLOWANCE_MS} ms, so the daemon kills itself`,
    );
    // [LAW:no-silent-failure] The kill follows the line onto the disk, or the
    // wait's end, whichever comes first.
    const unwait = clock.after("death line", DEATH_LINE_WAIT_MS, kill);
    await log.drained();
    unwait();
    kill();
  });
  // [LAW:no-silent-failure] A close that throws has ended too: it is said,
  // and the exit follows at once rather than at the backstop.
  await close().catch((thrown: unknown) =>
    log.log("error", `shutdown: the close threw: ${inspect(thrown)}`),
  );
  return exit();
}
