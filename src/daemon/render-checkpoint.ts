// The one crossing an untrusted render request makes into a checked one.

import { parseArgs } from "node:util";
import { isAbsolute, resolve } from "node:path";
import { explicitConfigPath, type UserHome } from "../utils/user-path";
import { claudeConfigDir } from "../claude-settings";
import { agentForHook } from "../agents/registry.js";
import { hostAdapterFor } from "./agent-host.js";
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
  sanitizePid,
  type ClientHints,
  ENVIRONMENT_NEEDED,
  refusedHints,
  type ReaderRenderRequest,
  type SessionRenderRequest,
  type RefusedArg,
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
import { hookSectionsOf } from "./foundations/hook-sections.js";
import { sightingOfHook } from "./foundations/session-sighting.js";
import {
  parseClientDeadline,
  type ClientDeadline,
} from "./foundations/request-deadline.js";
import {
  sessionEnvironment,
  environmentKey,
  type Environment,
  type RegisteredEnvironment,
  type SessionFacts,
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
  for (const token of tokens ?? []) {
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
  const config = (tokens ?? [])
    .filter(
      (t): t is Extract<typeof t, { kind: "option" }> =>
        t.kind === "option" && isConfigFlag(t.name),
    )
    .at(-1);
  const path = explicitConfigPath(cwd, config?.value, home);
  if (config?.name === "config-only" && path === undefined)
    return { problem: "--config-only needs a path" };
  const refused = (tokens ?? []).flatMap((t): RefusedArg[] => {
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
// alongside it. Only checkRenderRequest constructs it, so a caller cannot
// pair one session's request with another session's environment.
export interface VerifiedRender {
  readonly ok: true;
  readonly req: CheckedRenderRequest;
  // Host-only; the renderer receives only req.
  readonly registration: RegisteredEnvironment;
  // Host-only; links `/clear` continuity without riding on the renderer wire.
  readonly processRecord: ProcessRecordSource;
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
  // [LAW:single-enforcer] One trust-boundary check for incoming hookData.
  // The validator reports missing/wrong-typed required fields and unknown
  // top-level keys. Required-field problems are *protocol* failures
  // (Claude Code's schema guarantees these — their absence means the
  // sender is broken or malicious); unknown fields are advisory (Anthropic
  // may have added something).
  const { report } = validateHookData(req.hookData as unknown);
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
  // [LAW:single-enforcer][LAW:dataflow-not-control-flow] Resolve the agent's
  // pluggable definition once at this checkpoint; session id extraction,
  // unknown-field attribution, transcript path normalization, and process
  // record lookup all dispatch through this one adapter.
  const rawHookObj =
    req.hookData !== null &&
    typeof req.hookData === "object" &&
    !Array.isArray(req.hookData)
      ? (req.hookData as unknown as Record<string, unknown>)
      : {};
  const adapter = agentForHook(rawHookObj);
  const { rawSessionId, preConversation } = adapter.hook.sessionIdOf(
    rawHookObj,
    sanitizePid((req as { parentPid?: unknown }).parentPid),
  );
  const sessionId = parseSessionId(rawSessionId);
  if (!sessionId.ok) {
    wireProblems.push(`field 'session_id' ${sessionId.problem}`);
  }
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
  let reported: Reported;
  if (presented.kind === "reference") {
    const registration = lookup.reportedFor(sessionId.id, presented.key);
    if (!registration) return { need: ENVIRONMENT_NEEDED, deadline };
    reported = { kind: "heard", registration };
  } else {
    reported = presented;
  }
  const { env } = sentOf(reported);
  // HOME may be relative to the live client. If it is unset, expand a tilde
  // using the account's home, independent of the shell that started the host.
  const { HOME } = env;
  const clientHome = (): string =>
    HOME ? resolve(req.cwd, HOME) : lookup.accountHome();
  // [LAW:parse-dont-validate] The reported environment is the source of the
  // session's hints. The physical terminal and the program that sent the
  // request are live observations, parsed off the request.
  const hints: ClientHints = {
    ...environmentHints({ env, home: clientHome }, req.cwd),
    ...parseObservedHints(req),
  };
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
        `schema: unknown field ${JSON.stringify(field)} — ${adapter.displayName} may have added it`,
      );
    }
  }
  // [LAW:one-source-of-truth][LAW:locality-or-seam] Translate the hook once
  // into the agent-blind sighting at the checkpoint, normalizing the
  // transcript path through the agent's host adapter.
  const resolvedTranscriptPath = preConversation
    ? ""
    : hostAdapterFor(adapter.id).resolveTranscriptPath(
        req.hookData.transcript_path,
        env,
        req.cwd,
        clientHome,
      );
  const hookDataForSighting =
    resolvedTranscriptPath === req.hookData.transcript_path
      ? req.hookData
      : { ...req.hookData, transcript_path: resolvedTranscriptPath };
  const tmuxPane = paneHint(hints.tmux);
  const sighting = sightingOfHook(
    hookDataForSighting,
    sessionId.id,
    hookSectionsOf(hookDataForSighting),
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
  // [LAW:dataflow-not-control-flow] Only agents declaring
  // `usesClaudeProcessRecord` carry startup records under `claudeConfigDir`.
  const processRecord: ProcessRecordSource =
    adapter.usesClaudeProcessRecord && hints.parentPid !== undefined
      ? {
          kind: "process",
          pid: hints.parentPid,
          configDir: claudeConfigDir(hints.claudeConfigDir, clientHome()),
        }
      : { kind: "none" };
  // [LAW:types-are-the-program] Every field the record holds, made by its
  // type here.
  const checked: CheckedRequestFields = {
    cwd: req.cwd,
    sighting,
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
    registration: registrationFor(reported, {
      sessionId: sessionId.id,
      projectDir: sighting.workspace.projectDir,
      claudeConfigDir: hints.claudeConfigDir,
    }),
    processRecord,
    req: checked as CheckedRenderRequest,
  };
  return verified as VerifiedRender;
}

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
// under the same digest while the session's project and Claude Code
// directories agree, else this report's projection.
function registrationFor(
  report: Reported,
  facts: SessionFacts,
): RegisteredEnvironment {
  if (
    report.kind === "heard" &&
    report.registration.projectDir === facts.projectDir &&
    report.registration.claudeConfigDir === facts.claudeConfigDir
  )
    return report.registration;
  const { env, key } = sentOf(report);
  return {
    key,
    reported: env,
    projectDir: facts.projectDir,
    claudeConfigDir: facts.claudeConfigDir,
    execution: sessionEnvironment(env, facts),
  };
}

function readEnvironment(
  req: ReaderRenderRequest | SessionRenderRequest,
): PresentedEnvironment | { kind: "reference"; key: string } {
  const key: unknown = req.envKey;
  if (!validKey(key))
    return {
      kind: "refused",
      problem: "request 'envKey' is not a SHA-256 digest",
    };
  if (req.kind !== "render") return { kind: "reference", key };
  const raw: unknown = req.env;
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
