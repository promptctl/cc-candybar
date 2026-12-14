import { shellCommandLine, type AgentCommand } from "../agent-command.js";
import { conversationOf } from "../daemon/foundations/session-env.js";
import type { SessionSighting } from "../daemon/foundations/session-sighting.js";
import type { AgentDefinition, LaunchableAgent } from "./types.js";

// Where an agent starts: its project directory, and the directories added to
// it.
export type LaunchPlace = Pick<
  SessionSighting["workspace"],
  "projectDir" | "addedDirs"
>;

// What a session says that bringing it back depends on: where it ran, under
// which data directory, and whether its agent has started a conversation.
export type LaunchedSession = Pick<
  SessionSighting,
  "conversation" | "sessionId" | "dataDir"
> & { readonly workspace: LaunchPlace };

// [LAW:parse-dont-validate] The one narrowing of a definition to an agent
// cc-candybar can start, or null for one it cannot (`launch` null).
export const launchableOf = (
  agent: Pick<AgentDefinition, "sessionVariables" | "launch">,
): LaunchableAgent | null =>
  agent.launch === null
    ? null
    : { sessionVariables: agent.sessionVariables, launch: agent.launch };

// [LAW:one-source-of-truth] The one place an agent's launch facts become a
// command: in its project directory, with its own variables, and its data
// directory set by the agent's variable for it (sessionVariables.dataDir) —
// unset for the agent's default, so a process started from it never inherits
// another directory from whatever starts it. Each added directory is passed again after
// `args`, since no agent restores them by itself.
function commandOf(
  { sessionVariables, launch }: LaunchableAgent,
  place: LaunchPlace,
  dataDir: string | undefined,
  args: readonly string[],
): AgentCommand {
  const variable = sessionVariables.dataDir;
  const flag = launch.addDirFlag;
  return {
    dir: place.projectDir,
    env: [
      ...launch.env,
      ...(variable === null ? [] : [[variable, dataDir ?? null] as const]),
    ],
    program: launch.program,
    args: [
      ...args,
      ...(flag === null ? [] : place.addedDirs.flatMap((dir) => [flag, dir])),
    ],
  };
}

// The command that starts the agent afresh at a place, under a data
// directory (undefined: the agent's default).
export const startCommandOf = (
  agent: LaunchableAgent,
  place: LaunchPlace,
  dataDir: string | undefined,
): AgentCommand => commandOf(agent, place, dataDir, agent.launch.startArgs);

// The command that resumes one of the agent's conversations by its id, or
// null for an agent that cannot resume one.
export function resumeCommandOf(
  agent: LaunchableAgent,
  place: LaunchPlace,
  dataDir: string | undefined,
  conversation: string,
): AgentCommand | null {
  const { resumeArgs } = agent.launch;
  return resumeArgs === null
    ? null
    : commandOf(agent, place, dataDir, [...resumeArgs, conversation]);
}

// [LAW:types-are-the-program] The shell line the bar's `⎘ resume` copies:
// the session's conversation resumed, or its agent started afresh where it
// ran before it has started one. Null when the bar offers none — for an agent
// cc-candybar cannot start, and for a conversation its agent cannot resume,
// never a fresh start passed off as that conversation.
export function resumeLineOf(
  definition: Pick<AgentDefinition, "sessionVariables" | "launch">,
  session: LaunchedSession,
): string | null {
  const agent = launchableOf(definition);
  if (agent === null) return null;
  const { workspace, dataDir } = session;
  const conversation = conversationOf(session);
  const command =
    conversation === undefined
      ? startCommandOf(agent, workspace, dataDir)
      : resumeCommandOf(agent, workspace, dataDir, conversation);
  return command === null ? null : shellCommandLine(command);
}
