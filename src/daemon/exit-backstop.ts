import { inspect } from "node:util";
import type { Timekeeper } from "../time.js";
import { WRITE_NOW_WAIT_MS, type DaemonLog } from "./log.js";

// How long a daemon's close may take. A close still writing what it holds on a
// slow machine finishes inside it, and one that has stopped is killed at its
// end. Its renderers' teardown and the stores' last writes are in the close, so
// a kill inside it loses what the close had not yet written.
export const CLOSE_ALLOWANCE_MS = 5_000;
// The longest a daemon outlives the start of its shutdown: the close's
// allowance, then the death line's write, which waits for a write already out.
export const SHUTDOWN_BOUND_MS = CLOSE_ALLOWANCE_MS + WRITE_NOW_WAIT_MS;

// What ending the process takes from its shell.
export interface Ending {
  readonly clock: Timekeeper;
  // A SIGKILL runs no handler, so the line saying why the daemon died is
  // written to disk before the kill, by the log itself.
  readonly log: Pick<DaemonLog, "log" | "writeNow">;
  readonly kill: () => void;
}

// [LAW:single-enforcer] The one way a daemon's process ends: the close runs
// under its allowance, and its outcome is the exit's. The backstop is armed
// before the close and never disarmed, because process.exit never returns and
// no timer runs after it, so the backstop bounds the close alone. It is not
// unref'd: a close waiting on nothing still holds the loop open until it is
// killed and said. No timer rescues a loop blocked synchronously; only a
// signal from outside does.
export async function endProcess(
  // Resolves whether every step of the close ran clean.
  close: () => Promise<boolean>,
  exit: (clean: boolean) => never,
  { clock, log, kill }: Ending,
): Promise<never> {
  clock.after("close backstop", CLOSE_ALLOWANCE_MS, () => {
    // [LAW:no-silent-failure] The kill runs whatever the line's write does.
    try {
      log.log(
        "error",
        `shutdown: the close did not end within ${CLOSE_ALLOWANCE_MS} ms, so the daemon kills itself`,
      );
      log.writeNow();
    } finally {
      kill();
    }
  });
  // [LAW:no-silent-failure] A close that throws has ended too: it is said,
  // and the process exits as one whose close failed.
  const clean = await close().catch((thrown: unknown) => {
    log.log("error", `shutdown: the close threw: ${inspect(thrown)}`);
    return false;
  });
  return exit(clean);
}
