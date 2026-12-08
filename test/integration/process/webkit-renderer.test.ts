// Exercise the packaged page against the real daemon and WebKit process tree.
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { daemonArgs } from "../../../src/daemon/acquire";
import { TEST_ENV } from "../../helpers/session-environment";
import {
  manifestOf,
  rendererAssetName,
  RUNTIME_MANIFEST,
} from "../../../src/install/renderer-asset";
import { PROTOCOL_VERSION } from "../../../src/daemon/foundations/protocol";
import { linksOf } from "../../../src/click/read";
import { textOf } from "../../../src/render/frame";
import { endpointOf } from "../../../scripts/lib/daemon/wire";
import { chargeProbe } from "../../../src/daemon/memory-report";
import { processLauncher } from "../../helpers/host";
import {
  clickAnswer,
  frameRequest,
  renderBody,
} from "../../helpers/daemon-e2e";
import { sendDaemonRequest } from "../../helpers/daemon-request";
import { spawnIsolatedDaemon } from "../../helpers/spawn-isolated-daemon";
import { eventually, testDir } from "../../helpers/test-end";

function stageBundle(root: string): string {
  const bundle = path.join(root, "dist", "index.mjs");
  const manifest = manifestOf(
    fs.readFileSync(path.resolve("dist", RUNTIME_MANIFEST), "utf8"),
  );
  if (!manifest) throw new Error("incomplete test bundle");
  fs.mkdirSync(path.dirname(bundle));
  for (const name of [
    "index.mjs",
    rendererAssetName(manifest.renderer),
    RUNTIME_MANIFEST,
  ])
    fs.copyFileSync(path.resolve("dist", name), path.join(root, "dist", name));
  return bundle;
}

