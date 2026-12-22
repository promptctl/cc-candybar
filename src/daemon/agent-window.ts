// A coding agent started under the bar from a click: a new tmux window beside
// the clicked session's pane runs `launch <agent> <dir>` of the session's
// client's bundle, so the agent is sighted from birth by the launch itself
// (src/agent-launch).
//
// [LAW:effects-at-boundaries] The window is opened here, at the tmux edge,
// on the server the session's pane hint names (src/proc/tmux.ts), and the
// agent starts in the session's environment, never the tmux server's or the
// daemon's own, less what places the clicked session, in the project.

import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { FRESH_AGENT_UNSET } from "./fresh-agent.js";
import { regularFileWith } from "../path-search.js";
import type { LaunchCategory, Launcher } from "../proc/launcher.js";
import {
  runTmuxAsync,
  tmuxExecutable,
  type Commands,
  type TmuxRun,
} from "../proc/tmux.js";
import type { Act } from "../renderer-interface/interface.js";
import { shellWord } from "../shell-word.js";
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

// [LAW:one-source-of-truth] The script a launch window runs: the client's
// `launch` in the session's environment, whose working directory is the
// project's. tmux starts the pane in its server's environment and cannot
// clear it, so the launch starts from `env -i` with the session's
// environment alone, beside tmux's own for this pane. `env` runs node itself,
// found on the session's PATH as the client finds it, never the package's
// `cc-candybar`: that may be a `#!/bin/sh` script, and dash drops every
// variable whose name is no shell identifier (an exported bash function, a
// name with `-` or `.`) from what it passes on.
export const launchScript = (
  environment: Environment,
  act: Pick<LaunchAgentAct, "bundle" | "agent" | "dir">,
): string =>
  [
    "exec /usr/bin/env -i",
    ...PANE_OWN.map((name) => `${name}="$${name}"`),
    ...Object.entries({ ...environment, PWD: act.dir }).flatMap(
      ([name, value]) =>
        NOT_GIVEN.has(name) ? [] : [shellWord(`${name}=${value}`)],
    ),
    ...["node", act.bundle, "launch", act.agent, act.dir].map(shellWord),
  ].join(" ");

// The launch script reaches the pane as a tmux paste buffer, never as words
// of the tmux command: tmux refuses a command message past about 16 KB, and a
// session's environment alone can be larger. The window's own program is
// constant: it reads the buffer back through tmux, deletes it, and runs what
// it read in its own shell, so the agent keeps the terminal's stdin and no
// single argument carries the whole script. A read or delete that fails ends
// the window with tmux's own words and runs nothing.
const LOADER =
  'script=$("$1" -S "$2" save-buffer -b "$3" -) && "$1" -S "$2" delete-buffer -b "$3" && eval "$script"';

// The program a launch window runs: the loader, given the tmux executable,
// the server's socket and the buffer that holds the launch script.
export const windowProgram = (
  tmux: string,
  socket: string,
  buffer: string,
): string[] => ["/bin/sh", "-c", LOADER, "sh", tmux, socket, buffer];

type AgentWindowCategory = Extract<LaunchCategory, `agent-window.${string}`>;

// What tmux answered, or the click refused with tmux's reason.
const said = (run: TmuxRun): string => {
  if (run.kind !== "ok") throw new BadVerbArgs(run.reason);
  return run.stdout.trim();
};

export async function openAgentWindow(
  deps: AgentWindowDeps,
  act: LaunchAgentAct,
): Promise<RunEnd> {
  // [LAW:no-silent-failure] A session whose environment the host does not
  // hold launches nothing: the host's own environment is never a session's.
  const environment = deps.environmentOf(act.session);
  if (environment.kind === "failed") throw new BadVerbArgs(environment.reason);
  // The window would open and die at once with nothing on the bar to say why.
  if (!regularFileWith(act.bundle, constants.R_OK))
    throw new BadVerbArgs(
      `${act.bundle} is not a bundle this machine can read; reinstall cc-candybar`,
    );
  const tmux = (
    category: AgentWindowCategory,
    commands: Commands,
    stdin?: string,
  ): Promise<TmuxRun> =>
    runTmuxAsync(deps.launcher, act.pane, category, commands, stdin);
  const window = said(
    await tmux("agent-window.read", [
      ["display-message", "-p", "-t", act.pane.pane, "#{window_id}"],
    ]),
  );
  if (!/^@\d+$/.test(window))
    throw new Error(`tmux named the window of ${act.pane.pane} ${window}`);
  // [LAW:single-enforcer] The pane starts in the server's environment, which
  // need not find tmux where the daemon does.
  const executable = await tmuxExecutable(deps.launcher, "agent-window.read");
  const buffer = `cc-candybar-launch-${randomUUID()}`;
  // [LAW:no-silent-failure] `launch` refuses a directory that is gone rather
  // than start the agent wherever tmux falls back to. A launch that fails
  // keeps its window, so its reason stays on screen; one that ends well
  // closes it. A window that cannot keep itself fails the click.
  // [LAW:no-ambient-temporal-coupling] tmux's command queue orders the two:
  // one invocation's commands run in turn before the server reaps any pane's
  // program, and the pane new-window opens is the current one for the next
  // command, so the option lands on the new pane before its program can end.
  const opened = await tmux(
    "agent-window.open",
    [
      ["load-buffer", "-b", buffer, "-"],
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
        ...windowProgram(executable, act.pane.socket, buffer),
      ],
      ["set-option", "-p", "remain-on-exit", "failed"],
    ],
    launchScript(environment.value, act),
  );
  // [LAW:no-silent-failure] A run tmux refused partway may leave the buffer,
  // and the session's environment in it, on the server: no window reads a
  // buffer whose window never opened. Only a failed run ran commands. Its
  // window may have read the buffer already, which leaves it gone as sought.
  // A buffer that stays is said beside the open's own reason.
  if (opened.kind === "failed") {
    const discarded = await tmux("agent-window.discard", [
      ["delete-buffer", "-b", buffer],
    ]);
    throw new BadVerbArgs(
      discarded.kind === "failed" &&
        !discarded.reason.includes(`unknown buffer: ${buffer}`)
        ? `${opened.reason}; the launch's environment stays in tmux buffer ${buffer}: ${discarded.reason}`
        : opened.reason,
    );
  }
  const pane = said(opened);
  return {
    outcome: { kind: "ok" },
    said: `opened ${pane} beside ${act.pane.pane} in ${act.dir}`,
  };
}
