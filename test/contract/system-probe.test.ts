import { spawn } from "node:child_process";
import { processLauncher } from "../helpers/host";
import { systemProbe } from "../../src/proc/process-fingerprint";
import { processProbeContract } from "./process-probe.contract";

const probe = systemProbe(processLauncher);

processProbeContract("the system probe", () => ({
  probe,
  live: async () => process.pid,
  gone: async () => {
    const child = spawn(process.execPath, ["-e", "0"], { stdio: "ignore" });
    await new Promise<void>((resolve) => child.once("exit", () => resolve()));
    return child.pid!;
  },
}));
