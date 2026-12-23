// The one crossing an untrusted request makes into a checked session request
// (VerifiedRender): a render's, from the statusline client, and a launch's
// birth, from the launcher that started the agent. A launch is checked here
// too, so the stamp stays this checkpoint's alone.

import { parseArgs } from "node:util";
import { isAbsolute, resolve } from "node:path";
import { explicitConfigPath, type UserHome } from "../utils/user-path";
import { agentForHook, startableAgentOf } from "../agents/registry.js";
import { birthOf } from "../agents/launch.js";
import { detectLaunchId } from "../agents/launch-hint.js";
import type { AgentDefinition, LaunchableAgent } from "../agents/types.js";
import type { LaunchFacts } from "./launched-sessions.js";
import { environmentHints } from "../client-hints";
import { paneHint } from "../tmux-hint";
import {
  CONFIG_FLAGS,
  isConfigFlag,
  requestedConfigTarget,
  type RequestedTarget,
} from "../config-hint";
import {
  parseObservedHints,
  type ClientHints,
  ENVIRONMENT_NEEDED,
  refusedHints,
  type LaunchRequest,
  type ReaderRenderRequest,
  type SessionRenderRequest,
  type RefusedArg,
  sanitizePid,
} from "./foundations/protocol";
import { RENDER_ENCODINGS, type RenderEncoding } from "../render/encodings";
import { parseSessionId, type SessionId } from "./foundations/session-id";
import type { RuntimeStats } from "./stats";
import type { DaemonLogger } from "../utils/logger";
import { validateHookData } from "../utils/schema-validator.js";
import type {
  CheckedRenderRequest,
  CheckedRequestFields,
} from "../renderer-interface/request-context.js";
import {
  sightingOfHook,
  sightingOfLaunch,
} from "./foundations/session-sighting.js";
import {
  parseClientDeadline,
  type ClientDeadline,
} from "./foundations/request-deadline.js";
import {
  sessionEnvironment,
  environmentKey,
  type Environment,
  type KeyedEnvironment,
  type RegisteredEnvironment,
  type SessionFacts,
  type SessionVariables,
} from "./foundations/session-env.js";
import type { ProcessRecordSource } from "./session-continuity.js";

// [LAW:single-enforcer][LAW:no-silent-failure] Both config flags name paths
// relative to the client. The last config flag decides the path and scope.
// Tokens also carry every refused flag or positional for the bar's error.
function parseRenderArgs(
  args: string[],
  cwd: string,
  home: UserHome,
  configEnv: string | undefined,
):
  | { target: RequestedTarget; refusedArgs: readonly RefusedArg[] }
  | { problem: string } {
  const { tokens } = parseArgs({
    args: args.slice(1), // skip binary path
    options: CONFIG_FLAGS,
    strict: false,
    tokens: true,
    allowPositionals: true,
  });
  // A value-taking option in loose parseArgs can consume another option.
  // Refuse that ambiguity for the config flags, before discovering anything.
  for (const token of tokens) {
    if (
      token.kind === "option" &&
      isConfigFlag(token.name) &&
      token.inlineValue === false &&
      token.value?.startsWith("--") &&
      isConfigFlag(token.value.slice(2).split("=", 1)[0] ?? "")
    )
      return {
        problem: token.rawName + " names no file before " + token.value,
      };
  }
  // [LAW:one-source-of-truth] The last config option decides both the path and
  // whether it is refused, so the two cannot disagree.
  const config = tokens
    .filter(
      (t): t is Extract<typeof t, { kind: "option" }> =>
        t.kind === "option" && isConfigFlag(t.name),
    )
    .at(-1);
  const path = explicitConfigPath(cwd, config?.value, home);
  if (config?.name === "config-only" && path === undefined)
    return { problem: "--config-only needs a path" };
  const refused = tokens.flatMap((t): RefusedArg[] => {
    switch (t.kind) {
      case "option":
        return !isConfigFlag(t.name)
          ? [{ arg: t.rawName, why: "unknown" }]
          : t === config && t.value === undefined
            ? [{ arg: t.rawName, why: "no-value" }]
            : [];
      case "positional":
        return [{ arg: t.value, why: "positional" }];
      // `--` only ends the flags; the words after it are positionals.
      case "option-terminator":
        return [];
    }
  });
  return {
    target: requestedConfigTarget(
      path,
      configEnv,
      config?.name === "config-only" ? "config-only" : "config",
    ),
    // In argv order, each refusal once.
    refusedArgs: refused.filter(
      (r, i) =>
        refused.findIndex((o) => o.arg === r.arg && o.why === r.why) === i,
    ),
  };
}

