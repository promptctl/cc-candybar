import fs from "node:fs";
import path from "node:path";
import { daemonArgs } from "../../../src/daemon/acquire";
import { PROTOCOL_VERSION } from "../../../src/daemon/foundations/protocol";
import { RENDER_TIMED_OUT } from "../../../src/outcome-plan";
import { textOf } from "../../../src/render/frame";
import { permanentGlyphText } from "../../../src/render/error-glyph";
import {
  atBarStop,
  startBar,
  type BarSession,
} from "../../../scripts/lib/drive-bar";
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
import { rendererBootGate } from "../../helpers/renderer-boot-gate";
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
    const requestedSsh = process.env.CANDYBAR_RESTART_SSH;
    if (requestedSsh !== undefined && requestedSsh !== "localhost")
      throw new Error(
        "CANDYBAR_RESTART_SSH must name localhost for the isolated socket and bundle",
      );
    const loopback = requestedSsh === "localhost";
    // Hold the replacement before it can answer in the ordinary test suite.
    // The real SSH capture measures the supervisor's natural restart time.
    const useGate = route === "independent" && !loopback;
    const entry = useGate ? path.join(root, "held-renderer.mjs") : BUNDLE;
    const gate = useGate
      ? await rendererBootGate(entry, BUNDLE, path.join(root, "boot.sock"))
      : undefined;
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
          (e) => ({ bin: process.execPath, args: daemonArgs(entry, e) }),
        );
        socket = daemon.sockPath;
        hostPid = daemon.child.pid;
        return {
          target: socket,
          removeDirectories: atBarStop,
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
    const replies: {
      sent: number;
      ended: number;
      marker: string;
      fresh: boolean;
      output: string;
    }[] = [];
    const evidence: Record<string, unknown> = {
      route,
      loopback,
      hostPid,
      sourceDigest: before.sourceDigest,
      replies,
    };
    const hostLog = () => fs.readFileSync(endpointOf(socket).log, "utf8");
    const prefix = process.env.CANDYBAR_RESTART_TRACE;
    if (prefix)
      atTestEnd("renderer recovery evidence", () => {
        fs.writeFileSync(
          `${prefix}.${route}.json`,
          JSON.stringify({ ...evidence, hostLog: hostLog() }, null, 2),
          { flag: "wx" },
        );
      });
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
    let stop = false,
      failure: unknown;
    const polling = (async () => {
      for (let i = 1; !stop; i++) {
        const sent = Date.now();
        const answer = await terminal.request(i);
        replies.push({ ...answer, sent, ended: Date.now() });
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
      Object.assign(evidence, { confirmation, editing });
      expect(confirmation).toContain("⟲ reset all?");
      expect(confirmation).toContain("padding 2");
      expect(confirmation).toContain("c1 ▾");
      const armed = await stats();
      expect(armed.renderers.map((r) => r.name).sort()).toEqual(
        route === "shared" ? ["main"] : ["main", "ssh-probe"],
      );
      const original = childOf(armed, "main");
      const sshPid = childOf(
        armed,
        route === "independent" ? "ssh-probe" : "main",
      );
      expect(sshPid).toBeDefined();
      expect(sshPid === original).toBe(route === "shared");
      if (!original || original === hostPid)
        throw new Error("private renderer PID unavailable");
      const killed = Date.now();
      Object.assign(evidence, { original, sshPid, killed });
      gate?.hold();
      process.kill(original, "SIGKILL");
      if (gate) {
        try {
          await gate.held();
          const waiting = Date.now();
          await waitFor(
            () => replies.some((r) => r.sent > waiting && r.fresh),
            "independent reply while the replacement cannot serve",
          );
        } finally {
          gate.release();
        }
      }
      let replacement: number | undefined;
      await eventually(async () => {
        replacement = childOf(await stats(), "main");
        return !!replacement && replacement !== original;
      }, "replacement renderer on the same host");
      const restored = Date.now();
      Object.assign(evidence, { replacement, restored });
      const held = textOf(await confirm.render());
      const draft = textOf(await edit.render());
      Object.assign(evidence, { held, draft });
      expect(held).toContain("⟲ reset all?");
      expect(held).toContain("padding 2");
      expect(held).toContain("c1 ▾");
      // A child failure adds a warning badge. Existing user choices and the
      // unsaved layout still occupy the same rows in the replacement's view.
      expect(draft.split("\n").slice(1)).toEqual(editing.split("\n").slice(1));
      expect(draft).toContain("✓ save");
      expect(draft).toContain("☑ Live View");
      const afterConfirm = await clickThrough(confirm, CONFIRMATION.after);
      evidence.afterConfirm = afterConfirm;
      expect(afterConfirm[0]).toContain("padding 1");
      expect(afterConfirm[1]).not.toContain("menu timeout");
      const afterEdit = await clickThrough(edit, UNSAVED_EDIT.after);
      evidence.afterEdit = afterEdit;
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
      const warm = replies.slice(replies.findIndex((r) => r.fresh));
      if (route === "independent") {
        expect(childOf(await stats(), "ssh-probe")).toBe(sshPid);
        const missed = warm.filter((r) => !r.fresh);
        if (loopback) expect(missed).toEqual([]);
        for (const miss of missed) {
          // The local suite shares CPUs with other process tests. A public
          // client deadline can expire. Renderer failures or stale successes
          // on the independent route always violate the recovery contract.
          expect(miss.output).toContain(RENDER_TIMED_OUT);
          expect(miss.output).not.toMatch(/nonce-\d+-end/);
        }
        // A reply straddling the entire outage could have waited for recovery.
        // Bound the interval by the supervisor's own loss and readiness events.
        const log = hostLog();
        const eventTime = (pattern: RegExp) => {
          const stamp = log.match(pattern)?.[1];
          if (!stamp) throw new Error("missing renderer event: " + pattern);
          return Date.parse(stamp);
        };
        const down = eventTime(
          /^(\S+) \[warn\] renderer main\[1\] killed by SIGKILL/m,
        );
        const up = eventTime(
          /^(\S+) \[info\] renderer main\[2\] started pid=/m,
        );
        Object.assign(evidence, { down, up });
        expect(warm.some((r) => r.sent > down && r.ended < up)).toBe(true);
      } else {
        expect(warm.some((r) => r.sent <= restored && r.ended >= killed)).toBe(
          true,
        );
        // A context or config failure carries its stage in the statusline.
        // The failure wraps to the terminal, so compare its words.
        const words = (printed: string) =>
          printed
            .replace(/\x1b\[[0-9;]*m/g, "")
            .split(/\s+/)
            .filter(Boolean)
            .join(" ");
        const interrupted = ["its context turn: ", "its config turn: "].map(
          (stage) =>
            permanentGlyphText({
              kind: "permanent",
              cause: "render_failed",
              message: `renderer main: ${stage}renderer main killed by SIGKILL`,
            }),
        );
        for (const reply of warm.filter((r) => !r.fresh)) {
          expect(reply.output).not.toMatch(/nonce-\d+-end/);
          // A request already inside the child at SIGKILL receives the
          // supervisor's exact exit reason. A later one sees the down phase.
          if (
            !reply.output.includes(RENDER_TIMED_OUT) &&
            !interrupted.includes(words(reply.output))
          )
            expect(words(reply.output)).toMatch(
              /renderer main (?:is down|ended|killed by SIGKILL)/,
            );
        }
      }
    } finally {
      stop = true;
      await polling;
    }
  },
  60_000,
);