(process.platform === "darwin" ? test : test.skip)(
  "one named bundle serves two WebKit terminals and a Node terminal across GUI replacement and a live engine change",
  async () => {
    const root = testDir("ccb-wk-engine-");
    const bundle = stageBundle(root);
    const helperPath = path.join(root, "bin", "cc-candybar-window");
    // Existing checkout builds are verified by the same script as packaging.
    execFileSync("bar-window-native/build.sh", ["bin/cc-candybar-window"]);
    fs.mkdirSync(path.dirname(helperPath));
    fs.copyFileSync(path.resolve("bin/cc-candybar-window"), helperPath);
    fs.cpSync(
      path.resolve("dist/bar-window"),
      path.join(root, "dist/bar-window"),
      { recursive: true },
    );
    const config = (name: string, engine: string, renderer = "native") => {
      const file = path.join(root, name + ".json");
      fs.writeFileSync(
        file,
        JSON.stringify({
          globals: { renderer, nativeEngine: engine },
          variables: { marker: { kind: "input", path: "model.display_name" } },
          segments: { engineTest: { template: "{{ .marker }}" } },
          root: { h: ["engineTest", "settings"] },
        }),
      );
      return file;
    };
    const page = config("page", "webkit"),
      node = config("node", "node");
    const daemon = await spawnIsolatedDaemon("ccb-wk-host", (env) => ({
      bin: process.execPath,
      args: daemonArgs(path.resolve("dist/index.mjs"), env),
    }));
    const draw = async (sid: string, file: string, nonce: string) => {
      const body = renderBody(sid, root, {}, ["cc-candybar", "--config", file]);
      const frame = await frameRequest(daemon.sockPath, {
        ...body,
        client: { kind: "node", bundle, source: null },
        env: { ...TEST_ENV, CC_CANDYBAR_NAME: "worktree" },
        hookData: {
          ...body.hookData,
          model: { id: "test", display_name: nonce },
        },
      });
      return {
        text: textOf(frame),
        urls: linksOf(frame).map((link) => link.url),
      };
    };
    const observed = async (
      sid: string,
      file: string,
      nonce: string,
      name: string,
    ) => {
      const answer = await draw(sid, file, nonce);
      expect(answer.text).toContain(nonce);
      expect(answer.urls.some((url) => url.includes("/" + name + "/"))).toBe(
        true,
      );
    };
    const pid = async (name: string) => {
      const response = await sendDaemonRequest(daemon.sockPath, {
        v: PROTOCOL_VERSION,
        kind: "stats",
      });
      if (!response.ok || !("stats" in response))
        throw new Error(JSON.stringify(response));
      const reported = response.stats.renderers.find(
        (r) => r.name === name,
      )?.process;
      if (reported?.kind !== "process")
        throw new Error("no process for " + name);
      return reported.memory.pid;
    };
    try {
      await observed("one", page, "first-webkit", "worktree~webkit");
      await observed("two", page, "other-webkit", "worktree~webkit");
      const previous = (await draw("two", page, "before-switch")).urls.find(
        (url) => url.includes("/worktree~webkit/"),
      );
      if (!previous) throw new Error("missing WebKit presentation origin");
      await observed("local", node, "first-node", "worktree");
      const helper = await pid("worktree~webkit"),
        independent = await pid("worktree");
      const owner = {
        pid: helper,
        engine: "webkit",
        usage: { kind: "unread", why: "no JavaScriptCore heap measurement" },
      } as const;
      const measure = await chargeProbe(processLauncher, "darwin")([owner]);
      expect(measure(owner)).toMatchObject({
        kind: "charged",
        measure: "webkit_phys_footprint",
        bytes: expect.any(Number),
      });
      // Remove only this fixture's executable. The supervisor can retry, but
      // no replacement can serve during the independent Node observation.
      fs.renameSync(helperPath, helperPath + ".held");
      process.kill(helper, "SIGKILL");
      await observed("local", node, "node-during-recovery", "worktree");
      expect(await pid("worktree")).toBe(independent);
      const unavailable =
        /renderer worktree~webkit.*(?:down|disconnected|SIGKILL)/s;
      await expect(draw("one", page, "while-down")).rejects.toThrow(
        unavailable,
      );
      fs.renameSync(helperPath + ".held", helperPath);
      await eventually(
        async () => {
          const answer = await draw("one", page, "fresh-after-restart").catch(
            (reason: unknown) => {
              if (unavailable.test(String(reason)))
                return { text: "", urls: [] };
              throw reason;
            },
          );
          return (
            answer.text.includes("fresh-after-restart") &&
            answer.urls.some((url) => url.includes("/worktree~webkit/"))
          );
        },
        () => "the replacement answers fresh terminal input from WebKit",
      );
      const replacement = await pid("worktree~webkit");
      expect(replacement).not.toBe(helper);
      const windowConfig = config("window", "webkit", "web");
      const panel = (pattern: RegExp) =>
        eventually(
          () =>
            pattern.test(
              fs.readFileSync(endpointOf(daemon.sockPath).log, "utf8"),
            ),
          () => "the attached page reports " + pattern,
        );
      await observed(
        "one",
        windowConfig,
        "with-attached-panel",
        "worktree~webkit",
      );
      await panel(/panel sid="one" content rows=[1-9]/);
      await observed("one", page, "closing-panel", "worktree~webkit");
      await panel(/panel sid="one" detached/);
      await observed("one", page, "without-panel", "worktree~webkit");
      expect(await pid("worktree~webkit")).toBe(replacement);
      config("page", "node");
      await eventually(
        async () => {
          const answer = await draw("two", page, "live-rebind");
          return (
            answer.text.includes("live-rebind") &&
            answer.urls.some((url) => url.includes("/worktree/"))
          );
        },
        () => "the existing terminal switches back to Node",
      );
      const stale = await clickAnswer(daemon.sockPath, previous);
      expect(stale.ok).toBe(false);
      expect(JSON.stringify(stale)).toContain(
        "switched from renderer worktree~webkit to worktree",
      );
    } catch (error) {
      throw new Error(
        String(error) +
          "\n" +
          fs
            .readFileSync(endpointOf(daemon.sockPath).log, "utf8")
            .split("\n")
            .slice(-45)
            .join("\n"),
      );
    }
  },
  120000,
);

test("an unavailable GUI preserves the selected binding until its config changes back to Node", async () => {
  const root = testDir("ccb-no-gui-");
  const bundle = stageBundle(root);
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
  const daemon = await spawnIsolatedDaemon("ccb-no-gui", (env) => ({
    bin: process.execPath,
    args: daemonArgs(path.resolve("dist/index.mjs"), env),
  }));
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
