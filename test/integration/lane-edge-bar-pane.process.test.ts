import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { productionBarPaneEdge } from "../../src/daemon/lane-edge";
import type { AsyncLaunchOpts, LaunchResult } from "../../src/proc/launcher";
import { SERVER_REPLACED } from "../../src/tmux-hint";
import { unscriptedLauncher } from "../helpers/scripted-launcher";
import { testDir } from "../helpers/test-end";
import { tmuxCall } from "../helpers/tmux-guard";

const source = {
  socket: "/fixture/tmux.sock",
  pane: "%0",
  server: 31,
  truecolor: null,
};
const host = {
  node: ["/fixture/node"],
  bundle: "fixture 'with spaces'",
  socket: "/fixture/daemon.sock",
};
const ok = (stdout = ""): LaunchResult => ({
  ok: true,
  exitCode: 0,
  stderr: "",
  stdout,
});

function fixture(binary = "/fixture/tmux") {
  const panes = new Map<string, string>([
    ["%7", "123 other-program bar-pane %0"],
  ]);
  let split: readonly string[] = [];
  let peerSocket = host.socket;
  const launcher = {
    ...unscriptedLauncher(),
    launch: async (opts: AsyncLaunchOpts): Promise<LaunchResult> => {
      if (opts.bin === "/bin/sh") {
        expect(opts.args).toEqual(["-c", "command -v tmux"]);
        return ok(binary + "\n");
      }
      if (opts.bin === "/usr/sbin/lsof") {
        expect(opts.args).toContain(process.pid + ",321");
        return ok(
          [
            `p${process.pid}`,
            "f9",
            "d0xa12",
            "n" + peerSocket,
            "p321",
            "f4",
            "n->0xa12",
            "",
          ].join("\0"),
        );
      }
      expect(opts.bin).toBe("tmux");
      const call = tmuxCall(opts.args ?? []);
      expect(call.socket).toBe(source.socket);
      if (call.server !== source.server)
        return {
          ok: false,
          reason: "non-zero",
          exitCode: 1,
          signal: null,
          stdout: "",
          stderr: "unknown command: ccb-server-replaced",
        };
      const [cmd] = call.commands;
      switch (cmd![0]) {
        case "split-window": {
          split = cmd!;
          expect(split.slice(0, 10)).toEqual([
            "split-window",
            "-d",
            "-v",
            "-l",
            "1",
            "-t",
            source.pane,
            "-P",
            "-F",
            "#{pane_id}",
          ]);
          const [sh, flag, gate, owner, instance] = split.slice(-5);
          expect([sh, flag]).toEqual(["/bin/sh", "-c"]);
          const printed = gate!.replace(/["$]/g, "\\$&");
          panes.set("%8", `321 /bin/sh -c "${printed}" ${owner} ${instance}`);
          return ok("%8\n");
        }
        case "list-panes":
          expect(cmd!.at(-1)).toBe(
            "#{pane_id} #{pane_pid} #{pane_start_command}",
          );
          expect(cmd![3]).toContain("pane_start_command");
          return ok(
            Array.from(panes, ([id, data]) => id + " " + data).join("\n"),
          );
        case "if-shell": {
          const [, flag, t, id, condition, kill, miss] = cmd!;
          expect([flag, t, kill, miss]).toEqual([
            "-F",
            "-t",
            "kill-pane -t " + id,
            "display-message -p retirement-mismatch",
          ]);
          const row = panes.get(id!);
          if (!row) return ok("retirement-mismatch\n");
          const command = row.slice(row.indexOf(" ") + 1);
          const match = "#{==:#{pane_start_command}," + command + "}";
          const legacy = "#{&&:#{==:#{pane_pid},321}," + match + "}";
          if (condition !== match && condition !== legacy)
            return ok("retirement-mismatch\n");
          panes.delete(id!);
          return ok();
        }
        default:
          throw Error("unexpected managed pane command: " + cmd!.join(" "));
      }
    },
  };
  return {
    edge: () => productionBarPaneEdge(launcher),
    panes,
    split: () => split,
    connectedTo: (socket: string) => {
      peerSocket = socket;
    },
  };
}

test("a new host recovers the detached split with a lost reply and retires only that instance", async () => {
  const r = fixture();
  const instance = randomUUID();
  await r.edge().open(source, host, instance);
  const updated = { ...host, bundle: "new bundle", node: ["/new/node"] };
  const pane = await r.edge().find(source, updated);
  if (!pane || !("instance" in pane)) throw Error("managed split missing");
  expect(pane).toEqual({ drawing: "%8", instance });
  expect(
    await r.edge().find(source, { ...host, socket: "/another/daemon" }),
  ).toBeNull();
  const replaced = { ...source, server: source.server + 1 };
  await expect(r.edge().find(replaced, host)).rejects.toThrow(SERVER_REPLACED);
  await expect(r.edge().open(replaced, host, randomUUID())).rejects.toThrow(
    SERVER_REPLACED,
  );
  await expect(r.edge().retire(replaced, host, pane)).rejects.toThrow(
    SERVER_REPLACED,
  );
  await expect(
    r.edge().retire(source, host, { ...pane, instance: randomUUID() }),
  ).rejects.toThrow("changed before retirement");
  expect(r.panes.has("%8")).toBe(true);
  await r.edge().retire(source, updated, pane);
  expect([...r.panes.keys()]).toEqual(["%7"]);
});

test("a failed follower launch disables remain-on-exit on the drawing pane before exec", async () => {
  const dir = testDir("ccb-pane-gate-");
  const binary = path.join(dir, "tmux");
  writeFileSync(binary, '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o700 });
  const r = fixture(binary);
  await r
    .edge()
    .open(source, { ...host, node: ["/no/such/candybar"] }, randomUUID());
  const cmd = r.split();
  const env = { ...process.env, TMUX_PANE: "%8" } as NodeJS.ProcessEnv;
  for (let i = 0; i < cmd.length; i++)
    if (cmd[i] === "-e") {
      const word = cmd[++i]!;
      const at = word.indexOf("=");
      env[word.slice(0, at)] = word.slice(at + 1);
    }
  const [sh, ...args] = cmd.slice(-5);
  const ran = spawnSync(sh!, args, { env, encoding: "utf8" });
  expect(ran.error).toBeUndefined();
  expect([126, 127]).toContain(ran.status);
  expect(ran.stderr).toContain("/no/such/candybar");
  expect(ran.stdout.trimEnd().split("\n")).toEqual([
    "-S",
    source.socket,
    "set-option",
    "-pt",
    "%8",
    "remain-on-exit",
    "off",
  ]);
});

test("legacy retirement requires a current connection to this host's socket", async () => {
  const r = fixture();
  r.panes.set("%8", `321 /fixture/node "fixture 'with spaces'" bar-pane %0`);
  r.connectedTo("/different/daemon");
  const foreign = await r.edge().find(source, host);
  expect(foreign).toMatchObject({ drawing: "%8", grant: "unknown" });
  expect(r.panes.has("%8")).toBe(true);
  r.connectedTo(host.socket);
  const found = await r.edge().find(source, host);
  if (!found || !("grant" in found)) throw Error("legacy pane missing");
  if (process.platform === "darwin") {
    if (found.grant !== "connected") throw Error("expected connected follower");
    const verified = { ...found, grant: found.grant };
    r.connectedTo("/different/daemon");
    await expect(r.edge().retire(source, host, verified)).rejects.toThrow(
      "changed",
    );
    r.connectedTo(host.socket);
    await r.edge().retire(source, host, verified);
    expect(r.panes.has("%8")).toBe(false);
  } else {
    expect(found.grant).toBe("unknown");
    expect(r.panes.has("%8")).toBe(true);
  }
});
