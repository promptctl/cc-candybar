import type { Timekeeper } from "../time.js";

// How long a daemon's close may take. A close still writing what it holds on a
// slow machine finishes inside it, and one that has stopped is killed at its
// end. Its renderers' teardown and the stores' last writes are in the close, so
// a kill inside it loses what the close had not yet written.
export const CLOSE_ALLOWANCE_MS = 5_000;
// How long the exit may take once the close has settled. Nothing is left to
// write by then, so an exit still running is one an active handle holds open,
// and the bound socket with it: a daemon that logged its shutdown once held its
// socket for 42 minutes that way.
export const EXIT_ALLOWANCE_MS = 500;
// The longest a daemon outlives the start of its shutdown.
export const SHUTDOWN_BOUND_MS = CLOSE_ALLOWANCE_MS + EXIT_ALLOWANCE_MS;

// What ending the process takes from its shell.
export interface Ending {
  readonly clock: Timekeeper;
  // Says, on disk before the kill, which phase ran out.
  readonly said: (message: string) => void;
  readonly kill: () => void;
}

// [LAW:single-enforcer] The one way a daemon's process ends: the close runs
// under its allowance, then the exit runs under its own. Each backstop is armed
// before its phase starts, and is not unref'd, so it is itself a handle that
// keeps the loop alive until it fires: an exit held open by another handle is
// still killed. No timer rescues a loop blocked synchronously; only a signal
// from outside does.
export async function endProcess(
  close: () => Promise<unknown>,
  exit: () => void,
  ending: Ending,
): Promise<void> {
  const closing = backstop(ending, "close", CLOSE_ALLOWANCE_MS);
  await close();
  closing();
  backstop(ending, "exit", EXIT_ALLOWANCE_MS);
  exit();
}

function backstop(
  { clock, said, kill }: Ending,
  phase: "close" | "exit",
  ms: number,
): () => void {
  return clock.after(`${phase} backstop`, ms, () => {
    // [LAW:no-silent-failure] A SIGKILL runs no handler, so the line that
    // says why the daemon died goes first.
    said(
      `the ${phase} did not end within ${ms} ms, so the daemon kills itself`,
    );
    kill();
  });
}
