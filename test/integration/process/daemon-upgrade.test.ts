import fs from "node:fs";
import net from "node:net";
import { once } from "node:events";
import path from "node:path";
import { decodeAnsi } from "@promptctl/rich-js";
import { daemonAt } from "../../../scripts/lib/daemon/process";
import { renderRequestOf } from "../../../scripts/lib/daemon/requests";
import { isConnectable } from "../../../scripts/lib/daemon/wire";
import { BUNDLE } from "../../../scripts/bench/environment";
import { hostOf } from "../../../scripts/lib/host";
import {
  PROTOCOL_VERSION as v,
  FRAME_HEADER_BYTES,
  encodeFrame,
  makeFrameReader,
  parseResponse,
  type Response,
} from "../../../src/daemon/foundations/protocol";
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
      variables: { watched: { kind: "env", name: "UPGRADE_VALUE" } },
      segments: {
        proof: {
          template:
            '{{ .model.display_name }} {{ .watched }} {{ menu "applyStyle" "▸" "▾" }}',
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
      env: {
        ...request.env,
        CC_CANDYBAR_NAME: "worktree",
        UPGRADE_VALUE: `env-${marker}`,
      },
      client: { kind: "node" as const, bundle: BUNDLE, source: null },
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
  // The native client writes its header and body separately. Keep that
  // connection on the original listener as the successor becomes ready.
  const split = net.connect(sockPath);
  atTestEnd("the split poll", () => {
    split.destroy();
  });
  await once(split, "connect");
  const frame = encodeFrame({
    ...renderRequestOf(ask("split")),
    encoding: "ansi",
  });
  split.write(frame.subarray(0, FRAME_HEADER_BYTES));
  gate.release();
  await eventually(
    () => fs.existsSync(path.join(stateDir, "draining")),
    "the ready replacement to wait for the pending poll",
  );
  expect(lease()).toMatchObject({ kind: "owned", pid });
  const received = new Promise<Response>((resolve, reject) => {
    split.on(
      "data",
      makeFrameReader((reply) => {
        resolve(parseResponse(reply));
        return "done";
      }, reject),
    );
    split.once("error", reject);
    split.once("close", () => reject(new Error("split poll lost")));
  });
  split.write(frame.subarray(FRAME_HEADER_BYTES));
  expect(await received).toMatchObject({
    ok: true,
    output: expect.stringContaining("split"),
  });
  split.destroy();
  await eventually(() => owner.child.exitCode === 0, "a successful handover");
  const after = await answer("latest");
  expect(after).toContain("latest env-latest");
  expect(after).toContain("▾");
  const stats = await sendDaemonRequest(sockPath, { v, kind: "stats" });
  if (!stats.ok || !("stats" in stats)) throw new Error("missing host stats");
  expect(stats.stats.pid).not.toBe(pid);
  expect(lease()).toMatchObject({ kind: "owned", pid: stats.stats.pid });
});
