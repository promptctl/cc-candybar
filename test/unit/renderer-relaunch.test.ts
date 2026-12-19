import {
  agentInPane,
  attachRelaunch,
  reportsRelaunchedSession,
} from "../../src/daemon/attach-relaunch";
import { malformedTmuxError } from "../../src/tmux-hint";
import { ANTIGRAVITY_AGENT_DEF } from "../../src/agents/antigravity";
import { heldClock } from "../helpers/held-clock";
import { contextOf } from "../helpers/main-renderer";
import {
  attachRendererFields,
  effectsUrl,
  VERB_ATTACH_RENDERER,
} from "../../src/click/wire";
import { parseClick } from "../../src/daemon/click-reading";
import { CLAUDE_CODE_AGENT } from "../../src/agents/claude-code";
import {
  carriedArgs,
  relaunchCommandsOf,
  relaunchOf,
} from "../../src/agents/launch";
import { publishLink } from "../../src/daemon/foundations/frame-publication";
import { DEFAULT_RENDERER_NAME } from "../../src/daemon/foundations/renderer-name";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { TEST_SIGNER } from "../helpers/link-signer";
import { restartTarget } from "../../src/agents/restart-target";

const session = sessionIdOf("recorded-session");
const issuer = { session, renderer: DEFAULT_RENDERER_NAME };

test("only a drawn restart for this session and exact process authorizes the host action", () => {
  const target = { kind: "attach-renderer" as const, session, pid: "1234" };
  expect(
    parseClick(publishLink(target, TEST_SIGNER, issuer), TEST_SIGNER),
  ).toMatchObject({
    kind: "link",
    source: issuer,
    relaunchPid: 1234,
    click: {
      session,
      steps: [
        {
          kind: "state-writes",
          writes: [{ verb: "set-state", args: ["renderer", "juiced"] }],
        },
      ],
    },
  });
  const proof = TEST_SIGNER.sign(attachRendererFields(session, "1234"));
  const attach = {
    verb: VERB_ATTACH_RENDERER,
    args: [session, "1234", proof],
  } as const;
  const preference = {
    verb: "set-state",
    args: [session, "renderer", "juiced"],
  } as const;
  for (const effects of [
    [{ ...attach, args: [session, "5678", proof] }],
    [preference],
    [attach, preference],
  ]) {
    const admission = parseClick(
      TEST_SIGNER.signLink(effectsUrl(effects), issuer),
      TEST_SIGNER,
    );
    expect(admission).not.toHaveProperty("relaunchPid");
  }
});

const claude = relaunchOf(CLAUDE_CODE_AGENT)!;

test("resume preserves exact option values without replaying a prompt or forking the saved conversation", () => {
  const config = "config with spaces and $(printf literal).json";
  expect(
    carriedArgs(claude, [
      "claude",
      "--model=sonnet",
      "--disable-slash-commands",
      "--settings",
      config,
      "--add-dir",
      "/elsewhere",
      "--file",
      "file_test:startup.txt",
      "--fork-session",
      "--resume",
      "old",
      "--",
      "old prompt",
    ]),
  ).toEqual({
    kind: "args",
    args: ["--model=sonnet", "--disable-slash-commands", "--settings", config],
  });
  for (const flag of [
    "--unknown",
    "--no-session-persistence",
    "--worktree",
    "--settings",
  ])
    expect(carriedArgs(claude, ["claude", flag]).kind).toBe("refused");
});

test("a restart resumes the saved session, or starts it under its own id, from Claude Code's own launch with the carried options in front, under its new launch", () => {
  const place = { projectDir: "/work", addedDirs: ["/one", "/two"] };
  const sid = "00000000-0000-4000-8000-000000000001";
  const commands = relaunchCommandsOf(
    claude,
    place,
    "/config",
    sid,
    ["--model", "opus"],
    "launch-2",
  );
  const env = [
    ["CLAUDE_CONFIG_DIR", "/config"],
    ["CC_CANDYBAR_LAUNCH_ID", "launch-2"],
  ];
  expect(commands).toEqual({
    resume: {
      dir: "/work",
      env,
      program: "claude",
      args: [
        "--model",
        "opus",
        "--resume",
        sid,
        "--add-dir",
        "/one",
        "--add-dir",
        "/two",
      ],
    },
    start: {
      dir: "/work",
      env,
      program: "claude",
      args: [
        "--model",
        "opus",
        "--session-id",
        sid,
        "--add-dir",
        "/one",
        "--add-dir",
        "/two",
      ],
    },
  });
});

test("an agent restarts in place by the facts its definition states", () => {
  expect(claude).toMatchObject({ displayName: "Claude Code" });
  // Antigravity CLI names a new session by its process, so a restart that
  // found nothing saved could not start the same session.
  expect(relaunchOf(ANTIGRAVITY_AGENT_DEF)).toBeNull();
  expect(
    relaunchOf({
      ...CLAUDE_CODE_AGENT,
      launch: {
        ...CLAUDE_CODE_AGENT.launch,
        birth: {
          by: "candybar",
          idArgs: ["--session-id"],
          idPattern: "^.+$",
          relaunch: null,
        },
      },
    }),
  ).toBeNull();
});

