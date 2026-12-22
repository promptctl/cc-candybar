import { shellCommandLine, type AgentCommand } from "../agent-command.js";
import { LAUNCH_ID_VARIABLE } from "./launch-hint.js";
import { conversationOf } from "../daemon/foundations/session-env.js";
import type { SessionSighting } from "../daemon/foundations/session-sighting.js";
import type {
  AgentDefinition,
  AgentLaunch,
  AgentRelaunch,
  LaunchableAgent,
  SessionBirth,
} from "./types.js";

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

// [LAW:one-source-of-truth] The id an agent names a session with no
// conversation yet by its own process: its prefix and the process id. The
// launch that names such a session at birth and the hook that reads it name
// it the same way.
export const sessionOfProcess = (prefix: string, pid: number): string =>
  `${prefix}${pid}`;

// [LAW:types-are-the-program] The session an agent is born as: known at its
// birth, given the process it starts as; or one the agent names itself,
// which only its reports say.
export type BornSession =
  | { readonly kind: "known"; readonly of: (pid: number) => string }
  | { readonly kind: "reported" };

const REPORTED: BornSession = { kind: "reported" };

// How an agent is born under candybar: the arguments that start it as the
// session, and the session it is born as.
export interface Birth {
  readonly args: readonly string[];
  readonly session: BornSession;
}

// [LAW:dataflow-not-control-flow] The one projection of a SessionBirth, given
// the id candybar offers: an agent that starts under an id is passed the
// offered one and is born as it; one that names its session by its process
// is passed nothing and is born as its process's id; one that names its own
// is passed nothing and is born as a session its reports name. Null when the
// agent cannot start under the offered id. A launch's command and the host's
// check of a birth both read it here, so neither reads the birth's kind:
// each reads only whether the session is known at birth.
export function birthOf(birth: SessionBirth, offered: string): Birth | null {
  switch (birth.by) {
    case "candybar":
      return startsUnder(birth, offered)
        ? {
            args: [...birth.idArgs, offered],
            session: { kind: "known", of: () => offered },
          }
        : null;
    case "process":
      return {
        args: [],
        session: {
          kind: "known",
          of: (pid) => sessionOfProcess(birth.prefix, pid),
        },
      };
    case "agent":
      return { args: [], session: REPORTED };
  }
}

// Whether an agent that starts under an id candybar chooses takes this one.
export const startsUnder = (
  birth: Extract<SessionBirth, { by: "candybar" }>,
  id: string,
): boolean => new RegExp(birth.idPattern).test(id);

// What candybar starts an agent with, and the session the started process
// is: the start command (carrying the id candybar chose, for an agent that
// takes one) and the session the agent's own reports will name.
export interface FreshLaunch {
  readonly command: AgentCommand;
  readonly session: BornSession;
}

// The fresh start of an agent born as the offered session.
// [LAW:no-silent-failure] An agent that cannot start under the id candybar
// minted for it is a definition no launch can start, so it throws here,
// before anything runs.
export function bornCommand(
  agent: LaunchableAgent,
  place: LaunchPlace,
  dataDir: string | undefined,
  offered: string,
): FreshLaunch {
  const birth = birthOf(agent.launch.birth, offered);
  if (birth === null)
    throw new Error(
      `${agent.launch.program} does not start under the session id ${JSON.stringify(offered)}`,
    );
  return {
    command: commandOf(agent, place, dataDir, [
      ...agent.launch.startArgs,
      ...birth.args,
    ]),
    session: birth.session,
  };
}

// [LAW:one-source-of-truth] A command that starts an agent under a launch
// names that launch in the agent's environment (src/agents/launch-hint.ts), so every
// report the agent sends names it. A command a person runs, such as the
// copied resume line, starts no launch and names none.
const underLaunch = (
  command: AgentCommand,
  launchId: string,
): AgentCommand => ({
  ...command,
  env: [...command.env, [LAUNCH_ID_VARIABLE, launchId]],
});

// How an agent starts as candybar's own child, as the session `minted`
// names (for an agent that takes an id) and under the launch `launchId`.
export function freshLaunchOf(
  agent: LaunchableAgent,
  place: LaunchPlace,
  dataDir: string | undefined,
  minted: string,
  launchId: string,
): FreshLaunch {
  const fresh = bornCommand(agent, place, dataDir, minted);
  return { ...fresh, command: underLaunch(fresh.command, launchId) };
}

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
    : resuming(agent, resumeArgs, place, dataDir, conversation);
}

// [LAW:one-source-of-truth] How an agent resumes a conversation: the copied
// resume line and a restart both build it here.
const resuming = (
  agent: LaunchableAgent,
  resumeArgs: readonly string[],
  place: LaunchPlace,
  dataDir: string | undefined,
  conversation: string,
): AgentCommand =>
  commandOf(agent, place, dataDir, [...resumeArgs, conversation]);

