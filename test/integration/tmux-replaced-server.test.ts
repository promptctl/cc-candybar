import { RefreshLedger } from "../../src/utils/refresh-ledger";
import { WindowLayout } from "../../src/bar-window/layout";
import { TmuxService } from "../../src/daemon/cache/tmux";
import { productionClaudeInputEdge } from "../../src/claude-input/edge";
import { parseSlashLine } from "../../src/claude-input/slash-line";
import { typeInPane } from "../../src/claude-input/typing";
import { CLAUDE_PROMPT_DRIVER } from "../../src/claude-input/prompt-screen";
import {
  launcherIn,
  OWNER_CONTEXT,
  type AsyncLaunchOpts,
  type LaunchResult,
} from "../../src/proc/launcher";
import { runTmuxAsync, type Commands } from "../../src/proc/tmux";
import { SERVER_REPLACED, type TmuxHint } from "../../src/tmux-hint";
import { References } from "../../src/utils/references";
import { laneOutcome } from "../helpers/answered";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { unscriptedLauncher } from "../helpers/scripted-launcher";
import { tmuxCall } from "../helpers/tmux-guard";
import { atTestEnd } from "../helpers/test-end";

// Both generations own %0 at the same socket. Only the generation named
// by the actual command may act; an unexpected operation fails the case.
function twoServers() {
  const first: TmuxHint = {
    socket: "/fixture/server",
    server: 20,
    pane: "%0",
    truecolor: null,
  };
  const second = { ...first, server: 21 };
  const accepted: string[][] = [];
  const launch = async (opts: AsyncLaunchOpts): Promise<LaunchResult> => {
    expect(opts.bin).toBe("tmux");
    const call = tmuxCall(opts.args);
    expect(call.socket).toBe(second.socket);
    if (call.server !== second.server) {
      return {
        ok: false,
        reason: "non-zero",
        exitCode: 1,
        signal: null,
        stdout: "",
        stderr: "unknown command: ccb-server-replaced",
      };
    }
    const names = call.commands.map(([name]) => name!);
    accepted.push(names);
    let stdout: string;
    switch (names.join(" ")) {
      case "display-message":
        expect(call.commands[0]).toEqual([
          "display-message",
          "-p",
          "-t",
          second.pane,
          "#S",
        ]);
        stdout = "bar\n";
        break;
      case "load-buffer show-buffer delete-buffer": {
        const quoted = String.raw`'a'\''b;'`;
        expect(opts.args?.[5]).toBe(
          `'load-buffer' '-b' ${quoted} '-' ; 'show-buffer' '-b' ${quoted} ; 'delete-buffer' '-b' ${quoted}`,
        );
        for (const cmd of call.commands) expect(cmd[2]).toBe("a'b;");
        stdout = String(opts.stdinInput);
        break;
      }
      case "list-panes":
        stdout = "%0|$0|@0|0|0|80|24|0|1|1|0|single|0|\n";
        break;
      case "list-clients":
        stdout = "";
        break;
      case "display capture-pane":
        stdout = "0\n";
        break;
      default:
        throw Error("unexpected tmux commands: " + names.join(" "));
    }
    return { ok: true, stdout, stderr: "", exitCode: 0 };
  };
  const launcher = { ...unscriptedLauncher(), launch };
  return {
    first,
    second,
    accepted,
    launcher,
    edge: productionClaudeInputEdge(launcherIn(launcher, OWNER_CONTEXT)),
  };
}

const line = (text: string) => {
  const parsed = parseSlashLine(text);
  if (parsed.kind !== "line") throw new Error("not a slash line");
  return parsed.line;
};

describe("a hint's pane on a server that replaced its own", () => {
  test("the runner answers the named server only, with stdin and quoted words intact", async () => {
    const { first, second, launcher } = twoServers();
    const run = (hint: TmuxHint, ...commands: Commands) =>
      runTmuxAsync(launcher, hint, "tmux", commands);
    expect(
      await run(first, ["display-message", "-p", "-t", first.pane, "#S"]),
    ).toMatchObject({
      kind: "gone",
      reason: expect.stringContaining(SERVER_REPLACED),
    });
    expect(
      await run(second, ["display-message", "-p", "-t", second.pane, "#S"]),
    ).toEqual({ kind: "ok", stdout: "bar\n" });
    const stdin = "keep the api;";
    expect(
      await runTmuxAsync(
        launcher,
        second,
        "tmux",
        [
          ["load-buffer", "-b", "a'b;", "-"],
          ["show-buffer", "-b", "a'b;"],
          ["delete-buffer", "-b", "a'b;"],
        ],
        stdin,
      ),
    ).toEqual({ kind: "ok", stdout: stdin });
  });

  test("a window follower of the first server ends, and never lays out on the second server's pane", async () => {
    const { first, second, launcher, accepted } = twoServers();
    const layoutOn = (hint: TmuxHint) =>
      new WindowLayout(
        launcher,
        hint,
        { title: "cc-candybar-window-test", holder: "/fixture/holder" },
        "/fixture/tmux",
      );
      expect(
        await layoutOn(first).locate(1, undefined, new Map()),
      ).toMatchObject({
        closed: true,
        issue: expect.stringContaining(SERVER_REPLACED),
      });
      expect(accepted).toEqual([]);
    // The same layout on the server it is for reads the pane, not a closed one.
    expect(
      await layoutOn(second).locate(1, undefined, new Map()),
    ).not.toHaveProperty("closed", true);
  });

  test("a slash line for a session of the first server is refused, and the second server's pane is typed nothing", async () => {
    const { first, second, accepted, edge } = twoServers();
    expect(await edge.read(first)).toEqual({
      kind: "refused",
      reason: expect.stringContaining(SERVER_REPLACED),
    });
    expect(await edge.type(first, line("/compact"), CLAUDE_PROMPT_DRIVER)).toEqual({
      kind: "refused",
      reason: expect.stringContaining(SERVER_REPLACED),
    });
    expect(await typeInPane(edge)(first, line("/compact"), CLAUDE_PROMPT_DRIVER)).toEqual({
      kind: "refused",
      reason: expect.stringContaining(SERVER_REPLACED),
    });
    expect(accepted).toEqual([]);
    // The server the hint names is read.
    expect(await edge.read(second)).toMatchObject({ kind: "screen" });
  });

  test("the session name of a pane of the first server reads nothing from the second", async () => {
    const { first, second, launcher } = twoServers();
    const names = new TmuxService({
      ledger: new RefreshLedger(),
      launcher,
      clock: systemTimekeeper,
    });
    atTestEnd("the session names", () => names.close());
    const references = new References();
    expect(await laneOutcome(names.declare(references, first), "the tmux server name for the first server")).toMatchObject({
      kind: "failed",
      reason: expect.stringContaining(SERVER_REPLACED),
    });
    expect(await laneOutcome(names.declare(references, second), "the tmux server name for the second server")).toEqual({
      kind: "ok",
      value: "bar",
    });
  });
});
