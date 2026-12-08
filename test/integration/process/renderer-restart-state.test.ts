import fs from "node:fs";
import path from "node:path";
import { daemonArgs } from "../../../src/daemon/acquire";
import { PROTOCOL_VERSION } from "../../../src/daemon/foundations/protocol";
import { textOf } from "../../../src/render/frame";
import { startBar, type BarSession } from "../../../scripts/lib/drive-bar";
import { endpointOf } from "../../../scripts/lib/daemon/wire";
import {
  BUNDLE,
  requireCurrentBundle,
} from "../../../scripts/bench/environment";
import {
  CONFIRMATION,
  RESTART_CONFIG,
  UNSAVED_EDIT,
} from "../../fixtures/renderer-restart";
import { sendDaemonRequest } from "../../helpers/daemon-request";
import { restartTerminal } from "../../helpers/restart-terminal";
import { WORKER_SHELL } from "../../helpers/session-environment";
import { spawnDaemonWithEnv } from "../../helpers/spawn-isolated-daemon";
import {
  atTestEnd,
  eventually,
  testChanges,
  testDir,
} from "../../helpers/test-end";

async function clickThrough(
  session: BarSession,
  steps: readonly (readonly [string, number?])[],
) {
  const frames = [];
  for (const [label, nth] of steps) {
    const answer = await session.click(label, nth);
    expect(answer.refused).toBeNull();
    frames.push(textOf(answer.rendered));
  }
  return frames;
}

