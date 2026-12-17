// A coding agent started under the bar from a click: a new tmux window beside
// the clicked session's pane runs `cc-candybar launch <agent> <dir>`, so the
// agent is sighted from birth by the launch itself (src/agent-launch).
//
// [LAW:effects-at-boundaries] The window is opened here, at the tmux edge,
// on the server the session's pane hint names (src/proc/tmux.ts), and the
// agent inherits the session's environment as its client reported it, never
// the tmux server's or the daemon's own.

import { constants } from "node:fs";
import { AGENT_SPAWN_VARIABLES } from "../agents/registry.js";
import { ATTACHED_PID_VARIABLE } from "../attach-launcher.js";
import { regularFileWith } from "../path-search.js";
import type { Launcher } from "../proc/launcher.js";
import { runTmuxAsync, type Commands } from "../proc/tmux.js";
import type { Act } from "../renderer-interface/interface.js";
import { TMUX_ENV } from "../tmux-hint.js";
import type {
  Environment,
  SessionEnvironment,
} from "./foundations/session-env.js";
import type { SessionId } from "./foundations/session-id.js";
import { BadVerbArgs } from "./foundations/verb-error.js";
import type { RunEnd } from "./runs.js";

export type LaunchAgentAct = Extract<Act, { kind: "launch-agent" }>;

export interface AgentWindowDeps {
  readonly launcher: Pick<Launcher, "launch">;
  readonly environmentOf: (session: SessionId) => SessionEnvironment;
}

// [LAW:one-source-of-truth] The variables that place the clicked session
// and must not reach the agent: what any agent leaves in what it spawns, and
// the attach launcher's mark. tmux starts a window in its server's
// environment with `-e` laid over it, and `-e` cannot unset, so the window's
// command unsets them, whichever of the two carried them.
const UNINHERITED: readonly string[] = [
  ...AGENT_SPAWN_VARIABLES,
  ATTACHED_PID_VARIABLE,
];
// tmux's own variables, which it sets afresh for the pane it opens.
const TMUX_OWN: readonly string[] = [TMUX_ENV.socket, TMUX_ENV.pane];
const NOT_GIVEN: ReadonlySet<string> = new Set([...UNINHERITED, ...TMUX_OWN]);

// The session's environment as `new-window -e` flags.
const environmentFlags = (environment: Environment): string[] =>
  Object.entries(environment).flatMap(([name, value]) =>
    NOT_GIVEN.has(name) ? [] : ["-e", `${name}=${value}`],
  );

export async function openAgentWindow(
  deps: AgentWindowDeps,
  act: LaunchAgentAct,
): Promise<RunEnd> {
  // [LAW:no-silent-failure] A session whose environment the host does not
  // hold launches nothing: the host's own environment is never a session's.
  const environment = deps.environmentOf(act.session);
  if (environment.kind === "failed") throw new BadVerbArgs(environment.reason);
  // The window would open and die at once with nothing on the bar to say why.
  if (!regularFileWith(act.command, constants.X_OK))
    throw new BadVerbArgs(
      `${act.command} is not a program this machine can run; reinstall cc-candybar`,
    );
  const tmux = async (
    category: "agent-window.read" | "agent-window.open",
    commands: Commands,
  ): Promise<string> => {
    const r = await runTmuxAsync(deps.launcher, act.pane, category, commands);
    if (r.kind !== "ok") throw new BadVerbArgs(r.reason);
    return r.stdout.trim();
  };
  const window = await tmux("agent-window.read", [
    ["display-message", "-p", "-t", act.pane.pane, "#{window_id}"],
  ]);
  if (!/^@\d+$/.test(window))
    throw new Error(`tmux named the window of ${act.pane.pane} ${window}`);
  // [LAW:no-silent-failure] `launch` refuses a directory that is gone rather
  // than start the agent wherever tmux falls back to. A launch that fails
  // keeps its window, so its reason stays on screen; one that ends well
  // closes it. Both commands run on one tmux queue, so the option lands on
  // the new pane before its program can exit.
  const pane = await tmux("agent-window.open", [
    [
      "new-window",
      "-a",
      "-t",
      window,
      "-c",
      act.dir,
      ...environmentFlags(environment.value),
      "-P",
      "-F",
      "#{pane_id}",
      "--",
      "/usr/bin/env",
      ...UNINHERITED.flatMap((name) => ["-u", name]),
      act.command,
      "launch",
      act.agent,
      act.dir,
    ],
    ["set-option", "-p", "remain-on-exit", "failed"],
  ]);
  return {
    outcome: { kind: "ok" },
    said: `opened ${pane} beside ${act.pane.pane} in ${act.dir}`,
  };
}