// [LAW:parse-dont-validate] The request's `encoding`: absent is `ansi`, what a
// client sends by saying nothing, and anything else is refused, never read as
// `ansi`: a reader would parse bytes it did not ask for.
function parseRenderEncoding(
  raw: unknown,
): { ok: true; encoding: RenderEncoding } | { ok: false; problem: string } {
  if (raw === undefined) return { ok: true, encoding: "ansi" };
  const encoding = RENDER_ENCODINGS.find((name) => name === raw);
  return encoding !== undefined
    ? { ok: true, encoding }
    : {
        ok: false,
        problem: `request 'encoding' is not one of ${RENDER_ENCODINGS.join(", ")}: ${JSON.stringify(raw)}`,
      };
}

declare const VERIFIED_RENDER: unique symbol;

// [LAW:types-are-the-program][LAW:parse-dont-validate] One stamped result
// pairing a checked render request with the session environment registered
// alongside it. Only checkRenderRequest and checkBirth construct it, so a
// caller cannot pair one session's request with another session's
// environment.
export interface VerifiedRender {
  readonly ok: true;
  readonly req: CheckedRenderRequest;
  // Host-only; the renderer receives only req.
  readonly registration: RegisteredEnvironment;
  // Host-only; links `/clear` continuity without riding on the renderer wire.
  readonly processRecord: ProcessRecordSource;
  // Host-only; where the environment the render ran under came from: the
  // request's own, or the launch that started the agent a feeder relays.
  readonly environmentFrom: EnvironmentSource;
  readonly [VERIFIED_RENDER]: true;
}

// What checkRenderRequest builds before stamping it as VerifiedRender.
type VerifiedRenderFields = Omit<VerifiedRender, typeof VERIFIED_RENDER>;

type CheckedRender =
  | VerifiedRender
  // A refused request keeps the deadline it stated, if that much parsed.
  | { ok: false; problems: string[]; deadline: ClientDeadline | null };

type CheckInputs = [
  stats: Pick<RuntimeStats, "firstSightOfUnknownHookField">,
  log: DaemonLogger,
  lookup: EnvironmentLookup,
];
// What the host has heard of its sessions: the environment a session reported
// under a key, and the account's home, which a session whose environment sets
// no HOME resolves against.
export interface EnvironmentLookup {
  readonly reportedFor: (
    session: SessionId,
    key: string,
  ) => RegisteredEnvironment | null;
  // The environment of the agent a standing launch started as this process.
  readonly launchedEnvironment: (pid: number) => KeyedEnvironment | null;
  readonly accountHome: () => string;
}
interface EnvironmentChallenge {
  readonly need: typeof ENVIRONMENT_NEEDED;
  readonly deadline: ClientDeadline;
}

// [LAW:one-source-of-truth] The deadline the checkpoint read, whatever its
// verdict: null for a request whose deadline was itself refused.
export const deadlineRead = (
  checked: CheckedRender | EnvironmentChallenge,
): ClientDeadline | null =>
  "need" in checked
    ? checked.deadline
    : checked.ok
      ? checked.req.deadline
      : checked.deadline;

