// [LAW:verifiable-goals] The settings menu's agent buttons: in its session
// tab, one button per agent candybar can start. A click opens a tmux window
// beside the session's pane, on the server its hint names, in its project
// directory and its environment, running `cc-candybar launch <agent> <dir>`
// through the cc-candybar beside the bundle its client reported. The menu is
// drawn by the shared settings-menu rig; its link's click goes through the
// real verb, act and tmux edge, with tmux scripted. What the window's program
// does when run is test/integration/process/agent-window.test.ts's.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { SessionState } from "../../src/renderer/session-state";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { textOf } from "../../src/render/frame";
import { linkUrls } from "../helpers/frame";
import { VERB_LAUNCH, effectsUrl } from "../../src/click/wire";
import { candybarCommandOf } from "../../src/package-layout";
import {
  clickActing,
  effectsOf,
  hearRender,
  heardRequest,
  testVerbContext,
  verbContextWith,
} from "../helpers/click";
import {
  settingsMenuRig,
  showTab,
  SID,
  writesTo,
} from "../helpers/settings-menu-rig";
import { STARTABLE_AGENTS } from "../../src/agents/registry";
import { fixtureFakeLauncher } from "../helpers/scripted-launcher";
import { heldClock } from "../helpers/held-clock";
import { tmuxCall } from "../helpers/tmux-guard";
import { exits } from "../../src/proc/spawner-fake";
import { lastClickError } from "../../src/daemon/foundations/click-error";
import { openAgentWindow } from "../../src/daemon/agent-window";
import type { TmuxHint } from "../../src/tmux-hint";

const NEEDS_TMUX = "needs Claude Code running in a tmux pane";
const NEEDS_INSTALL = "needs a cc-candybar client that names its install";

// The menu's ⚡ session tab as drawn for a session in `pane` whose client
// names `command`: its text and its launch links.
const sessionTab = async (facts: { pane: string; command: string }) => {
  const rig = settingsMenuRig("{ globals: {} }");
  rig.tmuxPane = facts.pane;
  rig.candybarBin = facts.command;
  try {
    // The door, then the ⚡ session tab, by the clicks their links carry.
    await rig.click(writesTo(rig.config, rig.render(), "candybar.menu")[0]!);
    await showTab(rig, "session");
    const frame = rig.render();
    const links = linkUrls(frame).filter((url) =>
      effectsOf(url).some((effect) => effect.verb === VERB_LAUNCH),
    );
    return {
      text: textOf(frame),
      links,
      launches: links.flatMap((url) => effectsOf(url)),
    };
  } finally {
    rig.dispose();
  }
};

describe("the settings menu's agent buttons", () => {
  test("in a tmux pane, each startable agent is a button that launches it", async () => {
    const { text, launches } = await sessionTab({
      pane: "%7",
      command: "/opt/candybar/bin/cc-candybar",
    });
    for (const { definition } of STARTABLE_AGENTS)
      expect(text).toContain(`▶ ${definition.displayName}`);
    expect(launches).toEqual(
      STARTABLE_AGENTS.map(({ id }) => ({
        verb: VERB_LAUNCH,
        args: [SID, id],
      })),
    );
    expect(text).not.toContain(NEEDS_TMUX);
    expect(text).not.toContain(NEEDS_INSTALL);
  });

  test.each([
    ["outside tmux", "", "/opt/candybar/bin/cc-candybar", NEEDS_TMUX],
    ["with a client that names no install", "%7", "", NEEDS_INSTALL],
    ["with neither", "", "", `${NEEDS_TMUX}; ${NEEDS_INSTALL}`],
  ])(
    "%s the buttons stay, take no click and say what they need",
    async (_, pane, command, need) => {
      const { text, launches } = await sessionTab({ pane, command });
      for (const { definition } of STARTABLE_AGENTS)
        expect(text).toContain(`▶ ${definition.displayName}`);
      expect(launches).toEqual([]);
      expect(text).toContain(need);
    },
  );
});

// ─── The click ──────────────────────────────────────────────────────────────

// The session the menu rig draws for.
const S1 = SID;
const PROJECT = "/work/app;";
const HINT: TmuxHint = {
  socket: "/fixture/tmux.sock",
  pane: "%7",
  server: 1,
  truecolor: null,
};
// The environment the session's client reported: the person's own, what the
// agent it runs in set in it, and the pane's tmux variables.
const SESSION_ENV = {
  PATH: "/usr/bin:/bin",
  CLAUDE_CONFIG_DIR: "/home/me/.claude-work",
  CLAUDECODE: "1",
  CLAUDE_PROJECT_DIR: "/elsewhere",
  CLAUDE_CODE_SESSION_ID: "parent-session",
  TMUX: "/fixture/tmux.sock,1,0",
  TMUX_PANE: "%7",
};

let clock: ReturnType<typeof heldClock>;
let programs: ReturnType<typeof fixtureFakeLauncher>;
let install: string;
beforeEach(() => {
  clock = heldClock(new Date(1_000_000));
  programs = fixtureFakeLauncher(clock, {});
  install = fs.mkdtempSync(path.join(os.tmpdir(), "agent-tray-"));
  fs.mkdirSync(path.join(install, "bin"));
  fs.writeFileSync(path.join(install, "bin", "cc-candybar"), "", {
    mode: 0o755,
  });
  programs.spawner.program(
    (bin, args) =>
      bin === "tmux" && tmuxCall(args).commands[0]![0] === "display-message",
    exits(0, "@3\n"),
  );
});
afterEach(() => fs.rmSync(install, { recursive: true, force: true }));

