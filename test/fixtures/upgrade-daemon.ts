import { daemonWorld } from "../../src/host";
import fs from "node:fs";
import path from "node:path";
import { stateDir } from "../../src/daemon/paths";
import { logOfDaemon, runDaemon } from "../../src/daemon/server";

if (process.argv[2] === "daemon") {
  const world = daemonWorld(logOfDaemon);
  const draining = path.join(stateDir(world.host), "draining");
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
        // The test splits the client frame around readiness. Hold the
        // client's backstop while waiting for the real replacement to boot.
        if (task === "request backstop") return () => {};
        if (task === "upgrade drain" && !fs.existsSync(draining))
          fs.writeFileSync(draining, "active connection");
        return world.clock.after(task, ms, fire, options);
      },
    },
  });
} else {
  void import("../../src/index");
}