// A full render always has a final verdict. A reference can ask for a snapshot
// once its hook, arguments, session id and deadline have crossed this checkpoint.
export function checkRenderRequest(
  req: ReaderRenderRequest,
  ...inputs: CheckInputs
): CheckedRender;
export function checkRenderRequest(
  req: ReaderRenderRequest | SessionRenderRequest,
  ...inputs: CheckInputs
): CheckedRender | EnvironmentChallenge;
export function checkRenderRequest(
  req: ReaderRenderRequest | SessionRenderRequest,
  stats: CheckInputs[0],
  log: DaemonLogger,
  lookup: EnvironmentLookup,
): CheckedRender | EnvironmentChallenge {
  // [LAW:single-enforcer] The one place a payload's agent is chosen: every
  // step below reads this definition, and the sighting carries its id.
  const raw: Record<string, unknown> =
    req.hookData !== null &&
    typeof req.hookData === "object" &&
    !Array.isArray(req.hookData)
      ? (req.hookData as unknown as Record<string, unknown>)
      : {};
  const choice = agentForHook(raw);
  if (choice.kind === "refused")
    return { ok: false, problems: [choice.reason], deadline: null };
  const { agent, by: agentChosenBy } = choice;
  // [LAW:single-enforcer] One trust-boundary check for incoming hookData:
  // the common shape every agent's payload shares (session, transcript, cwd,
  // workspace, model), and the top-level keys the sending agent's profile
  // knows. Required-field problems are *protocol* failures (every agent
  // sends these — their absence means the sender is broken or malicious);
  // unknown fields are advisory (the agent may have added something). What
  // only one agent sends is its profile's parse.
  const { report } = validateHookData(raw, agent.hook);
  // [LAW:no-silent-failure][LAW:types-are-the-program] Gate hard on
  // schema violations. Continuing with `workspace?.project_dir` would
  // collapse "absent" into an empty-string cache key — silently sharing
  // one entry across every malformed request — and downstream code would
  // have to defend against an empty projectDir forever. Reject here so
  // the types downstream carry the strongest true theorem: by the time
  // a cache entry is built, projectDir/cwd are real non-empty strings.
  const wireProblems: string[] = [];
  for (const path of report.missingRequired) {
    wireProblems.push(`missing required field '${path}'`);
  }
  for (const { path, expected, got } of report.typeMismatches) {
    wireProblems.push(`field '${path}' expected ${expected}, got ${got}`);
  }
  // The physical terminal and the program that sent the request are live
  // observations, parsed off the request once.
  const observed = parseObservedHints(req);
  // [LAW:single-enforcer] The session id crosses the one session-id
  // checkpoint, as a subscribe's and a click's do. A session with no
  // conversation yet is its agent's process until one starts.
  // [LAW:parse-dont-validate] The agent's own reading of the payload, once:
  // the session it names, its sections and its facts.
  const parsed = agent.hook.parse(raw, observed.parentPid);
  const { identity } = parsed;
  const sessionId =
    identity.kind !== "ok"
      ? ({
          ok: false,
          problem: identity.kind === "failed" ? identity.reason : "is absent",
        } as const)
      : parseSessionId(identity.value.rawId);
  if (!sessionId.ok) {
    wireProblems.push(`field 'session_id' ${sessionId.problem}`);
  }
  const conversation =
    identity.kind === "ok" ? identity.value.conversation : "started";
  // [LAW:parse-dont-validate] Absolute, not merely non-empty: the
  // request's cwd anchors a relative `--config` (parseRenderArgs), and a
  // relative anchor would resolve against the daemon's own cwd
  // (brandon-config-nuq6). Both clients send their process cwd.
  // The cwd is untrusted JSON too: a value that is not a string is refused
  // here, never handed to isAbsolute, which would throw past the render event.
  if (typeof req.cwd !== "string" || !isAbsolute(req.cwd)) {
    wireProblems.push(
      `request 'cwd' is not an absolute path: ${JSON.stringify(req.cwd)}`,
    );
  }
  // The project directory too: it resolves the project's config layer and is
  // kept in the session book, which reads back only absolute paths. Its
  // type is the schema's, checked above.
  const projectDir: unknown = req.hookData?.workspace?.project_dir;
  if (typeof projectDir === "string" && !isAbsolute(projectDir)) {
    wireProblems.push(
      `field 'workspace.project_dir' is not an absolute path: ${JSON.stringify(projectDir)}`,
    );
  }
  // [LAW:single-enforcer] This directory selects the host's checkout
  // observation. A reported path is absolute. Only an omitted one uses cwd.
  const currentDir = req.hookData?.workspace?.current_dir;
  if (typeof currentDir === "string" && !isAbsolute(currentDir)) {
    wireProblems.push(
      `field 'workspace.current_dir' is not an absolute path: ${JSON.stringify(currentDir)}`,
    );
  }
  // The args too: parseRenderArgs reads them below, outside the render's own
  // error path, so a value that is not a list of strings is refused here
  // rather than thrown past the render event.
  if (
    !Array.isArray(req.args) ||
    !(req.args as unknown[]).every((a) => typeof a === "string")
  ) {
    wireProblems.push(
      `request 'args' is not a list of strings: ${JSON.stringify(req.args)}`,
    );
  }
  const presented = readEnvironment(req);
  if (presented.kind === "refused") wireProblems.push(presented.problem);
  const encoding = parseRenderEncoding(req.encoding);
  if (!encoding.ok) wireProblems.push(encoding.problem);
  const deadline = parseClientDeadline(
    (req as { deadline?: unknown }).deadline,
  );
  if (deadline.kind === "refused")
    return {
      ok: false,
      problems: [...wireProblems, deadline.problem],
      deadline: null,
    };
  if (
    wireProblems.length > 0 ||
    !sessionId.ok ||
    !encoding.ok ||
    presented.kind === "refused"
  )
    return { ok: false, problems: wireProblems, deadline };
  // [LAW:one-source-of-truth] A feeder's client reports the feeder's own
  // environment, never its agent's, so the agent a standing launch started
  // runs in the one its launch said. It is chosen before the request's own
  // is looked up, so such a request never asks for its own, and the session's
  // registration is reused only under the digest of the environment it was
  // projected from.
  const lent =
    agent.client.kind === "feeder" && parsed.pid !== undefined
      ? lookup.launchedEnvironment(parsed.pid)
      : null;
  const environmentFrom: EnvironmentSource =
    lent === null ? "request" : "launch";
  let reported: Reported;
  const offered =
    lent === null
      ? presented
      : ({ kind: "reference", key: lent.envKey } as const);
  if (offered.kind === "reference") {
    const registration = lookup.reportedFor(sessionId.id, offered.key);
    if (registration) reported = { kind: "heard", registration };
    else if (lent !== null)
      reported = { kind: "sent", env: lent.env, key: lent.envKey };
    else return { need: ENVIRONMENT_NEEDED, deadline };
  } else {
    reported = offered;
  }
  const { env } = sentOf(reported);
  const { clientHome, hints, dataDir } = surroundingsOf(
    agent,
    env,
    req.cwd,
    observed,
    lookup,
  );
  // [LAW:dataflow-not-control-flow] The *request's* cwd, not the daemon's
  // process.cwd(), so config resolution depends only on request data — the
  // daemon's own working directory must not influence output.
  const parsedArgs = parseRenderArgs(
    req.args,
    req.cwd,
    clientHome,
    hints.configEnv,
  );
  if ("problem" in parsedArgs)
    return { ok: false, problems: [parsedArgs.problem], deadline };
  const { target, refusedArgs } = parsedArgs;
  // [LAW:nothing-unseen] Said once per daemon, at its first sight: every
  // request carries the field, and a line each rotated the log in minutes.
  // The stats snapshot lists them all, and only a request the checkpoint
  // passed adds one: what a refused request says is not recorded as fact.
  for (const field of report.unknownTopLevelFields) {
    if (stats.firstSightOfUnknownHookField(field)) {
      log(
        "info",
        `schema: unknown field ${JSON.stringify(field)} — ${agent.displayName} may have added it`,
      );
    }
  }
  // [LAW:one-source-of-truth][LAW:locality-or-seam] Translate the hook once
  // into the agent-blind sighting at the checkpoint, with the transcript path
  // the agent's reported one names on disk.
  const hookDataForSighting = {
    ...req.hookData,
    transcript_path: agent.transcripts.resolvePath(
      req.hookData.transcript_path,
      dataDir,
      clientHome,
    ),
  };
  const tmuxPane = paneHint(hints.tmux);
  const sighting = sightingOfHook(
    hookDataForSighting,
    agent,
    { id: sessionId.id, conversation, dataDir },
    parsed,
    tmuxPane
      ? {
          socket: tmuxPane.socket,
          server: tmuxPane.server,
          paneId: tmuxPane.pane,
        }
      : undefined,
    req.cwd,
    hints.parentPid,
  );
  // A process record exists for an agent that writes them, read for the
  // process that spawned this client.
  const pid = hints.parentPid;
  const recordDir =
    pid === undefined ? null : agent.processRecordDir(dataDir, clientHome());
  const processRecord: ProcessRecordSource =
    pid === undefined
      ? { kind: "none" }
      : recordDir === null
        ? { kind: "process-without-records", pid }
        : { kind: "process", pid, recordDir };
  // [LAW:types-are-the-program] Every field the record holds, made by its
  // type here.
  const checked: CheckedRequestFields = {
    cwd: req.cwd,
    sighting,
    agentChosenBy,
    deadline,
    encoding: encoding.encoding,
    hints,
    refusedHints: refusedHints(req, hints),
    requested: {
      projectDir: sighting.workspace.projectDir,
      cwd: req.cwd,
      target,
    },
    refusedArgs,
  };
  const verified: VerifiedRenderFields = {
    ok: true,
    registration: registrationFor(
      reported,
      {
        sessionId: sessionId.id,
        conversation,
        projectDir: sighting.workspace.projectDir,
        dataDir,
      },
      agent.sessionVariables,
    ),
    processRecord,
    environmentFrom,
    req: checked as CheckedRenderRequest,
  };
  return verified as VerifiedRender;
}

