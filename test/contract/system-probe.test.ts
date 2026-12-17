import { spawn, type ChildProcess } from "node:child_process";
import { processLauncher } from "../helpers/host";
import { systemProbe } from "../../src/proc/process-fingerprint";
import { processProbeContract } from "./process-probe.contract";

const probe = systemProbe(processLauncher);

// The children a case started that still run, ended once it is over.
const running: ChildProcess[] = [];
afterEach(() => {
  for (const child of running.splice(0)) child.kill();
});

processProbeContract("the system probe", () => ({
  probe,
  live: async () => process.pid,
  child: async () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e3)"], {
      stdio: "ignore",
    });
    running.push(child);
    await new Promise<void>((resolve) => child.once("spawn", () => resolve()));
    return child.pid!;
  },
  gone: async () => {
    const child = spawn(process.execPath, ["-e", "0"], { stdio: "ignore" });
    await new Promise<void>((resolve) => child.once("exit", () => resolve()));
    return child.pid!;
  },
}));
