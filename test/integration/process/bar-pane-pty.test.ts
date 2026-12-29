import { noTmuxReads } from "../../helpers/tmux-reads";
import { privatePty } from "../../helpers/private-pty";
import { randomUUID } from "node:crypto";
import net from "node:net";
import path from "node:path";
import type { Hover } from "../../../src/click/gesture";
import {
  encodeFrame,
  makeFrameReader,
} from "../../../src/daemon/foundations/protocol";
import { fixtureLauncher } from "../../helpers/host";
import { productionBarPaneEdge } from "../../../src/daemon/lane-edge";
import {
  SOURCE_NODE,
  SOURCE_SCRIPT,
} from "../../../scripts/lib/daemon/process";
import { tmuxEnvOf } from "../../../src/tmux-hint";
import { ObservedChanges } from "../../../scripts/lib/observed-changes";
import { tmuxCall } from "../../helpers/tmux-guard";
import { TmuxWindow, pane } from "../../helpers/tmux-window";
import { tmuxCommandPeer } from "../../helpers/tmux-command-peer";
import { testAnswer, testDir, untilTestEnds } from "../../helpers/test-end";
test("the live follower handles resize, zoom, mouse and refusal on one addressed stream", async () => {
  const dir = testDir("ccb-pane-pty-");
  const instance = randomUUID();
  const pathName = path.join(dir, "feed.sock");
  const activity = new ObservedChanges();
  let wire: net.Socket | undefined;
  let enrollments = 0;
  const actions: string[] = [];
  let pointer: Hover = { hover: null };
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
            owner: Hover;
          };
          if (req.kind === "pane-enroll") {
            wire = sock;
            enrollments++;
          } else {
            if (req.kind === "click") actions.push(req.url);
            if (req.kind === "pointer") pointer = req.owner;
            sock.end(encodeFrame({ ok: true, output: "" }));
          }
          activity.notify();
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
    const window = new TmuxWindow(pane(source.pane, 30));
    const rowCounts: number[] = [];
    let zoomed = false;
    const effects: string[] = [];
    const split = Promise.withResolvers<readonly string[]>();
    const resized = Promise.withResolvers<void>();
    const peer = await tmuxCommandPeer(dir, async ({ args }) => {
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
        window.split(source.pane, drawing, Number(cmd![cmd!.indexOf("-l") + 1]));
        split.resolve(cmd!);
        return { stdout: drawing + "\n" };
      }
      if (cmd![0] === "display-message")
        return {
          stdout: call.commands
            .map(([, , , target, format]) => window.display(target!, format!) + "\n")
            .join(""),
        };
      if (cmd![4] === "#{==:#{window_zoomed_flag},0}") {
        expect(cmd!.slice(0, 5)).toEqual([
          "if-shell",
          "-F",
          "-t",
          drawing,
          "#{==:#{window_zoomed_flag},0}",
        ]);
        // The bar pane stands right below Claude's, so it changes height by
        // a resize of Claude's pane, and the fake moves the rows as tmux does.
        const match = /^resize-pane -t %0 -y (\d+)$/.exec(cmd![5]!);
        if (!match) throw Error("unexpected resize: " + cmd);
        if (!zoomed) {
          window.resize(source.pane, Number(match[1]));
          const rows = window.height(drawing);
          rowCounts.push(rows);
          resize(rows);
          if (rows === 1) {
            activity.notify();
            await resized.promise;
          }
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
      activity.notify();
      return {};
    });
    const env = {
      ...process.env,
      ...tmuxEnvOf({ ...source, pane: drawing }),
      PATH: peer.path,
    };
    const edge = productionBarPaneEdge(fixtureLauncher({ inherited: env }), noTmuxReads);
    const opened = await edge.open(
      source,
      { node: SOURCE_NODE, entry: SOURCE_SCRIPT, socket: pathName },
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
    const record = (part: Buffer) => {
      output += part;
      activity.notify();
    };
    child.stdout.on("data", record);
    child.stderr.on("data", record);
    let termination: string | undefined;
    const terminated = (reason: string) => {
      termination = reason;
      activity.notify();
    };
    void ended.then(
      ([code, signal]) => terminated(`code ${code}, signal ${signal}`),
      (error) => terminated(String(error)),
    );
    const waitFor = (seen: () => boolean, what: string) =>
      untilTestEnds(
        (end) =>
          activity.until(() => {
            if (seen()) return true;
            if (termination !== undefined)
              throw new Error(
                `${what}: pane exited (${termination}); output: ${output}`,
              );
            return false;
          }, end),
        what,
      );
    await waitFor(() => wire !== undefined, "the pane's enrollment");
    const frame = (
      output: string,
      shown = true,
      zoomed = false,
      held = false,
      link = "fixture-click",
    ) =>
      wire!.write(
        encodeFrame({
          kind: "pane-state",
          owner: instance,
          session: "physical-test",
          shown,
          zoomed,
          held,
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
                  links: { left: link },
                },
              ],
            ],
          },
        }),
      );
    // A layout that holds the pane's height is left as it is, until the host
    // places the pane again with a layout that does not.
    frame("held\nheld", true, false, true);
    await waitFor(() => output.includes("held"), "the held frame was painted");
    expect(rowCounts).toEqual([]);
    frame("a\nb");
    await waitFor(() => rowCounts.includes(2), "two-row resize");
    zoomed = true;
    frame("stale");
    await waitFor(
      () => effects.includes("guarded"),
      "stale resize respects current zoom",
    );
    frame("zoomed", true, true);
    await waitFor(
      () => output.includes("zoomed"),
      "the zoomed frame was painted",
    );
    child.stdin.write("\x1b[<35;1;1M");
    await waitFor(() => pointer.hover === "fixture", "hover on zoomed pane");
    zoomed = false;
    // Hold tmux's reply after the resize. A press still belongs to
    // "zoomed", even with a replacement waiting at the same address.
    frame("again", true, false, false, "later-click");
    await waitFor(() => rowCounts.includes(1), "one-row resize after unzoom");
    child.stdin.write("\x1b[<0;1;1M");
    await waitFor(
      () => effects.includes("source focus") && pointer.mouseDown === true,
      "held click followed by source focus",
    );
    child.stdin.write("\x1b[<0;1;1m");
    await waitFor(
      () => pointer.hover === "fixture" && !pointer.mouseDown,
      "release over the same action",
    );
    expect(actions).toEqual(["fixture-click"]);
    resized.resolve();
    await waitFor(() => output.includes("again"), "replacement painted");
    expect(enrollments).toBe(1);
    wire!.end(
      encodeFrame({
        ok: false,
        code: "SWITCHED_OFF",
        error: "setting disabled",
      }),
    );
    const [status] = await testAnswer(ended, "the pane to exit after SWITCHED_OFF");
    expect(status).toBe(0);
    expect(enrollments).toBe(1);
  } finally {
    for (const sock of ports) sock.destroy();
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  }
});