// [LAW:one-source-of-truth] What a session's environment says of the
// client's surroundings, for a render and a launch's birth alike: its home
// (HOME may be relative to the live client; unset, a tilde expands to the
// account's home, independent of the shell that started the host), its hints
// with what the host observed of the client itself laid over them, and the
// agent's data directory as the environment names it, read once here and
// carried on the sighting for every later reader.
function surroundingsOf(
  agent: AgentDefinition,
  env: Environment,
  cwd: string,
  observed: Partial<ClientHints>,
  lookup: Pick<EnvironmentLookup, "accountHome">,
): {
  readonly clientHome: () => string;
  readonly hints: ClientHints;
  readonly dataDir: string | undefined;
} {
  const { HOME } = env;
  const clientHome = (): string =>
    HOME ? resolve(cwd, HOME) : lookup.accountHome();
  // [LAW:parse-dont-validate] The reported environment is the source of the
  // session's hints, beside the live observations.
  const hints: ClientHints = {
    ...environmentHints({ env, home: clientHome }, cwd),
    ...observed,
  };
  return { clientHome, hints, dataDir: agent.dataDirOf(env, hints, cwd) };
}

// [LAW:types-are-the-program] A launch past its checkpoint: the launch the
// host holds, and the session its agent is born as, which a birth sights and
// a hold does not, since a hold says nothing of where its agent is.
export type CheckedLaunch =
  | {
      readonly ok: true;
      readonly launch: LaunchFacts;
      readonly birth: VerifiedRender | null;
    }
  | { readonly ok: false; readonly problems: string[] };

