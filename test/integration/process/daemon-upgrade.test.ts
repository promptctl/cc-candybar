import fs from "node:fs";
import path from "node:path";
import { decodeAnsi } from "@promptctl/rich-js";
import { daemonAt } from "../../../scripts/lib/daemon/process";
import { isConnectable } from "../../../scripts/lib/daemon/wire";
import { BUNDLE } from "../../../scripts/bench/environment";
import { hostOf } from "../../../scripts/lib/host";
import { PROTOCOL_VERSION as v } from "../../../src/daemon/foundations/protocol";
import { leasePathFor } from "../../../src/daemon/paths";
import { readLease } from "../../../src/daemon/socket-lease";
import {
  ansiAnswer,
  click,
  frameRequest,
  linkTo,
  renderBody,
} from "../../helpers/daemon-e2e";
import { sendDaemonRequest } from "../../helpers/daemon-request";
import { seedHostBundle } from "../../helpers/host-bundle";
import { rendererBootGate } from "../../helpers/renderer-boot-gate";
import {
  prepareIsolatedDaemonEnv,
  spawnDaemonWithEnv,
} from "../../helpers/spawn-isolated-daemon";
import { atTestEnd, eventually } from "../../helpers/test-end";

jest.setTimeout(60_000);

test("a broken install keeps serving, then a prepared upgrade takes fresh polls and the last click", async () => {
  const { env, sockPath, root, stateDir } = prepareIsolatedDaemonEnv("up");
  const host = hostOf(env);
  const config = path.join(root, "bar.json");
  fs.writeFileSync(
    config,
    JSON.stringify({
      actions: { applyStyle: { set: "style", from: "styles" } },
      segments: {
        proof: {
          template: '{{ .model.display_name }} {{ menu "applyStyle" "▸" "▾" }}',
        },
      },
      root: { h: ["proof"] },
    }),
  );
  const ask = (marker: string) => {
    const request = renderBody("upgrade", root, { termCols: 140 }, [
      "cc-candybar",
      "--config",
      config,
    ]);
    return {
      ...request,
      hookData: {
        ...request.hookData,
        model: { id: "claude-opus-4-7", display_name: marker },
      },
    };
  };
  const answer = async (marker: string) =>
    decodeAnsi(await ansiAnswer(sockPath, ask(marker))).plain;
  const entry = path.join(root, "replacement.mjs");
  const gate = await rendererBootGate(
    entry,
    BUNDLE,
    path.join(root, "boot.sock"),
  );
  gate.hold();
  seedHostBundle(host, BUNDLE);
  const owner = await spawnDaemonWithEnv(
    env,
    daemonAt(path.resolve(__dirname, "../../fixtures/upgrade-daemon.ts")),
  );
  atTestEnd("the detached replacement", async () => {
    gate.release();
    if (await isConnectable(sockPath)) {
      await sendDaemonRequest(sockPath, { v, kind: "shutdown" });
      await eventually(
        async () => !(await isConnectable(sockPath)),
        "the upgraded listener to exit",
      );
    }
  });
  const first = await frameRequest(sockPath, ask("first"));
  const pid = owner.child.pid;
  const lease = () => readLease(leasePathFor(sockPath));
  const change = (file: string) => {
    seedHostBundle(host, file);
    owner.child.kill("SIGUSR2");
  };
  const broken = path.join(root, "broken.mjs");
  fs.writeFileSync(broken, 'throw new Error("incomplete upgrade");');
  change(broken);
  await eventually(
    () =>
      fs
        .readFileSync(path.join(stateDir, "daemon.log"), "utf8")
        .includes("upgrade failed"),
    "the failed replacement to disconnect",
  );
  expect(lease()).toMatchObject({ kind: "owned", pid });
  expect(await answer("still-here")).toContain("still-here");
  change(entry);
  await gate.held();
  expect(await answer("starting")).toContain("starting");
  expect(lease()).toMatchObject({ kind: "owned", pid });
  // This click is later than the snapshot. The fixture defers its file
  // until shutdown, so the private renderer opens with the old settings.
  await click(sockPath, linkTo(first, "▸"));
  gate.release();
  await eventually(() => owner.child.exitCode === 0, "a successful handover");
  const after = await answer("latest");
  expect(after).toContain("latest");
  expect(after).toContain("▾");
  const stats = await sendDaemonRequest(sockPath, { v, kind: "stats" });
  if (!stats.ok || !("stats" in stats)) throw new Error("missing host stats");
  expect(stats.stats.pid).not.toBe(pid);
  expect(lease()).toMatchObject({ kind: "owned", pid: stats.stats.pid });
});
