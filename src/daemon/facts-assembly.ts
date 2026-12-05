import { compareStructural } from "mobx";
import { restamp, type Fact } from "../facts/fact";
import { ownValue } from "../utils/plain";
import type {
  BuiltinFacts,
  DaemonFacts,
  RunFact,
  WorldState,
  SourceValue,
} from "../facts/world-state";
import type { GitInfo, GitRead, PullRequest } from "../segments/git";
import type { Instant } from "../utils/instant";
import { ABSENT, ok, type Reading } from "../utils/outcome";
import type { SessionId } from "./foundations/session-id";
import type { Readings } from "./readings";
import {
  environmentOutput,
  isEnvironmentOutput,
} from "./environment-output.js";

// A reading's value carried through `project`; every other arm as it stands.
const over = <T, U>(
  reading: Reading<T>,
  project: (value: T) => U,
): Reading<U> => (reading.kind === "ok" ? ok(project(reading.value)) : reading);

// [LAW:types-are-the-program] The PR is its own fact (its cost is its own),
// asked of the repository's lane: no repository has no PR, and a repository
// that failed to read cannot be asked.
function prOf(git: Reading<GitInfo>): Reading<PullRequest> {
  switch (git.kind) {
    case "pending":
    case "failed":
      return git;
    case "absent":
      return ABSENT;
    case "ok":
      return git.value.pullRequest;
  }
}

// The same keys, each holding the very fact it held.
const sameFacts = <T extends object>(now: T, held: T): boolean => {
  const entries = Object.entries(now);
  return (
    entries.length === Object.keys(held).length &&
    entries.every(([key, fact]) => Object.is(fact, Reflect.get(held, key)))
  );
};

function gitFactsOf({ pullRequest: _pullRequest, ...git }: GitInfo): GitRead {
  return git;
}

// [LAW:single-enforcer] The one definition of a session's facts document: every
// owner's reading of this turn folded into its fact, each stamped by `restamp`
// against the document it replaces. A turn in which nothing moved returns that
// document itself, so nothing holding it, and no observer of it, is touched.
//
// [LAW:effects-at-boundaries] Pure: `at` is the instant of the turn, taken by
// the caller, and the prior document is the caller's to hold.
export function assembleFacts(
  prior: WorldState | undefined,
  session: SessionId,
  readings: Readings,
  daemon: DaemonFacts,
  at: Instant,
  windowIssue?: string,
): WorldState {
  const { lanes } = readings;
  const stamp = <T>(held: Fact<T> | undefined, reading: Reading<T>): Fact<T> =>
    restamp(held, reading, at);
  const held = prior?.builtins;

  const builtins: BuiltinFacts = {
    session: stamp(held?.session, lanes.usage),
    today: stamp(held?.today, readings.today),
    speed: stamp(held?.speed, lanes.speed),
    context: stamp(held?.context, lanes.context),
    metrics: stamp(held?.metrics, lanes.metrics),
    activity: stamp(held?.activity, lanes.activity),
    cache: stamp(held?.cache, lanes.cache),
    autocompact: stamp(held?.autocompact, lanes.autoCompact),
    git: stamp(held?.git, over(lanes.git, gitFactsOf)),
    pr: stamp(held?.pr, prOf(lanes.git)),
    tmux: stamp(
      held?.tmux,
      over(lanes.tmuxSession, (name) => ({ session: name })),
    ),
    hostName: stamp(held?.hostName, lanes.hostName),
    hostUser: stamp(held?.hostUser, lanes.hostUser),
  };
  // [LAW:dataflow-not-control-flow] Every source the config declares has a
  // lane, and so a key.
  const sources: Record<string, Fact<SourceValue>> = Object.fromEntries(
    [...lanes.sources].map(([name, reading]) => [
      name,
      stamp(prior?.sources[name], reading),
    ]),
  );

  // Each run by digest; an entry whose reading and fault are both the prior's
  // is the prior entry itself, so `sameFacts` finds it unmoved.
  const runs: Record<string, RunFact> = Object.fromEntries(
    [...lanes.runs].map(([digest, observation]) => {
      const { reading, fault } = observation;
      const held = prior?.runs[digest];
      const fact = stamp(held?.reading, reading);
      const privateOutput = isEnvironmentOutput(observation);
      return [
        digest,
        held !== undefined &&
        held.reading === fact &&
        held.fault === fault &&
        isEnvironmentOutput(held) === privateOutput
          ? held
          : environmentOutput({ reading: fact, fault }, privateOutput),
      ];
    }),
  );

  const env: Record<string, Fact<string>> = Object.fromEntries(
    [...lanes.env].map(([name, reading]) => [
      name,
      stamp(prior && ownValue(prior.env, name), reading),
    ]),
  );

  const transcriptLosses = readings.losses;
  const unknownReads = readings.unknown;
  const parts = {
    builtins,
    sources,
    runs,
    env,
    daemon,
    ...(windowIssue === undefined ? {} : { windowIssue }),
    stampFailure: null,
    transcriptLosses,
    unknownReads,
  };
  // [LAW:single-enforcer] `restamp` is the one judge of whether a fact moved,
  // and it returns the prior fact itself when not, so the document is
  // unmoved when every fact is the prior's own. The builtins, sources and runs are
  // compared by that identity, never walked again (a source's value can be
  // large JSON); the daemon's facts, the transcript losses and the unknown
  // reads are small and not restamped here. A prior drawn from older facts
  // is moved by this stamp holding.
  if (
    prior !== undefined &&
    sameFacts(builtins, prior.builtins) &&
    sameFacts(sources, prior.sources) &&
    sameFacts(runs, prior.runs) &&
    sameFacts(env, prior.env) &&
    prior.windowIssue === windowIssue &&
    prior.stampFailure === null &&
    compareStructural(
      { daemon, transcriptLosses, unknownReads },
      {
        daemon: prior.daemon,
        transcriptLosses: prior.transcriptLosses,
        unknownReads: prior.unknownReads,
      },
    )
  ) {
    return prior;
  }
  return {
    session,
    seq: prior === undefined ? 1 : prior.seq + 1,
    ...parts,
  };
}

// [LAW:single-enforcer] The other way a document is minted: a stamp that threw
// keeps the readings of `prior` and says why, with the next `seq`, so the bar's
// ⚠ says it is drawn from older facts. The daemon's facts are read apart from
// the session's owners, so they are `daemon` as it stands whatever threw. A
// failure for the reason already held, over the daemon's facts already held,
// is that document, so a fault that persists mints nothing per landing; the
// next stamp that succeeds carries no stamp failure, and so moves too.
export function failedStamp(
  prior: WorldState,
  reason: string,
  daemon: DaemonFacts,
  windowIssue?: string,
): WorldState {
  if (
    prior.windowIssue === windowIssue &&
    prior.stampFailure === reason &&
    compareStructural(daemon, prior.daemon)
  )
    return prior;
  return {
    ...prior,
    windowIssue,
    daemon,
    seq: prior.seq + 1,
    stampFailure: reason,
  };
}
