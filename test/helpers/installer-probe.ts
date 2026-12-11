import path from "node:path";
import { printedBundle, PRINT_BUNDLE_ENV } from "../../src/cli-flags";
import type { LaunchOpts } from "../../src/proc/launcher";

import { fakeProbe, type FakeProbe } from "../../src/proc/process-probe-fake";

// The process table an in-process install sees: this worker is the installer,
// and no other process is there.
export function installerProbe(): FakeProbe {
  const probe = fakeProbe();
  probe.start(process.pid, "installer started");
  return probe;
}

// The installed client's reply for tests that simulate process execution.
export function stagedClientOutput(opts: LaunchOpts): string {
  return path.basename(opts.bin) === "cc-candybar" &&
    typeof opts.environment === "object" &&
    opts.environment[PRINT_BUNDLE_ENV] === "1"
    ? printedBundle(path.resolve(path.dirname(opts.bin), "../dist/index.mjs"))
    : "";
}
