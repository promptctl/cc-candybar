import { shellCommandLine, type AgentCommand } from "../agent-command.js";
import { conversationOf } from "../daemon/foundations/session-env.js";
import type { SessionSighting } from "../daemon/foundations/session-sighting.js";
import type { AgentDefinition, AgentLaunch } from "./types.js";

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

type Launchable = Pick<AgentDefinition, "sessionVariables" | "launch">;

// [LAW:one-source-of-truth] The one place an agent's launch facts become a
// command: in its project directory, with its own variables, and its data
// directory set by the agent's variable for it (sessionVariables.dataDir) —
// unset for the agent's default, so the command never inherits another
// directory from whatever runs it. Each added directory is passed again after
// `args`, since no agent restores them by itself.
function commandOf(
  agent: Pick<AgentDefinition, "sessionVariables">,
  launch: AgentLaunch,
  place: LaunchPlace,
  dataDir: string | undefined,
  args: readonly string[],
): AgentCommand {
  const variable = agent.sessionVariables.dataDir;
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
  agent: Pick<AgentDefinition, "sessionVariables">,
  launch: AgentLaunch,
  place: LaunchPlace,
  dataDir: string | undefined,
): AgentCommand => commandOf(agent, launch, place, dataDir, launch.startArgs);

// The command that continues one of the agent's conversations, or null when
// the agent cannot: cc-candybar cannot start it, or it cannot continue a
// conversation.
export function continueCommandOf(
  agent: Launchable,
  place: LaunchPlace,
  dataDir: string | undefined,
  conversation: string,
): AgentCommand | null {
  const { launch } = agent;
  return launch === null || launch.resumeArgs === null
    ? null
    : commandOf(agent, launch, place, dataDir, [
        ...launch.resumeArgs,
        conversation,
      ]);
}

// [LAW:types-are-the-program] The shell line the bar's `⎘ resume` copies:
// the session's conversation continued, or its agent started afresh where it
// ran before it has started one. Null when the bar offers none — never a
// fresh start passed off as a conversation the agent cannot continue.
export function resumeLineOf(
  agent: Launchable,
  session: LaunchedSession,
): string | null {
  const { launch } = agent;
  const conversation = conversationOf(session);
  const command =
    conversation !== undefined
      ? continueCommandOf(
          agent,
          session.workspace,
          session.dataDir,
          conversation,
        )
      : launch === null
        ? null
        : startCommandOf(agent, launch, session.workspace, session.dataDir);
  return command === null ? null : shellCommandLine(command);
}