// [LAW:types-are-the-program] An agent can restart in place when it can
// resume a conversation by id and start an empty one under that same id.
// Its launch definition supplies both commands.
type CandybarBirth = Extract<SessionBirth, { by: "candybar" }>;
export interface RelaunchableAgent extends LaunchableAgent {
  readonly displayName: string;
  readonly launch: AgentLaunch & {
    readonly resumeArgs: readonly string[];
    readonly birth: CandybarBirth & { readonly relaunch: AgentRelaunch };
  };
}

// [LAW:parse-dont-validate] The one narrowing of a definition to an agent
// whose session restarts in place, or null for one whose does not: the facts
// it states decide, never a flag.
export function relaunchOf(
  agent: Pick<AgentDefinition, "displayName" | "sessionVariables" | "launch">,
): RelaunchableAgent | null {
  const { launch } = agent;
  if (launch === null) return null;
  const { birth, resumeArgs } = launch;
  return resumeArgs === null || birth.by !== "candybar" || !birth.relaunch
    ? null
    : {
        displayName: agent.displayName,
        sessionVariables: agent.sessionVariables,
        launch: {
          ...launch,
          resumeArgs,
          birth: { ...birth, relaunch: birth.relaunch },
        },
      };
}

// The two ways a restarted session starts, both carrying the running
// session's runtime options in front: resuming its conversation, once the
// agent saved one, or starting it afresh under its own id, when it had not.
export interface RelaunchCommands {
  readonly resume: AgentCommand;
  readonly start: AgentCommand;
}

// [LAW:one-source-of-truth] A restart's commands are the agent's own resume
// and fresh launch for the session, so a change to how the agent resumes or
// passes added directories reaches the copied resume line, a launch and a
// restart alike.
export function relaunchCommandsOf(
  agent: RelaunchableAgent,
  place: LaunchPlace,
  dataDir: string | undefined,
  session: string,
  carried: readonly string[],
  launchId: string,
): RelaunchCommands {
  const carrying = (command: AgentCommand): AgentCommand =>
    underLaunch({ ...command, args: [...carried, ...command.args] }, launchId);
  return {
    resume: carrying(
      resuming(agent, agent.launch.resumeArgs, place, dataDir, session),
    ),
    start: carrying(bornCommand(agent, place, dataDir, session).command),
  };
}

// [LAW:types-are-the-program] The options a restart carries, or why it
// cannot carry them.
export type CarriedArgs =
  | { readonly kind: "args"; readonly args: readonly string[] }
  | { readonly kind: "refused"; readonly reason: string };

const isFlag = (token: string): boolean =>
  token.startsWith("-") && token !== "-";

// The options that start the agent again, from the argv it was started with
// (`argv[0]` the program), read as its own option parser reads them.
// Positional words are the prompt the session opened with, which already ran,
// so they are dropped with every option the agent's table drops.
export function carriedArgs(
  agent: Pick<RelaunchableAgent, "displayName" | "launch">,
  argv: readonly string[],
): CarriedArgs {
  const { displayName } = agent;
  const { relaunch } = agent.launch.birth;
  const kept: string[] = [];
  const tokens = argv.slice(1);
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i]!;
    i += 1;
    // `--` ends the options: everything after it is the opening prompt.
    if (token === "--") break;
    if (!isFlag(token)) continue;
    const eq = token.indexOf("=");
    const name = eq === -1 ? token : token.slice(0, eq);
    const rule = relaunch.carriedFlags.get(name);
    if (rule === undefined)
      return {
        kind: "refused",
        reason: `${displayName} was started with ${name}, which cc-candybar does not know how to carry to a restart`,
      };
    if (rule.carry === "refuse")
      return {
        kind: "refused",
        reason: `Automatic resume is unavailable for ${displayName} sessions using ${name}`,
      };
    // `--flag=value` carries its value in the token itself.
    const taken =
      eq !== -1
        ? []
        : rule.arity === "one"
          ? tokens.slice(i, i + 1)
          : rule.arity === "optional"
            ? tokens.slice(i, i + 1).filter((t) => !isFlag(t))
            : rule.arity === "variadic"
              ? takeWhile(tokens.slice(i), (t) => !isFlag(t))
              : [];
    if (rule.arity === "one" && eq === -1 && taken.length === 0)
      return {
        kind: "refused",
        reason: `${displayName} was started with ${name} and no value after it`,
      };
    i += taken.length;
    if (rule.carry === "keep") kept.push(token, ...taken);
  }
  return { kind: "args", args: kept };
}

function takeWhile<T>(xs: readonly T[], ok: (x: T) => boolean): T[] {
  const end = xs.findIndex((x) => !ok(x));
  return end === -1 ? [...xs] : xs.slice(0, end);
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
