import { daemonWorld } from "../../src/host";
import { logOfDaemon, runDaemon } from "../../src/daemon/server";

if (process.argv[2] === "daemon") {
  const world = daemonWorld(logOfDaemon);
  // Let the test advance the install check after a real render.
  runDaemon({
    ...world,
    clock: {
      ...world.clock,
      every(task, ms, fire, options) {
        if (task !== "binary check")
          return world.clock.every(task, ms, fire, options);
        process.on("SIGUSR2", fire);
        return () => process.off("SIGUSR2", fire);
      },
    },
  });
} else {
  void import("../../src/index");
}
