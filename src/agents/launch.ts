import { shellCommandLine, type AgentCommand } from "../agent-command.js";
import { conversationOf } from "../daemon/foundations/session-env.js";
import type { SessionSighting } from "../daemon/foundations/session-sighting.js";
import type { AgentDefinition, AgentLaunch } from "./types.js";

// What a session says that bringing it back depends on: where it ran, under
// which data directory, and whether its agent has started a conversation.
export type LaunchedSession = Pick<
  SessionSighting,
  "conversation" | "sessionId" | "dataDir"
> & {
  readonly workspace: Pick<
    SessionSighting["workspace"],
    "projectDir" | "addedDirs"
  >;
};

// [LAW:one-source-of-truth] The one place an agent's launch facts become a
// command: in the session's project directory, under its data directory by
// the agent's own variable for it (`variable`, its sessionVariables.dataDir;
// nothing set for the agent's default), with `args` followed by each added
// directory passed again, since no agent restores its added directories by
// itself.
function commandOf(
  launch: AgentLaunch,
  variable: string | null,
  session: LaunchedSession,
  args: readonly string[],
): AgentCommand {
  const { dataDir, workspace } = session;
  return {
    dir: workspace.projectDir,
    env:
      variable === null || dataDir === undefined ? [] : [[variable, dataDir]],
    program: launch.program,
    args: [
      ...args,
      ...workspace.addedDirs.flatMap((dir) => [launch.addDirFlag, dir]),
    ],
  };
}

// [LAW:types-are-the-program] The command that resumes a session: its agent
// continuing the conversation it started, or started afresh where the session
// ran before it has started one. Null for an agent cc-candybar cannot start
// (`launch` null), and for a conversation its agent cannot continue
// (`resumeArgs` null) — never a fresh start passed off as that conversation.
export function resumeCommandOf(
  agent: Pick<AgentDefinition, "sessionVariables" | "launch">,
  session: LaunchedSession,
): AgentCommand | null {
  const { launch } = agent;
  if (launch === null) return null;
  const at = (args: readonly string[]) =>
    commandOf(launch, agent.sessionVariables.dataDir, session, args);
  const conversation = conversationOf(session);
  if (conversation === undefined) return at(launch.startArgs);
  if (launch.resumeArgs === null) return null;
  return at([...launch.resumeArgs, conversation]);
}

// The shell line the bar's `⎘ resume` copies, or null when it offers none.
export function resumeLineOf(
  agent: Pick<AgentDefinition, "sessionVariables" | "launch">,
  session: LaunchedSession,
): string | null {
  const command = resumeCommandOf(agent, session);
  return command === null ? null : shellCommandLine(command);
}
