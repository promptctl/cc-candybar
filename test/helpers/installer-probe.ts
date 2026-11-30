import {
  fakeProbe,
  type FakeProbe,
} from "../../src/proc/process-probe-fake";

// The process table an in-process install sees: this worker is the installer,
// and no other process is there.
export function installerProbe(): FakeProbe {
  const probe = fakeProbe();
  probe.start(process.pid, "installer started");
  return probe;
}
