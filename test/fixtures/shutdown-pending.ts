import { writeFileSync, unlinkSync } from "node:fs";
import { daemonWorld } from "../../src/host";
import { runDaemon } from "../../src/daemon/server";
import { EXIT_ALLOWANCE_MS } from "../../src/daemon/exit-backstop";
import path from "node:path";
import { sessionsDir } from "../../src/daemon/paths";

// How long the flush holds the daemon's loop: well past the exit's allowance,
// which once bounded the whole shutdown, and well inside the close's.
const FLUSH_HOLD_MS = 3 * EXIT_ALLOWANCE_MS;

if (process.argv[2] === "daemon") {
  const world = daemonWorld();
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
