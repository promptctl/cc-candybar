import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { daemonAt, sourceCommand } from "../../../scripts/lib/daemon/process";
import { until } from "../../../scripts/lib/until";
import { hostOf } from "../../../scripts/lib/host";
import { hostBundlePath, spawnCooldownPath } from "../../../src/daemon/paths";
import { render } from "../../helpers/daemon-e2e";
import { seedHostBundle } from "../../helpers/host-bundle";
import {
  prepareIsolatedDaemonEnv,
  spawnDaemonWithEnv,
} from "../../helpers/spawn-isolated-daemon";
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

test("an install ends an active host and the next statusline launches the recorded build", async () => {
  const { env, sockPath, stateDir } =
    prepareIsolatedDaemonEnv("cc-candybar-update");
  const host = hostOf(env);
  const entry = path.resolve(
    __dirname,
    "../../fixtures/daemon-binary-check.ts",
  );
  seedHostBundle(host, entry);
  fs.utimesSync(hostBundlePath(host), 1, 1);
  const daemon = await spawnDaemonWithEnv(env, daemonAt(entry));
  await render(sockPath, "before-install", stateDir);

  // A stand-in bundle records every invocation and exits without leaving a
  // detached daemon behind. Only the statusline should ever invoke it.
  const bundle = path.join(stateDir, "new.mjs");
  const calls = path.join(stateDir, "calls");
  fs.writeFileSync(
    bundle,
    `import fs from "node:fs";
    fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + "\\n");`,
  );
  seedHostBundle(host, bundle);
  expect(await daemon.stop("SIGUSR2")).toEqual({ code: 0, signal: null });
  expect(fs.existsSync(calls)).toBe(false);

  const [bin, ...args] = sourceCommand();
  const result = spawnSync(bin, args, {
    input: JSON.stringify({
      session_id: "after-install",
      cwd: stateDir,
      workspace: { current_dir: stateDir },
    }),
    env,
    timeout: 20_000,
  });
  expect(result.error).toBeUndefined();
  await until(
    () => fs.existsSync(calls) && fs.statSync(calls).size > 0,
    "the recorded bundle ran",
    5000,
  );
  expect(fs.readFileSync(calls, "utf8")).toBe('["daemon"]\n');
}, 30_000);
