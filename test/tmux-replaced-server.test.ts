import { holdReservation } from "../src/bar-window/reservation";
import { WindowLayout } from "../src/bar-window/layout";
import { TmuxService } from "../src/daemon/cache/tmux";
import { productionClaudeInputEdge } from "../src/claude-input/edge";
import { parseSlashLine } from "../src/claude-input/slash-line";
import { typeInPane } from "../src/claude-input/typing";
import { OWNER_CONTEXT } from "../src/proc/launcher";
import { runTmuxAsync, tmuxExecutable, type Commands } from "../src/proc/tmux";
import { SERVER_REPLACED, type TmuxHint } from "../src/tmux-hint";
import { Holds } from "../src/utils/holds";
import { laneOutcome } from "../src/utils/reading";
import { systemTimekeeper } from "../scripts/lib/system-clock";
import { WORLD } from "./helpers/host";
import { tmuxServer } from "./helpers/private-tmux";
import { atTestEnd, testDir } from "./helpers/test-end";

// Two real tmux servers started one after the other at one socket. tmux
// numbers panes afresh in every server, so the second one's pane has the id the
// first one's had, and a hint of the first server must never reach it.
async function twoServers() {
  const server = tmuxServer(testDir("ccb-replaced-"), { cols: 80, rows: 24 });
  const first: TmuxHint = {
    socket: server.socket,
    server: server.server,
    pane: server.pane,
    truecolor: null,
  };
  await server.kill();
  server.start();
  const second: TmuxHint = {
    ...first,
    server: Number(
      server.run("display-message", "-p", "-t", "bar", "#{pid}").trim(),
    ),
    pane: server.run("list-panes", "-t", "bar", "-F", "#{pane_id}").trim(),
  };
  expect(second.pane).toBe(first.pane);
  expect(second.server).not.toBe(first.server);
  return { server, first, second };
}

const owned = {
  launch: (opts: object) =>
    WORLD.launcher.launch({ ...opts, ...OWNER_CONTEXT } as never),
};
const edge = () => productionClaudeInputEdge(owned);
const line = (text: string) => {
  const parsed = parseSlashLine(text);
  if (parsed.kind !== "line") throw new Error("not a slash line");
  return parsed.line;
};

describe("a hint's pane on a server that replaced its own", () => {
  test("the runner answers the named server only, with stdin and quoted words intact", async () => {
    const { first, second } = await twoServers();
    const run = (hint: TmuxHint, ...commands: Commands) =>
      runTmuxAsync(WORLD.launcher, hint, "tmux", commands);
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
        WORLD.launcher,
        second,
        "tmux",
        [
          ["load-buffer", "-b", "t", "-"],
          ["show-buffer", "-b", "t"],
          ["delete-buffer", "-b", "t"],
        ],
        stdin,
      ),
    ).toEqual({ kind: "ok", stdout: stdin });
  });

  test("a window follower of the first server ends, and never lays out on the second server's pane", async () => {
    const { server, first, second } = await twoServers();
    const dir = testDir("ccb-replaced-reservation-");
    const held = await holdReservation(dir);
    atTestEnd("the reservation holder", () => held.release());
    const executable = await tmuxExecutable(WORLD.launcher, "bar-window.tmux");
    const layoutOn = (hint: TmuxHint) =>
      new WindowLayout(WORLD.launcher, hint, held.reservation, executable);
    const panes = () =>
      server.run("list-panes", "-a", "-F", "#{pane_id}").trim().split("\n");
    for (const placement of ["docked", "inset"] as const) {
      expect(
        await layoutOn(first).locate(placement, 1, undefined, new Map()),
      ).toMatchObject({
        closed: true,
        issue: expect.stringContaining(SERVER_REPLACED),
      });
      expect(panes()).toEqual([second.pane]);
    }
    // The same layout on the server it is for reads the pane, not a closed one.
    expect(
      await layoutOn(second).locate("docked", 1, undefined, new Map()),
    ).not.toHaveProperty("closed", true);
  });

  test("a slash line for a session of the first server is refused, and the second server's pane is typed nothing", async () => {
    const { server, first, second } = await twoServers();
    expect(await edge().read(first)).toEqual({
      kind: "refused",
      reason: expect.stringContaining(SERVER_REPLACED),
    });
    expect(await edge().type(first, line("/compact"))).toEqual({
      kind: "refused",
      reason: expect.stringContaining(SERVER_REPLACED),
    });
    expect(await typeInPane(edge())(first, line("/compact"))).toEqual({
      kind: "refused",
      reason: expect.stringContaining(SERVER_REPLACED),
    });
    expect(server.run("capture-pane", "-p", "-t", second.pane).trim()).toBe("");
    // The server the hint names is read.
    expect(await edge().read(second)).toMatchObject({ kind: "screen" });
  });

  test("the session name of a pane of the first server reads nothing from the second", async () => {
    const { first, second } = await twoServers();
    const names = new TmuxService({
      launcher: WORLD.launcher,
      clock: systemTimekeeper,
    });
    atTestEnd("the session names", () => names.close());
    const holds = new Holds();
    expect(await laneOutcome(names.declare(holds, first))).toMatchObject({
      kind: "failed",
      reason: expect.stringContaining(SERVER_REPLACED),
    });
    expect(await laneOutcome(names.declare(holds, second))).toEqual({
      kind: "ok",
      value: "bar",
    });
  });
});
