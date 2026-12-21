// A coding agent started under the bar from a click: a new tmux window beside
// the clicked session's pane runs `cc-candybar launch <agent> <dir>`, so the
// agent is sighted from birth by the launch itself (src/agent-launch).
//
// [LAW:effects-at-boundaries] The window is opened here, at the tmux edge,
// on the server the session's pane hint names (src/proc/tmux.ts), and the
// agent starts in the session's environment, never the tmux server's or the
// daemon's own, less what places the clicked session, in the project.

import { constants } from "node:fs";
import { FRESH_AGENT_UNSET } from "./fresh-agent.js";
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

// [LAW:one-source-of-truth] What tmux sets afresh for the pane it opens:
// where the pane is, and the terminal it emulates. A session's report may
// carry neither as the pane's own (a feeder's carries the feeder's), so the
// pane takes them from tmux alone.
const PANE_OWN = [TMUX_ENV.socket, TMUX_ENV.pane, "TERM"] as const;

// [LAW:one-source-of-truth] The variables that place the clicked session
// and must not reach the agent: what any agent leaves in what it spawns, the
// attach launcher's mark, what tmux sets for the new pane, and the shell's
// record of where the client was before, which is the client's.
const NOT_GIVEN: ReadonlySet<string> = new Set([
  ...FRESH_AGENT_UNSET,
  ...PANE_OWN,
  "OLDPWD",
]);

// [LAW:one-source-of-truth] tmux starts the pane in its server's environment
// and cannot clear it, so the program starts from `env -i` with the session's
// environment alone, beside tmux's own for this pane. Every variable word is
// a positional argument; the script itself is constant.
const WINDOW_SCRIPT = `exec /usr/bin/env -i ${PANE_OWN.map((name) => `${name}="$${name}"`).join(" ")} "$@"`;

// The program a launch window runs: the client's `cc-candybar launch` in the
// session's environment, whose working directory is the project's.
export const windowProgram = (
  environment: Environment,
  act: Pick<LaunchAgentAct, "command" | "agent" | "dir">,
): string[] => [
  "/bin/sh",
  "-c",
  WINDOW_SCRIPT,
  "sh",
  ...Object.entries({ ...environment, PWD: act.dir }).flatMap(
    ([name, value]) => (NOT_GIVEN.has(name) ? [] : [`${name}=${value}`]),
  ),
  act.command,
  "launch",
  act.agent,
  act.dir,
];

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
  // closes it. A window that cannot keep itself fails the click.
  // [LAW:no-ambient-temporal-coupling] tmux's command queue orders the two:
  // one invocation's commands run in turn before the server reaps any pane's
  // program, and the pane new-window opens is the current one for the next
  // command, so the option lands on the new pane before its program can end.
  const pane = await tmux("agent-window.open", [
    [
      "new-window",
      "-a",
      "-t",
      window,
      "-c",
      act.dir,
      "-P",
      "-F",
      "#{pane_id}",
      "--",
      ...windowProgram(environment.value, act),
    ],
    ["set-option", "-p", "remain-on-exit", "failed"],
  ]);
  return {
    outcome: { kind: "ok" },
    said: `opened ${pane} beside ${act.pane.pane} in ${act.dir}`,
  };
}
