import fs from "node:fs";
import path from "node:path";

import { RSS_LIMIT_ENV } from "../../../src/daemon/limits";
import { waitForExit } from "../../../scripts/lib/daemon/wire";
import { prepareIsolatedDaemonEnv } from "../../helpers/spawn-isolated-daemon";
import { daemonPool, spawnTestDaemon } from "../../helpers/spawn-test-daemon";
import { daemonAt, HAND_RUN_SOURCE } from "../../../scripts/lib/daemon/process";

// [LAW:behavior-not-structure] The claim under test is an ORDERING of the real
// binary's boot: a malformed memory budget is refused through daemon.log before
// any resource is committed. The grammar itself is vector-tested in
// daemon-limits.test.ts; this drives the daemon and reads what it left behind.
test("a malformed budget is refused through daemon.log before any resource is committed", async () => {
  const iso = prepareIsolatedDaemonEnv("ccb-boot");
  const { child } = await spawnTestDaemon(
    { ...iso.env, [RSS_LIMIT_ENV]: "512MB" },
    daemonPool,
    HAND_RUN_SOURCE,
  );
  const exit = await waitForExit(child);
  expect(exit.code).toBe(1);
  const log = fs.readFileSync(path.join(iso.stateDir, "daemon.log"), "utf8");
  expect(log).toMatch(
    /\[error\] refusing to boot: Error: CC_CANDYBAR_RSS_LIMIT_MB must be a positive integer \(MB\), got "512MB"/,
  );
  expect(log).not.toMatch(/daemon up/);
  expect(fs.existsSync(iso.sockPath)).toBe(false);
});

// [LAW:single-enforcer] A throw anywhere in the boot takes the death funnel: it
// lands in index.ts's catch otherwise, whose stderr the detached spawn discards.
test("an unsafe socket parent is refused through daemon.log", async () => {
  const iso = prepareIsolatedDaemonEnv("ccb-boot-parent");
  const parent = path.dirname(iso.sockPath);
  fs.chmodSync(parent, 0o755);
  const { child } = await spawnTestDaemon(iso.env);
  const exit = await waitForExit(child);
  expect(exit.code).toBe(1);
  const log = fs.readFileSync(path.join(iso.stateDir, "daemon.log"), "utf8");
  expect(log).toMatch(
    /\[error\] refusing to boot: Error: directory has unsafe permissions[^]*\n\s+at /,
  );
  expect(log).not.toMatch(/daemon up/);
});

// [LAW:no-silent-failure] A lease that cannot be written leaves the
// predecessor's on disk, so the boot is refused at the write, with its reason,
// rather than serving until the ownership self-check calls it displaced. A
// directory where the lease goes makes the rename over it fail.
test("a lease that cannot be written is refused through daemon.log", async () => {
  const iso = prepareIsolatedDaemonEnv("ccb-boot-lease");
  fs.mkdirSync(`${iso.sockPath}.lease`);
  const { child } = await spawnTestDaemon(iso.env);
  const exit = await waitForExit(child);
  expect(exit.code).toBe(1);
  const log = fs.readFileSync(path.join(iso.stateDir, "daemon.log"), "utf8");
  expect(log).toMatch(
    /\[error\] refusing to boot: Error: lease write failed: /,
  );
  expect(log).not.toMatch(/daemon up/);
});

// [LAW:no-silent-failure] A daemon that cannot read its own start time could
// write no lease or registry entry that tells it from a process reusing its
// pid, so the boot is refused with the reason. Fail the kernel read
// independently of the platform and the commands installed on the machine.
test("a daemon that cannot read its own start time is refused through daemon.log", async () => {
  const iso = prepareIsolatedDaemonEnv("ccb-boot-start");
  const { child } = await spawnTestDaemon(
    iso.env,
    daemonPool,
    daemonAt(path.resolve(__dirname, "../../fixtures/boot-unreadable.ts")),
  );
  const exit = await waitForExit(child);
  expect(exit.code).toBe(1);
  const log = fs.readFileSync(path.join(iso.stateDir, "daemon.log"), "utf8");
  expect(log).toMatch(
    /\[error\] refusing to boot: Error: cannot read this process's own start time: /,
  );
  expect(log).toContain("process record unavailable");
  expect(log).not.toMatch(/daemon up/);
});
