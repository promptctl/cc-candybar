// The environment a session's client reports, across the host's checkpoint:
// it becomes the session's environment and never reaches the renderer's
// context (src/daemon/foundations/session-env.ts).

import {
  launcherFollows,
  PROTOCOL_VERSION,
} from "../../src/daemon/foundations/protocol";
import { checkRenderRequest } from "../../src/daemon/render-checkpoint";
import { environmentKey } from "../../src/daemon/foundations/session-env";
import { isMalformedTmux } from "../../src/tmux-hint";
import { ATTACHED_PID_VARIABLE } from "../../src/attach-launcher";

function check(
  env: unknown,
  claudeConfigDir?: string,
  extra: Record<string, unknown> = {},
  accountHome: () => string = () => "/account/home",
) {
  return checkRenderRequest(
    {
      v: PROTOCOL_VERSION,
      kind: "render",
      hookData: {
        hook_event_name: "Status",
        session_id: "s1",
        transcript_path: "/p/transcript.jsonl",
        cwd: "/p",
        model: { id: "claude-opus-4-7", display_name: "Opus 4.7" },
        workspace: { current_dir: "/p", project_dir: "/p", added_dirs: [] },
      },
      args: ["cc-candybar"],
      cwd: "/p",
      ...(env !== undefined && { env }),
      ...(claudeConfigDir !== undefined && { claudeConfigDir }),
      ...extra,
    } as never,
    { firstSightOfUnknownHookField: () => false },
    () => {},
    "/nowhere/home",
    { reportedFor: () => null, accountHome },
  );
}