const launchRefused = (problem: string): CheckedLaunch => ({
  ok: false,
  problems: [problem],
});

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

// [LAW:single-enforcer][LAW:parse-dont-validate] The checkpoint of a launch,
// beside the render's. Its agent is the one the launcher names by id, and
// must be one candybar can start; its process is the agent's. A birth's
// session is stamped as the same checked request a render's is, so
// everything downstream reads a launched session as it reads a reported one.
// Every field is the type the wire says or the launch is refused: nothing is
// coerced into a launch it did not send.
export function checkLaunchRequest(
  req: LaunchRequest,
  lookup: Pick<EnvironmentLookup, "accountHome">,
): CheckedLaunch {
  const named: unknown = req.agent;
  const startable =
    typeof named === "string" ? startableAgentOf(named) : undefined;
  if (startable === undefined)
    return launchRefused(
      `launch names ${JSON.stringify(named)}, which is no agent candybar can start`,
    );
  const { definition: agent, launchable } = startable;
  const pid = sanitizePid(req.pid);
  if (pid === undefined)
    return launchRefused(
      `launch 'pid' is not a process id: ${JSON.stringify(req.pid)}`,
    );
  const launchId: unknown = req.launchId;
  if (typeof launchId !== "string" || launchId === "")
    return launchRefused(
      `launch 'launchId' is not an id: ${JSON.stringify(launchId)}`,
    );
  const launched: unknown = req.launched;
  const kind = isRecord(launched) ? launched.kind : undefined;
  if (
    !isRecord(launched) ||
    (kind !== "hold" && kind !== "birth" && kind !== "environment")
  )
    return launchRefused(
      `launch 'launched' is a birth, an environment or a hold: got ${JSON.stringify(launched)}`,
    );
  // A hold carries only that the launch stands. A launcher of an earlier
  // build still names sessions in it, which say nothing the host reads.
  if (kind === "hold")
    return {
      ok: true,
      launch: { agent: agent.id, pid, launchId, born: null, environment: null },
      birth: null,
    };
  if (kind === "environment") {
    const environment = launchEnvironment(launched, launchId);
    return "problem" in environment
      ? launchRefused(environment.problem)
      : {
          ok: true,
          launch: { agent: agent.id, pid, launchId, born: null, environment },
          birth: null,
        };
  }
  const birth = checkBirth(launched, agent, launchable, pid, launchId, lookup);
  return "problem" in birth
    ? launchRefused(birth.problem)
    : {
        ok: true,
        launch: {
          agent: agent.id,
          pid,
          launchId,
          born: birth.req.sighting.sessionId,
          environment: {
            env: birth.registration.reported,
            envKey: birth.registration.key,
          },
        },
        birth,
      };
}

