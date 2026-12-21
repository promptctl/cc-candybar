// [LAW:single-enforcer] The one environment a program the host runs for a
// session starts from: the environment the session's client reported, which
// is the one the session's agent gave it, with the session's facts laid over
// it under the agent's own variable names. The
// host is detached, so its own environment is whichever shell spawned it, and
// wrong for every other session (.claude/memory/architecture.md).

import type { SessionId } from "./session-id";
import { ABSENT, ok, type Asked, type Outcome } from "../../utils/outcome";
import { digestOf, ownValue } from "../../utils/plain";

// A process environment as plain data: its set variables.
export type Environment = Readonly<Record<string, string>>;

// The native and Node relays identify the same snapshot even for numeric and
// non-ASCII variable names. JSON object and JavaScript string order both differ
// from UTF-8 byte order, so hash an explicitly ordered array of pairs.
export function environmentKey(env: Environment): string {
  const entries = Object.entries(env).map((pair) => ({
    name: Buffer.from(pair[0]),
    pair,
  }));
  entries.sort((a, b) => a.name.compare(b.name));
  return digestOf(entries.map(({ pair }) => pair));
}

// An environment whole, with the digest a later request names it by.
export interface KeyedEnvironment {
  readonly env: Environment;
  readonly envKey: string;
}

// [LAW:one-source-of-truth] An environment as a full render carries it.
export const keyedEnvironment = (env: Environment): KeyedEnvironment => ({
  env,
  envKey: environmentKey(env),
});

// A full report that the host has verified for this session. The projection
// can be reused while the session's project and data directories agree.
export interface RegisteredEnvironment {
  readonly key: string;
  readonly reported: Environment;
  readonly projectDir: string;
  readonly dataDir: string | undefined;
  readonly execution: Environment;
}

// [LAW:one-source-of-truth] A process's environment as it crosses a process:
// its set variables, since JSON drops an unset one's `undefined`.
export function plainEnvironment(
  env: Readonly<NodeJS.ProcessEnv>,
): Environment {
  return Object.fromEntries(
    Object.entries(env).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, value]],
    ),
  );
}

// [LAW:single-enforcer] One variable of an environment: its value, or absent
// when it is unset. Own keys only, so a name like `constructor` reads unset.
export function variableOf(env: Environment, name: string): Outcome<string> {
  const value = ownValue(env, name);
  return value === undefined ? ABSENT : ok(value);
}

// [LAW:types-are-the-program] What the host holds of a session's environment:
// the one its newest request reported, or why it holds none. A session the
// host knows only from its book has no environment to run a program in, and
// the host's own is never one.
export type SessionEnvironment = Asked<Environment>;

// The reason the book holds no environment for a session: the host never
// writes one to disk, since it carries keys and tokens, and drops a session's
// with the rest of it when the book's bound drops the session.
export const NOT_HEARD: SessionEnvironment = {
  kind: "failed",
  reason:
    "the daemon holds no request from this session, so its environment is not known: none has arrived since the daemon started, or the session was among the oldest of more sessions than the daemon keeps",
};

// What the host knows of a session that a program run for it reads from its
// environment: its id, whether the agent has started a conversation under
// it, its project directory (from the hook JSON), and the agent's data
// directory its client reported — undefined when the agent runs under its
// default.
export interface SessionFacts {
  readonly sessionId: SessionId;
  readonly conversation: "started" | "pending";
  readonly projectDir: string;
  readonly dataDir: string | undefined;
}

// [LAW:one-source-of-truth] The id of the conversation the session's agent
// started, or undefined before it starts one: until then the session's id is
// one cc-candybar made up, which the agent has never issued.
export const conversationOf = (
  session: Pick<SessionFacts, "conversation" | "sessionId">,
): SessionId | undefined =>
  session.conversation === "started" ? session.sessionId : undefined;

// The variables an agent sets in the shells it spawns that name the session
// and its directories, null for one it does not set.
export interface SessionVariables {
  readonly sessionId: string | null;
  readonly projectDir: string | null;
  readonly dataDir: string | null;
}

// The session's facts over its reported environment, under the names its
// agent gives them, so a program run for the session sees what the agent's
// own shells see. A session with no conversation yet has no id the agent
// issued, so its id variable is unset. The host resolved the data directory
// to an absolute path, which wins over the variable it was read from; a
// default directory is the variable unset.
export function sessionEnvironment(
  reported: Environment,
  facts: SessionFacts,
  names: SessionVariables,
): Environment {
  const set = (name: string | null, value: string | undefined): Environment =>
    name === null || value === undefined ? {} : { [name]: value };
  // The host's facts replace the reported values of the variables it owns,
  // so an id or directory reported from an outer session of the same agent
  // never stands for this one, set or unset.
  const owned = new Set([names.sessionId, names.dataDir]);
  const rest = Object.fromEntries(
    Object.entries(reported).filter(([name]) => !owned.has(name)),
  );
  return {
    ...rest,
    ...set(names.sessionId, conversationOf(facts)),
    ...set(names.projectDir, facts.projectDir),
    ...set(names.dataDir, facts.dataDir),
  };
}