describe("a reported environment", () => {
  test("home expansion uses the reported cwd or the account home, acquired only for a tilde", () => {
    const account = jest.fn(() => "/account/home");
    for (const [env, config, path] of [
      [{}, "chosen", "/p/chosen"],
      [{ HOME: "relative-home" }, "~/chosen", "/p/relative-home/chosen"],
      [{}, "~/chosen", "/account/home/chosen"],
    ] as const) {
      const checked = check(
        env,
        undefined,
        { envKey: environmentKey(env), args: ["bar", "--config-only", config] },
        account,
      );
      if (!checked.ok) throw new Error(checked.problems.join("; "));
      expect(checked.req.requested.target.path).toBe(path);
    }
    expect(account).toHaveBeenCalledTimes(1);
  });

  test("a verified snapshot supplies hints from the client's cwd and home and stays outside the renderer", () => {
    const env = {
      HOME: "/client/home",
      SSH_TTY: "/dev/pts/3",
      CC_CANDYBAR_CONFIG: "~/bar.json5",
      CLAUDE_CONFIG_DIR: "claude",
      TOKEN: "private-test-value",
    };
    const envKey = environmentKey(env);
    const checked = check(env, "/forged", {
      envKey,
      ssh: false,
      configEnv: "/forged",
      termCols: 117,
      extraField: env,
    });
    if (!checked.ok) throw new Error(checked.problems.join("; "));
    expect(checked.req.hints).toMatchObject({
      ssh: true,
      tmux: null,
      configEnv: "/client/home/bar.json5",
      claudeConfigDir: "/p/claude",
      termCols: 117,
    });
    expect(checked.req.requested.target.path).toBe("/client/home/bar.json5");
    expect(JSON.stringify(checked.req)).not.toContain("private-test-value");
    expect(checked.req).not.toHaveProperty("envKey");
    const overridden = check(env, undefined, {
      envKey,
      args: ["cc-candybar", "--config-only", "~/chosen.json5"],
    });
    if (!overridden.ok) throw new Error(overridden.problems.join("; "));
    expect(overridden.req.requested.target.path).toBe(
      "/client/home/chosen.json5",
    );
  });

  test("source verification uses the invoking client’s home and per-invocation PID", () => {
    const env = { HOME: "home", TMUX: "/private/server,1,0", TMUX_PANE: "%2" };
    for (const parentPid of [undefined, 0, -1, 1.5, "42", 42]) {
      const checked = check(env, undefined, {
        envKey: environmentKey(env),
        parentPid,
      });
      if (!checked.ok) throw new Error(checked.problems.join("; "));
      expect(checked.req.sourceConfigDir).toBe("/p/home/.claude");
      expect(checked.req.hints.parentPid).toBe(
        parentPid === 42 ? 42 : undefined,
      );
    }
  });

  // The launcher spawns Claude Code (C) as its child and, from inside C, sets
  // the variable to C's own pid; every process C starts inherits it: its
  // statusline client (parent C), and a stock claude started inside the
  // session (N), whose own statusline client has parent N.
  test("the attach launcher follows a session only where the marker names the Claude Code that ran its statusline", () => {
    const LAUNCHER = 4100;
    const CLAUDE = 4242;
    const NESTED = 5151;
    const follows = (marker: string | undefined, parentPid: number) => {
      const env = {
        HOME: "/h",
        ...(marker !== undefined && { [ATTACHED_PID_VARIABLE]: marker }),
      };
      const checked = check(env, undefined, {
        envKey: environmentKey(env),
        parentPid,
      });
      if (!checked.ok) throw new Error(checked.problems.join("; "));
      return launcherFollows(checked.req.hints);
    };
    // The attached Claude Code's statusline.
    expect(follows(String(CLAUDE), CLAUDE)).toBe(true);
    // A stock claude inside the session, and a mark naming the launcher.
    expect(follows(String(CLAUDE), NESTED)).toBe(false);
    expect(follows(String(LAUNCHER), CLAUDE)).toBe(false);
    // No mark, or one no runtime reads as a pid (Rust's u32 grammar).
    expect(follows(undefined, CLAUDE)).toBe(false);
    for (const marker of ["", "0", " 4242", "4242.0", "1e3", "0x10", "-4242"])
      expect(follows(marker, Number(marker) || CLAUDE)).toBe(false);
    expect(follows("+4242", CLAUDE)).toBe(true);
  });

  // An unkeyed client is older than the host: the facts it sends cannot name
  // the server, so the host takes no pane from it.
  test("an unkeyed client's tmux facts are refused, and name no pane", () => {
    const checked = check(undefined, undefined, {
      tmux: { socket: "/private/server", pane: "%2", truecolor: null },
    });
    if (!checked.ok) throw new Error(checked.problems.join("; "));
    expect(checked.req.hints).not.toHaveProperty("tmux");
    expect(checked.req).not.toHaveProperty("sourceConfigDir");
  });

  // A session new to the host is tied to its process's last by that
  // process's record, which a client outside tmux has too.
  test("a client that reports its process names where its record is kept, in tmux or out", () => {
    const checked = check({ HOME: "home" }, undefined, {
      envKey: environmentKey({ HOME: "home" }),
      parentPid: 42,
    });
    if (!checked.ok) throw new Error(checked.problems.join("; "));
    expect(checked.req.sourceConfigDir).toBe("/p/home/.claude");
  });

  // Both client runtimes report the environment, so this one reading is what
  // names the server for a session of either.
  test("the snapshot's $TMUX names the tmux server the session's hint carries", () => {
    const env = { TMUX: "/private/server,4242,0", TMUX_PANE: "%2" };
    const checked = check(env, undefined, { envKey: environmentKey(env) });
    if (!checked.ok) throw new Error(checked.problems.join("; "));
    expect(checked.req.hints.tmux).toEqual({
      socket: "/private/server",
      server: 4242,
      pane: "%2",
      truecolor: null,
    });
  });

  test("a malformed $TMUX draws the bar without tmux facts and carries its value to be said", () => {
    const env = { TMUX: "/private/server", TMUX_PANE: "%2" };
    const checked = check(env, undefined, { envKey: environmentKey(env) });
    if (!checked.ok) throw new Error(checked.problems.join("; "));
    expect(checked.req.hints.tmux).toEqual({ malformed: "/private/server" });
  });

  test("a $TMUX that names its server, or no tmux at all, is not malformed", () => {
    for (const env of [
      { TMUX: "/private/server,4242,0", TMUX_PANE: "%2" },
      { PATH: "/usr/bin" },
    ] as Array<Record<string, string>>) {
      const checked = check(env, undefined, { envKey: environmentKey(env) });
      if (!checked.ok) throw new Error(checked.problems.join("; "));
      expect(isMalformedTmux(checked.req.hints.tmux)).toBe(false);
    }
  });

  test("a malformed, missing or mismatched full report cannot register an environment", () => {
    for (const [env, envKey] of [
      [{}, "X".repeat(64)],
      [undefined, environmentKey({})],
      [{ VALUE: "private-test-value" }, environmentKey({})],
    ]) {
      const checked = check(env, undefined, { envKey });
      expect(checked).toMatchObject({
        ok: false,
        problems: [expect.stringContaining("envKey")],
      });
      expect(JSON.stringify(checked)).not.toContain("private-test-value");
    }
  });
  test("is the session's, with its facts over it, and the renderer's context holds none of it", () => {
    const checked = check(
      { PATH: "/usr/bin", TOKEN: "secret", CLAUDE_CONFIG_DIR: "/old" },
      "/u/.claude-z",
    );
    if (!checked.ok) throw new Error(checked.problems.join("; "));
    expect(checked.environment).toEqual({
      kind: "ok",
      value: {
        PATH: "/usr/bin",
        TOKEN: "secret",
        CLAUDE_CODE_SESSION_ID: "s1",
        CLAUDE_PROJECT_DIR: "/p",
        CLAUDE_CONFIG_DIR: "/u/.claude-z",
      },
    });
    expect(checked.req).not.toHaveProperty("env");
    expect(JSON.stringify(checked.req)).not.toContain("secret");
  });

  test("from a client that sends none, is no environment, and says why", () => {
    const checked = check(undefined);
    if (!checked.ok) throw new Error(checked.problems.join("; "));
    expect(checked.environment).toEqual({
      kind: "failed",
      reason: expect.stringMatching(/client sent no environment/),
    });
  });

  test("that is not an object of strings is a problem with the request", () => {
    for (const env of [["PATH"], { PATH: 1 }, "PATH=/usr/bin", null]) {
      const checked = check(env);
      expect(checked).toMatchObject({
        ok: false,
        problems: expect.arrayContaining([
          "request 'env' is not an object of strings",
        ]),
      });
    }
  });
});