// [LAW:parse-dont-validate] The environment a hold says its agent runs in:
// whole, under its digest, and naming the launch it is held for, as a
// birth's must.
function launchEnvironment(
  launched: Record<string, unknown>,
  launchId: string,
): KeyedEnvironment | { readonly problem: string } {
  const presented = sentEnvironment(launched.envKey, launched.env);
  if (presented.kind === "refused") return presented;
  const named = detectLaunchId(presented.env);
  return named === launchId
    ? { env: presented.env, envKey: presented.key }
    : {
        problem: `launch ${launchId} says its agent runs in an environment that names ${named === undefined ? "no launch" : `launch ${named}`}`,
      };
}

// The session an agent candybar started is at its birth: the one its launch
// is born as (`birthOf`), so the agent's own reports land on it. An agent
// that starts under an id candybar chooses refuses one of a shape it does not
// take; one that names its session by its process names it so. The
// environment it started with names its launch, which its reports then name
// too.
function checkBirth(
  birth: Record<string, unknown>,
  agent: AgentDefinition,
  launchable: LaunchableAgent,
  pid: number,
  launchId: string,
  lookup: Pick<EnvironmentLookup, "accountHome">,
): VerifiedRender | { readonly problem: string } {
  const { cwd, addedDirs, sessionId: offered } = birth;
  if (typeof cwd !== "string" || !isAbsolute(cwd))
    return {
      problem: `launch 'cwd' is not an absolute path: ${JSON.stringify(cwd)}`,
    };
  if (
    !Array.isArray(addedDirs) ||
    !addedDirs.every(
      (dir: unknown) => typeof dir === "string" && isAbsolute(dir),
    )
  )
    return {
      problem: `launch 'addedDirs' is not a list of absolute paths: ${JSON.stringify(addedDirs)}`,
    };
  if (typeof offered !== "string")
    return {
      problem: `launch 'sessionId' is not a string: ${JSON.stringify(offered)}`,
    };
  const refused = (why: string) => ({
    problem: `launch names session ${JSON.stringify(offered)}, ${why}`,
  });
  const birthed = birthOf(launchable.launch.birth, offered);
  if (birthed === null)
    return refused(`which ${agent.displayName} cannot start under`);
  // [LAW:types-are-the-program] A session the agent names itself is not
  // known at its birth, so its launcher holds the launch and never births it.
  if (birthed.session.kind === "reported")
    return refused(
      `but ${agent.displayName} names its own session, which only its reports say`,
    );
  const born = birthed.session.of(pid);
  if (born !== offered)
    return refused(
      `but ${agent.displayName} started as process ${pid} names ${JSON.stringify(born)}`,
    );
  const sessionId = parseSessionId(born);
  if (!sessionId.ok)
    return { problem: `launch 'sessionId' ${sessionId.problem}` };
  const presented = sentEnvironment(birth.envKey, birth.env);
  if (presented.kind === "refused") return presented;
  const { clientHome, hints, dataDir } = surroundingsOf(
    agent,
    presented.env,
    cwd,
    // [LAW:one-source-of-truth] The agent's process, where every reader that
    // finds a child agent through its client's parent looks for it.
    { parentPid: pid },
    lookup,
  );
  if (hints.launchId !== launchId)
    return {
      problem: `launch ${launchId} started its agent in an environment that names ${hints.launchId === undefined ? "no launch" : `launch ${hints.launchId}`}`,
    };
  const place = { projectDir: cwd, addedDirs: addedDirs as string[] };
  // A launch carries no statusline arguments: its config is the one its
  // environment names, until the agent's own report says otherwise.
  const args = parseRenderArgs([], cwd, clientHome, hints.configEnv);
  if ("problem" in args) return args;
  const tmuxPane = paneHint(hints.tmux);
  const sighting = sightingOfLaunch(
    agent,
    { id: sessionId.id, dataDir },
    place,
    pid,
    tmuxPane
      ? {
          socket: tmuxPane.socket,
          server: tmuxPane.server,
          paneId: tmuxPane.pane,
        }
      : undefined,
  );
  const checked: CheckedRequestFields = {
    cwd,
    sighting,
    agentChosenBy: "named",
    deadline: { kind: "unstated" },
    encoding: "ansi",
    hints,
    // A launch observes nothing of a terminal itself, so only what its
    // environment says can be refused.
    refusedHints: refusedHints({}, hints),
    requested: { projectDir: cwd, cwd, target: args.target },
    refusedArgs: args.refusedArgs,
  };
  const verified: VerifiedRenderFields = {
    ok: true,
    registration: registrationFor(
      presented,
      {
        sessionId: sessionId.id,
        conversation: sighting.conversation,
        projectDir: cwd,
        dataDir,
      },
      agent.sessionVariables,
    ),
    processRecord: { kind: "none" },
    environmentFrom: "launch",
    req: checked as CheckedRenderRequest,
  };
  return verified as VerifiedRender;
}

