import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { sourceCommand } from "../../../scripts/lib/daemon/process";
import { hostOf } from "../../../scripts/lib/host";
import { spawnCooldownPath } from "../../../src/daemon/paths";
import { prepareIsolatedDaemonEnv } from "../../helpers/spawn-isolated-daemon";
import { testDir } from "../../helpers/test-end";

// [LAW:behavior-not-structure] A statusline client finds no host and no
// install record, through the same path production takes: a real client
// process and no test hook.

test("a client that finds no host and no install record says to run the install, and spawns nothing", () => {
  const prepared = prepareIsolatedDaemonEnv("cc-candybar-hb");
  const cwd = testDir("cc-candybar-hb-cwd-");
  const [bin, ...args] = sourceCommand();
  const result = spawnSync(bin, args, {
    input: JSON.stringify({
      session_id: "host-bundle",
      cwd,
      workspace: { current_dir: cwd },
    }),
    env: prepared.env,
    encoding: "utf8",
    timeout: 20_000,
  });
  expect(result.error).toBeUndefined();

  // The backup statusline of the tick's hook, which names only its
  // directory, then the failure's line under it.
  const [backup, line] = result.stdout.split("\n");
  expect(backup).toBe(path.basename(cwd));
  expect(line).toContain("no host bundle recorded");
  expect(line).toContain("cc-candybar install");
  expect(fs.existsSync(spawnCooldownPath(hostOf(prepared.env)))).toBe(false);
});
