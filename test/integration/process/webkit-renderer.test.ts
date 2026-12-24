// The daemon's binding of a session to a WebKit renderer when no WebKit
// renderer can start.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { SOURCE_SCRIPT } from "../../../scripts/lib/daemon/process";
import { TEST_ENV } from "../../helpers/session-environment";
import { PROTOCOL_VERSION } from "../../../src/daemon/foundations/protocol";
import { linksOf } from "../../../src/click/read";
import { textOf } from "../../../src/render/frame";
import { frameRequest, renderBody } from "../../helpers/daemon-e2e";
import { sendDaemonRequest } from "../../helpers/daemon-request";
import { spawnIsolatedDaemon } from "../../helpers/spawn-isolated-daemon";
import { eventually, testDir } from "../../helpers/test-end";

test("an unavailable GUI preserves the selected binding until its config changes back to Node", async () => {
  const root = testDir("ccb-no-gui-");
  // The renderer's entry in a directory of its own, with no window helper
  // beside it or in a package it can resolve: no WebKit renderer can start.
  // It runs the source under the daemon's own node flags, the loader's among
  // them.
  const bundle = path.join(root, "entry", "index.mjs");
  fs.mkdirSync(path.dirname(bundle));
  fs.writeFileSync(
    bundle,
    `await import(${JSON.stringify(pathToFileURL(SOURCE_SCRIPT).href)});\n`,
  );
  const config = path.join(root, "bar.json");
  const select = (engine: string) =>
    fs.writeFileSync(
      config,
      JSON.stringify({
        globals: { nativeEngine: engine },
        segments: { mark: { template: "terminal is fresh" } },
        root: { h: ["mark"] },
      }),
    );
  select("webkit");
  const daemon = await spawnIsolatedDaemon("ccb-no-gui");
  const ask = () =>
    frameRequest(daemon.sockPath, {
      ...renderBody("headless", root, {}, ["cc-candybar", "--config", config]),
      client: { kind: "node", bundle, source: null },
      env: { ...TEST_ENV, CC_CANDYBAR_NAME: "remote" },
    });
  const down =
    /renderer remote~webkit.*(?:down|requires a macOS GUI|Missing cc-candybar-window)/s;
  await expect(ask()).rejects.toThrow(down);
  select("node");
  await eventually(async () => {
    try {
      return textOf(await ask()).includes("terminal is fresh");
    } catch (reason) {
      if (down.test(String(reason))) return false;
      throw reason;
    }
  }, "the headless session can change its binding with the GUI still unavailable");
  const answer = await ask();
  const response = await sendDaemonRequest(daemon.sockPath, {
    v: PROTOCOL_VERSION,
    kind: "stats",
  });
  if (!response.ok || !("stats" in response))
    throw new Error(JSON.stringify(response));
  expect(
    response.stats.renderers.map((renderer) => renderer.name),
  ).not.toContain("remote~webkit");
  expect(linksOf(answer).some((link) => link.url.includes("/remote/"))).toBe(
    true,
  );
}, 60000);
