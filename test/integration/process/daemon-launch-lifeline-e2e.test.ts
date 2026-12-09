// [LAW:types-are-the-program] brandon-unfiled-3248.86ga, measured on a REAL
// daemon: a `launch` child leads its own process group, so nothing aimed at
// the daemon reaches it, yet it dies with the daemon however the daemon ends —
// by its own shutdown, or by a SIGKILL that runs no cleanup at all. The
// lifeline's own cases are held by test/integration/proc/launch.test.ts.

import { writeFileSync } from "node:fs";
import path from "node:path";

import { renderBody } from "../../helpers/daemon-e2e";
import { renderRequestOf } from "../../../scripts/lib/daemon/requests";
import { heldGrandchild } from "../../helpers/held-grandchild";
import { sendDaemonRequest } from "../../helpers/daemon-request";
import {
  prepareIsolatedDaemonEnv,
  spawnDaemonWithEnv,
} from "../../helpers/spawn-isolated-daemon";
import { testDir } from "../../helpers/test-end";

jest.setTimeout(30_000);

describe("a launch child in flight dies with the daemon that launched it", () => {
  // The ticket's repro: a shell source whose command never answers while the
  // test runs, asked for once, so the daemon holds it in flight.
  test.each([
    ["its shutdown", "SIGTERM"],
    ["a SIGKILL", "SIGKILL"],
  ] as const)("ended by %s", async (_how, signal) => {
    await using child = await heldGrandchild();
    const projectDir = testDir("cc-candybar-lifeline-e2e-");
    const config = path.join(projectDir, "waiting.json5");
    writeFileSync(
      config,
      `{ variables: { doc: { kind: 'shell', command: ${JSON.stringify(child.command)}, cache: { never: true } } }, segments: { mark: { template: '{{ .doc }}' } }, root: { h: ['mark'] } }`,
    );
    const prepared = prepareIsolatedDaemonEnv("cc-candybar-lifeline-e2e");
    const daemon = await spawnDaemonWithEnv(prepared.env);
    await sendDaemonRequest(
      prepared.sockPath,
      {
        ...renderRequestOf(
          renderBody("lifeline-e2e", projectDir, {}, [
            "cc-candybar",
            "--config",
            config,
          ]),
        ),
      },
    );
    await child.started();
    await daemon.stop(signal);
    await child.ended();
  });
});
