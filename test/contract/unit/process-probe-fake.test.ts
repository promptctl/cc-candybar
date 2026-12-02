import { fakeProbe } from "../../../src/proc/process-probe-fake";
import { processProbeContract } from "../process-probe.contract";

processProbeContract("the fake probe", () => {
  const probe = fakeProbe();
  probe.start(10, "Mon Jan  1 00:00:00 2024");
  probe.start(11, "Mon Jan  1 00:00:01 2024");
  probe.end(11);
  return { probe, live: async () => 10, gone: async () => 11 };
});
