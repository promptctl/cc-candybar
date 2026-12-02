import fs from "node:fs";
import path from "node:path";

import { isConnectable } from "../../../scripts/lib/daemon/wire";
import { prepareIsolatedDaemonEnv } from "../../helpers/spawn-isolated-daemon";
import { spawnTestDaemon } from "../../helpers/spawn-test-daemon";
import { eventually } from "../../helpers/test-end";

// [LAW:behavior-not-structure] The unit tests in test/integration/daemon-acquire.test.ts call resetSpawnBackoff()
// directly — they pin its arithmetic but not its WIRING. This spawns a real
// daemon and drives it through an actual bind, so a regression that drops or
// reorders the resetSpawnBackoff() call inside server.ts's onListening (or
// drops the import) fails THIS test even though every one of those would still
// pass unmodified.
describe("resetSpawnBackoff wiring into onListening (integration: real daemon)", () => {
  jest.setTimeout(30_000);

  test("a real daemon bind deletes a pre-existing spawn.backoff streak file", async () => {
    const { env, sockPath, stateDir } =
      prepareIsolatedDaemonEnv("ccb-backoff-wire");
    const backoffPath = path.join(stateDir, "spawn.backoff");
    // Plant a streak as if several prior kicks failed to converge — the exact
    // state resetSpawnBackoff() must clear the moment this daemon binds.
    fs.writeFileSync(backoffPath, "3", { mode: 0o600 });

    await spawnTestDaemon(env);
    await eventually(() => isConnectable(sockPath), "the daemon's socket");
    // [LAW:no-ambient-temporal-coupling] Kernel connectability begins when
    // listen(2) completes — BEFORE the daemon's 'listening' JS callback
    // (where resetSpawnBackoff runs) has executed. An instant existsSync
    // here races that callback and loses on slow CI runners. The contract
    // is "a serving daemon promptly clears the streak", so await exactly
    // that: the file's disappearance, within a bounded budget.
    await eventually(
      () => !fs.existsSync(backoffPath),
      "the backoff wire's removal",
    );
  });
});
