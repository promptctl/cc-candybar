import path from "node:path";
import fs from "node:fs";
import {
  parseClaudeSettings,
  readClaudeSettingsText,
} from "../../src/claude-settings-read";
import { printedBundle, PRINT_BUNDLE_ENV } from "../../src/cli-flags";
import { checkStatusLines } from "../../src/install/record";
import { absentFrom, installTargetsFor } from "../../src/install/targets";
import type { RecordWorld } from "../../src/install/world";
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

// Exercise the real command probes in a fixture with settings already in
// place. Publication and the host record are tested by the installer suite.
export async function checkConfiguredClients(bundle: string, world: RecordWorld) {
  const targets = installTargetsFor(world)
    .filter((target) => absentFrom(target) === null)
    .map((target) => {
    const file = target.settingsFile;
    const text = readClaudeSettingsText(file);
    const level =
      text === null
        ? null
        : target.level(file, parseClaudeSettings(file, text).document);
    return { target, statusLine: target.sessionStatusLine(level) };
  });
  return checkStatusLines(fs.realpathSync(bundle), targets, world);
}
