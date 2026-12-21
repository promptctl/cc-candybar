// [LAW:one-source-of-truth] A fixture reports its own environment, separate
// from the daemon's or the Jest worker's, as a client reports the one Claude
// Code gave it. A case that tests an environment variable names it in that
// session's request.

import {
  variableOf,
  type Environment,
  type SessionEnvironment,
} from "../../src/daemon/foundations/session-env";
import { tmuxEnvOf, type TmuxHint } from "../../src/tmux-hint";
import type { EnvironmentLookup } from "../../src/daemon/render-checkpoint";
import type { ObservedHints } from "../../src/daemon/foundations/protocol";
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

// What a case states of a session's client: what it observes of its
// terminal, the environment it reports (the suite's unless stated), and the
// tmux pane that environment puts the session in. The host derives every
// other hint from the environment, as it does for a real client.
export type ReportedHints = ObservedHints & {
  readonly env?: Environment;
  readonly tmux?: TmuxHint;
};

// [LAW:one-source-of-truth] The environment of a session in the tmux pane a
// case states, the way a client reports it: the host takes a pane, server
// included, only from the session's reported environment.
export const inPane = (
  tmux: TmuxHint | undefined,
  base: Environment = TEST_ENV,
): Environment => (tmux ? { ...base, ...tmuxEnvOf(tmux) } : base);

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
export function readingsIn(env: Environment, at = instantOf(new Date(0))): HostReadings {
  return {
    ...NOTHING_READ,
    env: (name) => ({ ...variableOf(env, name), at }),
  };
}

// A host that has heard no session yet, on an account whose home is `home`.
export const nothingHeard = (home: string): EnvironmentLookup => ({
  reportedFor: () => null,
  launchedEnvironment: () => null,
  accountHome: () => home,
});
