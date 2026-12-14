import { writeFileSync, unlinkSync } from "node:fs";
import { daemonWorld } from "../../src/host";
import { intoDaemonLog, runDaemon } from "../../src/daemon/server";
import path from "node:path";
import { sessionsDir } from "../../src/daemon/paths";

// How long the flush holds the daemon's loop: a slow write on a loaded machine,
// set apart from the close's allowance so a shorter allowance fails the test
// rather than shrinking the hold with it. The flush's own write follows the
// hold through the thread pool, so the loop reaches its timers before the
// exit, and a backstop shorter than the hold fires.
const FLUSH_HOLD_MS = 1_500;

if (process.argv[2] === "daemon") {
  const world = daemonWorld(intoDaemonLog);
  const marker = path.join(path.dirname(sessionsDir(world.host)), "pending");
  // [LAW:effects-at-boundaries] Hold the actual session write timer until
  // its owner cancels it on flush, and make that flush slow, as a loaded
  // machine makes it. All other daemon tasks run normally.
  runDaemon({
    ...world,
    clock: {
      ...world.clock,
      after(task, ms, fire, options) {
        if (task !== "session-state write")
          return world.clock.after(task, ms, fire, options);
        writeFileSync(marker, task, { flag: "wx" });
        return () => {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, FLUSH_HOLD_MS);
          unlinkSync(marker);
        };
      },
    },
  });
} else {
  // The daemon launches its renderer from the same entry.
  void import("../../src/index");
}
