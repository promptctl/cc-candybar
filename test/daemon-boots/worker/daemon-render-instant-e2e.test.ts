// [LAW:nothing-unseen] brandon-effects-2gka.m0t, measured on a daemon: a
// render request samples its clock once, the bar is drawn at that instant, and
// a session's first render's event — its `render sid=…` log line, which is
// always written — names it.

import { textOf } from "../../../src/render/frame";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { render } from "../../helpers/daemon-e2e";
import { startDaemon, type InWorkerDaemon } from "../../helpers/in-worker-daemon";
import { prepareIsolatedDaemonEnv } from "../../helpers/spawn-isolated-daemon";
import { drawRecords } from "../../helpers/renderers";

jest.setTimeout(30_000);

describe("a daemon render is drawn at the instant its request sampled, and logs it", () => {
  let removeTmpDirs: () => void;
  let projectDir: string;
  let config: string;
  let daemon: InWorkerDaemon;
  // Each request turn's record, the draw's half of its event: a draw the
  // client kept can go plainly and write no event.
  const draws = drawRecords();

  beforeAll(async () => {
    const prepared = prepareIsolatedDaemonEnv("cc-candybar-instant-e2e");
    ({ removeTmpDirs } = prepared);
    projectDir = mkdtempSync(path.join(os.tmpdir(), "cc-candybar-instant-e2e-"));
    config = path.join(projectDir, "epoch.json5");
    writeFileSync(
      config,
      `{ segments: { epoch: { template: 'EPOCH={{ unixEpoch now }}{{ date ".000" now }}' } }, root: { h: ['epoch'] } }`,
    );
    daemon = startDaemon(prepared.env, { renderer: draws.renderer });
  });

  afterAll(async () => {
    await daemon?.stop();
    rmSync(projectDir, { recursive: true, force: true });
    removeTmpDirs();
  });

  test("the bar's `now` and its draw's `at=` are one instant, inside the request", async () => {
    const sessionId = "instant-e2e-session";
    const before = Date.now() / 1000;
    const bar = textOf(
      await render(daemon, sessionId, projectDir, {}, [
        "cc-candybar",
        "--config",
        config,
      ]),
    );
    const after = Date.now() / 1000;

    const shown = bar.match(/EPOCH=(\d+\.\d{3})/)?.[1];
    // The reply's draw is the one whose instant the bar shows, to the
    // millisecond — which is the claim itself.
    const instants = draws.of(sessionId).map((record) => record.get("at"));

    expect(shown).toMatch(/^\d+\.\d{3}$/);
    expect(instants).toContain(shown);
    const at = Number(shown);
    expect(at).toBeGreaterThanOrEqual(Math.floor(before));
    expect(at).toBeLessThanOrEqual(after);
  });
});
