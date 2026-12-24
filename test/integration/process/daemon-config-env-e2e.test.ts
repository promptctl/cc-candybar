import { writeFileSync } from "node:fs";
import path from "node:path";

import { TEST_ENV } from "../../helpers/session-environment";
import { sendDaemonRequest } from "../../helpers/daemon-request";
import { renderBody } from "../../helpers/daemon-e2e";
import { prepareIsolatedDaemonEnv, spawnDaemonWithEnv } from "../../helpers/spawn-isolated-daemon";
import { testDir } from "../../helpers/test-end";
import { renderRequestOf } from "../../../scripts/lib/daemon/requests";

jest.setTimeout(30_000);

// A real daemon, spawned without CC_CANDYBAR_CONFIG, over its socket.
describe("brandon-config-5g8: a running daemon refuses an isolation request that names no config", () => {
  let sockPath: string;
  let projectDir: string;
  let override: string;

  beforeAll(async () => {
    const prepared = prepareIsolatedDaemonEnv("cc-candybar-config-env-e2e");
    ({ sockPath } = prepared);
    delete prepared.env.CC_CANDYBAR_CONFIG;
    projectDir = testDir("cc-candybar-config-env-e2e-project-");
    override = path.join(projectDir, "override.json5");
    writeFileSync(
      override,
      `{ segments: { a: { template: 'OVERRIDE-WINS' } }, root: { h: ['a'] } }`,
    );
    await spawnDaemonWithEnv(prepared.env);
  });

  test.each([
    { args: ["--config-only"], problem: "--config-only needs a path" },
    { args: ["--config-only", ""], problem: "--config-only needs a path" },
    {
      args: ["--config", "--config-only", "override.json5"],
      problem: "--config names no file before --config-only",
    },
  ])("invalid isolation request $args is refused instead of using the session's CC_CANDYBAR_CONFIG", async ({ args, problem }) => {
    const body = renderBody(
      "cfg-invalid-only",
      projectDir,
      { env: { ...TEST_ENV, CC_CANDYBAR_CONFIG: override } },
      ["cc-candybar", ...args],
    );
    const response = await sendDaemonRequest(sockPath, {
      ...renderRequestOf(body),
    });
    expect(response).toMatchObject({ ok: false, error: expect.stringContaining(problem) });
  });
});
