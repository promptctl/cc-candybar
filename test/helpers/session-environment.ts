// [LAW:one-source-of-truth] A fixture reports its own environment, separate
// from the daemon's or the Jest worker's, as a client reports the one Claude
// Code gave it. A case that tests an environment variable names it in that
// session's request.

import {
  environmentKey,
  variableOf,
  type Environment,
  type SessionEnvironment,
} from "../../src/daemon/foundations/session-env";
import { tmuxEnvOf, type TmuxHint } from "../../src/tmux-hint";
import { NOTHING_READ, type HostReadings } from "../../src/dsl/view-source";
import { instantOf } from "../../src/utils/instant";
import { reportedEnvironment } from "../../scripts/lib/session-env";
import {
  shellEnvironment,
  type ShellEnvironment,
} from "../../scripts/lib/shell";

// A session's children get this environment whole. Where a machine keeps its
// tools is the machine's fact, so its PATH is the worker's; its Claude
// directory is the empty one test/setup.ts made. Nothing else of the worker's
// reaches a session.
export const TEST_ENV: Environment = reportedEnvironment(
  workerVariable("PATH"),
  workerVariable("CLAUDE_CONFIG_DIR"),
);

// [LAW:one-source-of-truth] The request fields that put a session in the tmux
// pane a case states, the way a client does: the host takes a pane, server
// included, only from the session's reported environment. `null` is a client
// that reports being outside tmux; unstated is one that says nothing.
export function tmuxReport(
  tmux: TmuxHint | null | undefined,
  base: Environment = TEST_ENV,
): {
  readonly env: Environment;
  readonly envKey?: string;
  readonly tmux?: null;
} {
  if (!tmux) return { env: base, ...(tmux === null && { tmux }) };
  const env = { ...base, ...tmuxEnvOf(tmux) };
  return { env, envKey: environmentKey(env) };
}

function workerVariable(name: string): string {
  const value = process.env[name];
  if (value === undefined)
    throw new Error(`the test worker has no ${name} for its sessions`);
  return value;
}

// The worker's shell, as a bar a test starts takes it.
export const WORKER_SHELL: ShellEnvironment = shellEnvironment(process.env);

export const TEST_ENVIRONMENT: SessionEnvironment = {
  kind: "ok",
  value: TEST_ENV,
};

// What a view reads when the host read `env` for its `env` sources and
// nothing else yet.
export function readingsIn(env: Environment): HostReadings {
  return {
    ...NOTHING_READ,
    env: (name) => ({ ...variableOf(env, name), at: instantOf(new Date()) }),
  };
}