// [LAW:nothing-unseen] Where a render's environment came from, on its
// event: a session that draws under the wrong config says which one it had.
export type EnvironmentSource = "request" | "launch";

// An environment a request sent whole, with the digest it is named by.
interface SentEnvironment {
  readonly kind: "sent";
  readonly env: Environment;
  readonly key: string;
}
// [LAW:parse-dont-validate] The environment a render runs in: sent whole, or
// the registration the host heard for the session under the digest the
// request names.
type Reported =
  | SentEnvironment
  | { readonly kind: "heard"; readonly registration: RegisteredEnvironment };
type PresentedEnvironment =
  | SentEnvironment
  | { readonly kind: "refused"; readonly problem: string };

// The variables a report holds and their digest, however it came.
const sentOf = (report: Reported): SentEnvironment =>
  report.kind === "sent"
    ? report
    : {
        kind: "sent",
        env: report.registration.reported,
        key: report.registration.key,
      };

const validKey = (key: unknown): key is string =>
  typeof key === "string" && key.length === 64 && !/[^a-f0-9]/.test(key);

// The session's environment as the host keeps it: the one it heard before
// under the same digest while the session's project and data directories
// agree, else this report's projection.
function registrationFor(
  report: Reported,
  facts: SessionFacts,
  names: SessionVariables,
): RegisteredEnvironment {
  if (
    report.kind === "heard" &&
    report.registration.projectDir === facts.projectDir &&
    report.registration.dataDir === facts.dataDir
  )
    return report.registration;
  const { env, key } = sentOf(report);
  return {
    key,
    reported: env,
    projectDir: facts.projectDir,
    dataDir: facts.dataDir,
    execution: sessionEnvironment(env, facts, names),
  };
}

const KEY_REFUSED = {
  kind: "refused",
  problem: "request 'envKey' is not a SHA-256 digest",
} as const;

function readEnvironment(
  req: ReaderRenderRequest | SessionRenderRequest,
): PresentedEnvironment | { kind: "reference"; key: string } {
  if (req.kind === "render") return sentEnvironment(req.envKey, req.env);
  const key: unknown = req.envKey;
  return validKey(key) ? { kind: "reference", key } : KEY_REFUSED;
}

// [LAW:parse-dont-validate] An environment a request sent whole, and the
// digest it names it by.
function sentEnvironment(key: unknown, raw: unknown): PresentedEnvironment {
  if (!validKey(key)) return KEY_REFUSED;
  if (raw === undefined)
    return {
      kind: "refused",
      problem: "request 'envKey' has no accompanying environment",
    };
  if (
    typeof raw !== "object" ||
    raw === null ||
    Array.isArray(raw) ||
    !Object.values(raw).every((value) => typeof value === "string")
  )
    return {
      kind: "refused",
      problem: "request 'env' is not an object of strings",
    };
  const env = raw as Environment;
  if (environmentKey(env) !== key)
    return {
      kind: "refused",
      problem: "request 'envKey' does not match its environment",
    };
  return { kind: "sent", env, key };
}
