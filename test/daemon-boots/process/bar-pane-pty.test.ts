import { privatePty } from "../../helpers/private-pty";
import { randomUUID } from "node:crypto";
import net from "node:net";
import path from "node:path";
import {
  encodeFrame,
  makeFrameReader,
} from "../../../src/daemon/foundations/protocol";
import { fixtureLauncher } from "../../helpers/host";
import { productionBarPaneEdge } from "../../../src/daemon/lane-edge";
import { tmuxEnvOf } from "../../../src/tmux-hint";
import { until } from "../../../scripts/lib/until";
import { tmuxCall } from "../../helpers/tmux-guard";
import { tmuxCommandPeer } from "../../helpers/tmux-command-peer";
import { testDir } from "../../helpers/test-end";
test("the live follower handles resize, zoom, mouse and refusal on one addressed stream", async () => {
  const dir = testDir("ccb-pane-pty-");
  const instance = randomUUID();
  const pathName = path.join(dir, "feed.sock");
  let wire: net.Socket | undefined;
  let enrollments = 0;
  const actions: string[] = [];
  let pointer: string | null = null;
  const ports = new Set<net.Socket>();
  const listener = net.createServer((sock) => {
    ports.add(sock);
    sock.on("close", () => ports.delete(sock));
    sock.on(
      "data",
      makeFrameReader(
        (raw) => {
          const req = raw as {
            kind: string;
            url: string;
            owner: { hover: string | null };
          };
          if (req.kind === "pane-enroll") {
            wire = sock;
            enrollments++;
          } else {
            if (req.kind === "click") actions.push(req.url);
            if (req.kind === "pointer") pointer = req.owner.hover;
            sock.end(encodeFrame({ ok: true, output: "" }));
          }
          return "done";
        },
        (error) => sock.destroy(error),
      ),
    );
  });
  await new Promise<void>((resolve, reject) =>
    listener.once("error", reject).listen(pathName, resolve),
  );
  try {
    const source = {
      socket: path.join(dir, "server"),
      server: 17,
      pane: "%0",
      truecolor: null,
    };
    const drawing = "%1";
    const rowCounts: number[] = [];
    let zoomed = false;
    const effects: string[] = [];
    const split = Promise.withResolvers<readonly string[]>();
    const peer = await tmuxCommandPeer(dir, ({ args }) => {
      if (args[2] === "set-option") {
        expect(args).toEqual([
          "-S",
          source.socket,
          "set-option",
          "-pt",
          drawing,
          "remain-on-exit",
          "off",
        ]);
        return {};
      }
      const call = tmuxCall(args);
      expect([call.socket, call.server]).toEqual([
        source.socket,
        source.server,
      ]);
      const [cmd] = call.commands;
      if (cmd![0] === "split-window") {
        split.resolve(cmd!);
        return { stdout: drawing + "\n" };
      }
      if (cmd![4] === "#{==:#{window_zoomed_flag},0}") {
        expect(cmd!.slice(0, 5)).toEqual([
          "if-shell",
          "-F",
          "-t",
          drawing,
          "#{==:#{window_zoomed_flag},0}",
        ]);
        const match = /^resize-pane -t %1 -y ([12])$/.exec(cmd![5]!);
        if (!match) throw Error("unexpected resize: " + cmd);
        if (!zoomed) {
          const rows = Number(match[1]);
          rowCounts.push(rows);
          resize(rows);
        } else effects.push("guarded");
      } else {
        expect(cmd).toEqual([
          "if-shell",
          "-F",
          "-t",
          drawing,
          "#{pane_active}",
          "last-pane -t %1",
        ]);
        expect(actions).toContain("fixture-click");
        effects.push("source focus");
      }
      return {};
    });
    const env = {
      ...process.env,
      ...tmuxEnvOf({ ...source, pane: drawing }),
      PATH: peer.path,
    };
    const edge = productionBarPaneEdge(fixtureLauncher({ inherited: env }));
    const opened = await edge.open(
      source,
      {
        node: [process.execPath],
        bundle: path.resolve("dist/index.mjs"),
        socket: pathName,
      },
      instance,
    );
    expect(opened.drawing).toBe(drawing);
    const argv = await split.promise;
    // tmux installs each -e and runs the emitted argv on the new pane.
    let at = argv.indexOf("-e");
    if (at < 0) throw Error("split omitted its launch environment");
    while (argv[at] === "-e") {
      const assignment = argv[at + 1]!;
      const equal = assignment.indexOf("=");
      if (equal < 1) throw Error("invalid split environment: " + assignment);
      (env as NodeJS.ProcessEnv)[assignment.slice(0, equal)] = assignment.slice(
        equal + 1,
      );
      at += 2;
    }
    const { child, closed: ended, resize } = privatePty(argv.slice(at), env);
    let output = "";
    child.stdout.on("data", (part) => (output += part));
    child.stderr.on("data", (part) => (output += part));
    await Promise.race([
      until(() => wire !== undefined, "packaged pane enrollment"),
      ended.then(() => {
        throw Error("pane exited before enrollment: " + output);
      }),
    ]);
    const frame = (output: string, shown = true, zoomed = false) =>
      wire!.write(
        encodeFrame({
          kind: "pane-state",
          owner: instance,
          session: "physical-test",
          shown,
          zoomed,
          mouse: true,
          frame: {
            ok: true,
            output,
            hits: [
              [
                {
                  from: 0,
                  to: 1,
                  action: "fixture",
                  links: { left: "fixture-click" },
                },
              ],
            ],
          },
        }),
      );
    frame("a\nb");
    await until(() => rowCounts.includes(2), "two-row resize");
    zoomed = true;
    frame("stale");
    await until(
      () => effects.includes("guarded"),
      "stale resize respects current zoom",
    );
    frame("zoomed", true, true);
    await until(
      () => output.includes("zoomed"),
      "the zoomed frame was painted",
    );
    child.stdin.write("\x1b[<35;1;1M");
    await until(() => pointer === "fixture", "hover on zoomed pane");
    zoomed = false;
    frame("again");
    await until(() => rowCounts.includes(1), "one-row resize after unzoom");
    child.stdin.write("\x1b[<0;1;1M");
    await until(
      () => effects.includes("source focus"),
      "click followed by source focus",
    );
    expect(enrollments).toBe(1);
    wire!.end(
      encodeFrame({
        ok: false,
        code: "SWITCHED_OFF",
        error: "setting disabled",
      }),
    );
    const [status] = await ended;
    expect(status).toBe(0);
    expect(enrollments).toBe(1);
  } finally {
    for (const sock of ports) sock.destroy();
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  }
});