test("a replacement is confirmed by the new attached process in this launch and conversation", () => {
  const req = contextOf(session);
  const fresh = {
    ...req,
    sighting: {
      ...req.sighting,
      sessionId: session,
      agent: "claude-code",
      pid: 12,
    },
    hints: {
      ...req.hints,
      tmux: null,
      ssh: false,
      launchId: "fresh",
      parentPid: 12,
      attachPid: 12,
    },
  };
  expect(reportsRelaunchedSession(null, session, 11, "fresh")).toBe(false);
  expect(reportsRelaunchedSession(fresh, session, 11, "fresh")).toBe(true);
  expect(reportsRelaunchedSession(fresh, session, 12, "fresh")).toBe(false);
  expect(reportsRelaunchedSession(fresh, session, 11, "older-launch")).toBe(
    false,
  );
  expect(
    reportsRelaunchedSession(
      fresh,
      sessionIdOf("another-session"),
      11,
      "fresh",
    ),
  ).toBe(false);
  expect(
    reportsRelaunchedSession(
      { ...fresh, hints: { ...fresh.hints, attachPid: 11 } },
      session,
      11,
      "fresh",
    ),
  ).toBe(false);
});

test("a live session whose agent has no relaunch driver is refused for that reason", async () => {
  const req = contextOf(session);
  const live = {
    ...req,
    sighting: {
      ...req.sighting,
      sessionId: session,
      agent: ANTIGRAVITY_AGENT_DEF.id,
      pid: 12,
    },
    hints: {
      ...req.hints,
      tmux: null,
      ssh: false,
      parentPid: 12,
      attachPid: undefined,
    },
  };
  const unreached = () => Promise.reject(new Error("unreached"));
  await expect(
    attachRelaunch({
      sid: session,
      pid: 12,
      keyboard: "/unused",
      latest: () => live,
      active: () => true,
      bundle: "/nowhere/bundle.js",
      home: "/nowhere/home",
      searchPath: undefined,
      launcher: { launch: unreached },
      release: () => {
        throw new Error("unreached");
      },
      launchId: "launch-2",
      clock: heldClock(new Date(0)),
      alive: () => true,
      inTurn: (_keys, act) => act(),
    }),
  ).rejects.toThrow("This session's agent cannot be relaunched");
});

// The picker offers Juiced, and the click acts, only for a local Claude that
// is the statusline's own parent and not yet attached.
test("a restart targets only the local, unattached process that ran the statusline", () => {
  const req = contextOf(session);
  const local = {
    hints: { ...req.hints, ssh: false, parentPid: 12, attachPid: undefined },
    sighting: { ...req.sighting, agent: CLAUDE_CODE_AGENT.id, pid: 12 },
  };
  expect(restartTarget(local)).toMatchObject({ kind: "restartable", pid: 12 });
  for (const hints of [
    { ...local.hints, ssh: true },
    { ...local.hints, attachPid: 12 },
    { ...local.hints, parentPid: 13 },
  ])
    expect(restartTarget({ ...local, hints })).toEqual({ kind: "elsewhere" });
  expect(
    restartTarget({
      ...local,
      sighting: { ...local.sighting, agent: ANTIGRAVITY_AGENT_DEF.id },
    }),
  ).toEqual({ kind: "no-driver" });
});

// The keys go to Claude's own pane in tmux, since a key the terminal receives
// goes to tmux's active pane, and to the Mac keyboard only outside tmux. A
// `$TMUX` that names no server is neither offered nor clicked.
test("a restart reaches Claude through its own tmux pane, and through the Mac keyboard only outside tmux", () => {
  const req = contextOf(session);
  const local = {
    hints: { ...req.hints, ssh: false, parentPid: 12, attachPid: undefined },
    sighting: { ...req.sighting, agent: CLAUDE_CODE_AGENT.id, pid: 12 },
  };
  const hint = { socket: "/tmp/tmux", server: 9, pane: "%1", truecolor: null };
  const keysWith = (tmux: typeof local.hints.tmux) =>
    restartTarget({ ...local, hints: { ...local.hints, tmux } });
  expect(keysWith(hint)).toMatchObject({
    kind: "restartable",
    keys: { kind: "pane", hint },
  });
  expect(keysWith(null)).toMatchObject({
    kind: "restartable",
    keys: { kind: "keyboard" },
  });
  expect(keysWith({ malformed: "nonsense" })).toEqual({
    kind: "unreachable",
    reason: malformedTmuxError("nonsense"),
  });
});

test("the pane takes Ctrl+C only where Claude runs on its tty in the foreground", () => {
  const placed = (ps: string) =>
    agentInPane("Claude Code", "%1", "/dev/ttys004\n", ps);
  expect(placed("ttys004  4242  4242\n")).toEqual({ ok: true });
  expect(placed("ttys007  4242  4242\n")).toEqual({
    ok: false,
    reason: "Claude Code is not running in tmux pane %1",
  });
  // Suspended behind another program, whose group leads the foreground.
  expect(placed("ttys004  4242  5151\n")).toEqual({
    ok: false,
    reason: "Claude Code is not in the foreground of tmux pane %1",
  });
});
