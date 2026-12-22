import { daemonWorld } from "../../src/host";
import { logOfDaemon, runDaemon } from "../../src/daemon/server";

if (process.argv[2] === "daemon") {
  const world = daemonWorld(logOfDaemon);
  runDaemon({
    ...world,
    clock: {
      ...world.clock,
      // Sample the real installation exactly when the test has changed it.
      every(task, ms, fire, options) {
        if (task !== "binary check")
          return world.clock.every(task, ms, fire, options);
        const sample = () => void fire();
        process.on("SIGUSR2", sample);
        return () => process.off("SIGUSR2", sample);
      },
      // Keep the last click pending until the predecessor's actual close.
      after(task, ms, fire, options) {
        if (task === "session-state write") return () => {};
        return world.clock.after(task, ms, fire, options);
      },
    },
  });
} else {
  void import("../../src/index");
}
