import { daemonWorld } from "../../src/host";
import { logOfDaemon, runDaemon } from "../../src/daemon/server";

runDaemon(
  daemonWorld(logOfDaemon, {
    info() {
      throw new Error("process record unavailable");
    },
  }),
);