test.each(["shared", "independent"] as const)(
  "the built host restores selections and unsaved editing with a %s terminal renderer",
  async (route) => {
    const root = fs.realpathSync(testDir("ccb-restore-"));
    const config = path.join(root, "bar.json5");
    fs.writeFileSync(config, RESTART_CONFIG);
    const terminalConfig = path.join(root, "terminal.json5");
    fs.writeFileSync(
      terminalConfig,
      JSON.stringify({
        variables: { modelName: { kind: "input", path: "model.display_name" } },
        segments: { marker: { template: "{{ .modelName }}" } },
        root: { h: ["marker"] },
      }),
    );
    let socket = "",
      hostPid: number | undefined,
      env: NodeJS.ProcessEnv = {};
    const bar = await startBar(
      {
        cwd: root,
        width: 200,
        rows: 60,
        config,
        ssh: false,
        shell: WORKER_SHELL,
      },
      async (isolated) => {
        env = isolated.env;
        const daemon = await spawnDaemonWithEnv(
          { ...process.env, ...env },
          (e) => ({ bin: process.execPath, args: daemonArgs(BUNDLE, e) }),
        );
        socket = daemon.sockPath;
        hostPid = daemon.child.pid;
        return {
          target: socket,
          stop: async () => {
            await daemon.stop();
          },
        };
      },
    );
    atTestEnd("restart bar", bar.stop);
    const stats = async () => {
      const response = await sendDaemonRequest(socket, {
        v: PROTOCOL_VERSION,
        kind: "stats",
      });
      if (!response.ok || !("stats" in response))
        throw new Error("no private host stats");
      expect(response.stats.pid).toBe(hostPid);
      return response.stats;
    };
    const confirm = bar.session("local-confirm"),
      edit = bar.session("local-edit");
    await confirm.render();
    await edit.render();
    const before = await stats();
    requireCurrentBundle(before.sourceDigest);
    expect(before.renderers).toHaveLength(1);
    const childOf = (snapshot: typeof before, name: string) => {
      const child = snapshot.renderers.find((r) => r.name === name)?.process;
      return child?.kind === "process" ? child.memory.pid : undefined;
    };
    const requestedSsh = process.env.CANDYBAR_RESTART_SSH;
    if (requestedSsh !== undefined && requestedSsh !== "localhost")
      throw new Error(
        "CANDYBAR_RESTART_SSH must name localhost for the isolated socket and bundle",
      );
    const loopback = requestedSsh === "localhost";
    const terminal = restartTerminal(
      root,
      terminalConfig,
      [process.execPath, BUNDLE],
      route === "independent" ? { ...env, CC_CANDYBAR_NAME: "ssh-probe" } : env,
      loopback,
    );
    atTestEnd("restart terminal shell", terminal.close);
    expect(await terminal.ready()).toBe("ready");
    const changes = testChanges();
    const replies: {
      sent: number;
      ended: number;
      marker: string;
      fresh: boolean;
      output: string;
    }[] = [];
    let stop = false,
      failure: unknown;
    const polling = (async () => {
      for (let i = 1; !stop; i++) {
        const sent = performance.now();
        const answer = await terminal.request(i);
        replies.push({ ...answer, sent, ended: performance.now() });
        changes.notify();
      }
    })().catch((err: unknown) => {
      failure = err;
      changes.notify();
    });
    const waitFor = async (when: () => boolean, what: string) => {
      await changes.waitFor(() => !!failure || when(), what);
      if (failure) throw failure;
    };
    try {
      await waitFor(
        () => replies.some((r) => r.fresh),
        "a fresh terminal statusline",
      );
      const confirmation = (
        await clickThrough(confirm, CONFIRMATION.before)
      ).at(-1)!;
      const editing = (await clickThrough(edit, UNSAVED_EDIT.before)).at(-1)!;
      expect(confirmation).toContain("⟲ reset all?");
      expect(confirmation).toContain("padding 2");
      expect(confirmation).toContain("c1 ▾");
      const armed = await stats();
      const original = childOf(armed, "main");
      const sshPid = childOf(
        armed,
        route === "independent" ? "ssh-probe" : "main",
      );
      expect(sshPid).toBeDefined();
      expect(sshPid === original).toBe(route === "shared");
      if (!original || original === hostPid)
        throw new Error("private renderer PID unavailable");
      const killed = performance.now();
      process.kill(original, "SIGKILL");
      let replacement: number | undefined;
      await eventually(async () => {
        replacement = childOf(await stats(), "main");
        return !!replacement && replacement !== original;
      }, "replacement renderer on the same host");
      const restored = performance.now();
      const held = textOf(await confirm.render());
      const draft = textOf(await edit.render());
      expect(held).toContain("⟲ reset all?");
      expect(held).toContain("padding 2");
      expect(held).toContain("c1 ▾");
      // A child failure adds a warning badge. Existing user choices and the
      // unsaved layout still occupy the same rows in the replacement's view.
      expect(draft.split("\n").slice(1)).toEqual(editing.split("\n").slice(1));
      expect(draft).toContain("✓ save");
      expect(draft).toContain("☑ Live View");
      const afterConfirm = await clickThrough(confirm, CONFIRMATION.after);
      expect(afterConfirm[0]).toContain("padding 1");
      expect(afterConfirm[1]).not.toContain("menu timeout");
      const afterEdit = await clickThrough(edit, UNSAVED_EDIT.after);
      expect(afterEdit[0]).toContain("↷");
      expect(afterEdit[1]).toContain("c1 ▾");
      expect(fs.readFileSync(bar.configPath, "utf8")).toBe(RESTART_CONFIG);
      await waitFor(
        () => replies.some((r) => r.sent >= restored && r.fresh),
        "fresh remote statusline after recovery",
      );
      stop = true;
      await polling;
      if (failure) throw failure;
      if (route === "independent") {
        expect(childOf(await stats(), "ssh-probe")).toBe(sshPid);
        const warm = replies.slice(replies.findIndex((r) => r.fresh));
        expect(warm.filter((r) => !r.fresh)).toEqual([]);
      }
      const trace = {
        route,
        sshPid,
        loopback,
        hostPid,
        original,
        replacement,
        killed,
        restored,
        confirmation,
        held,
        editing,
        draft,
        afterConfirm,
        afterEdit,
        replies,
        sourceDigest: before.sourceDigest,
        hostLog: fs.readFileSync(endpointOf(socket).log, "utf8"),
      };
      const output = process.env.CANDYBAR_RESTART_TRACE;
      if (output)
        fs.writeFileSync(
          `${output}.${route}.json`,
          JSON.stringify(trace, null, 2),
          { flag: "wx" },
        );
      expect(replies.some((r) => r.sent <= restored && r.ended >= killed)).toBe(
        true,
      );
    } finally {
      stop = true;
      await polling;
    }
  },
  60_000,
);