const tmuxInvocations = () =>
  programs
    .started()
    .filter((spawn) => spawn.bin === "tmux")
    .map((spawn) => tmuxCall(spawn.args));

// A session heard in `HINT`'s pane whose client runs the bundle of `install`,
// under the bundled default config, whose settings menu declares a launch
// action per startable agent; and the link the menu draws on ▶ Claude Code.
// `opened` is how tmux answers the window's opening.
async function runtime(
  command = () => path.join(install, "dist", "index.mjs"),
  opened = exits(0, "%9\n"),
) {
  programs.spawner.program(
    (bin, args) =>
      bin === "tmux" && tmuxCall(args).commands[0]![0] === "new-window",
    opened,
  );
  const config = parseAndValidate(
    "<user>",
    "{ globals: {} }",
    new Set(listResolvablePaletteNames()),
    DEFAULT_DSL_CONFIG,
  );
  const sessionState = new SessionState();
  hearRender(
    sessionState,
    heardRequest(S1, PROJECT, {
      tmux: HINT,
      client: { kind: "native", bundle: command(), source: null },
    }),
  );
  const logged: string[] = [];
  const ctx = verbContextWith(
    testVerbContext(sessionState, undefined, config),
    {
      log: (_level: string, msg: string) => logged.push(msg),
    },
  );
  const { links } = await sessionTab({
    pane: HINT.pane,
    command: candybarCommandOf(command()),
  });
  const url = links.find((link) =>
    effectsOf(link).some(({ args }) => args[1] === "claude-code"),
  )!;
  const host = {
    launchAgent: openAgentWindow.bind(null, {
      launcher: {
        launch: (opts) => {
          const result = programs.launcher.launch(opts);
          clock.advance(0);
          return result;
        },
      },
      environmentOf: () => ({ kind: "ok", value: SESSION_ENV }),
    }),
  } satisfies Parameters<typeof clickActing>[2];
  return { url, ctx, sessionState, logged, host };
}

describe("a launch click", () => {
  test("opens a window beside the session's pane, in the project, running the client's cc-candybar launch in the session's environment alone", async () => {
    const rt = await runtime();
    expect(await clickActing(rt.url, rt.ctx, rt.host)).toEqual([
      { kind: "ok" },
    ]);
    const calls = tmuxInvocations();
    // Both on the socket and server the session's hint names.
    expect(calls.map(({ socket, server }) => ({ socket, server }))).toEqual(
      Array(2).fill({ socket: HINT.socket, server: HINT.server }),
    );
    expect(calls[0]!.commands).toEqual([
      ["display-message", "-p", "-t", "%7", "#{window_id}"],
    ]);
    const [open, keep, ...more] = calls[1]!.commands;
    expect(more).toEqual([]);
    // The new pane keeps itself when the launch fails, in the same call.
    expect(keep).toEqual(["set-option", "-p", "remain-on-exit", "failed"]);
    expect(open!.slice(0, 6)).toEqual([
      "new-window",
      "-a",
      "-t",
      "@3",
      "-c",
      PROJECT,
    ]);
    // The window runs the client's launch of the clicked agent in the
    // project. What placed the clicked session is not given; what the
    // program does with the rest is the process tier's
    // (test/integration/process/agent-window.test.ts).
    expect(open!.slice(-4)).toEqual([
      path.join(install, "bin", "cc-candybar"),
      "launch",
      "claude-code",
      PROJECT,
    ]);
    const given = open!.filter((word) => /^[A-Z_]+=/.test(word));
    expect(given.sort()).toEqual(
      [
        "PATH=/usr/bin:/bin",
        "CLAUDE_CONFIG_DIR=/home/me/.claude-work",
        `PWD=${PROJECT}`,
      ].sort(),
    );
    expect(rt.logged).toContainEqual(
      expect.stringMatching(
        new RegExp(
          `^act kind=launch-agent sid=${S1} id=\\d+ outcome=ok — launch claude-code: opened %9 beside %7 in /work/app;$`,
        ),
      ),
    );
  });

  test("a window that cannot keep itself fails the click on the bar", async () => {
    const rt = await runtime(
      undefined,
      exits(1, "%9\n", "invalid option: remain-on-exit"),
    );
    expect(await clickActing(rt.url, rt.ctx, rt.host)).toEqual([
      {
        kind: "refused",
        reason: expect.stringMatching(/invalid option: remain-on-exit/),
      },
    ]);
    expect(lastClickError(rt.sessionState, S1)?.text ?? null).toMatch(
      /invalid option: remain-on-exit/,
    );
  });

  test("an agent the config does not launch is refused before tmux is asked", async () => {
    const rt = await runtime();
    const forged = effectsUrl([{ verb: VERB_LAUNCH, args: [S1, "codex"] }]);
    await expect(clickActing(forged, rt.ctx, rt.host)).rejects.toThrow(
      /"codex" is not an agent this config launches/,
    );
    expect(programs.started()).toEqual([]);
  });

  test("a client whose install has no cc-candybar is refused on the bar, and no window opens", async () => {
    const rt = await runtime(() => "/nowhere/dist/index.mjs");
    expect(await clickActing(rt.url, rt.ctx, rt.host)).toEqual([
      {
        kind: "refused",
        reason: expect.stringMatching(
          /^launch claude-code: \/nowhere\/bin\/cc-candybar is not a program this machine can run/,
        ),
      },
    ]);
    expect(lastClickError(rt.sessionState, S1)?.text ?? null).toMatch(
      /\/nowhere\/bin\/cc-candybar is not a program/,
    );
    expect(programs.started()).toEqual([]);
  });
});
