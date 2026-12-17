import { NO_DISPLAY_ISSUES } from "./displays";
import { RefreshLedger } from "../../../src/utils/refresh-ledger";
import {
  WatcherRegistry,
  systemWatchDirectory,
} from "../../../src/daemon/cache/watchers";
// The host's reference of a registry's runs, through a real collector: the
// registry's subscriptions go to the collector as a renderer's output hands
// them back, the collector declares and judges them over the case's source
// runs, and each world state it hands in is what the runs read. `referencedRuns`
// does this for each open view of a test that drives a render cache with no
// renderer: `reference` references a view's runs, and the source answers each session's
// runs from its world state. Every other input of the view is not answered yet
// (`SOURCES_NOTHING`).

import { observable, reaction, runInAction, when } from "mobx";
import { Collector } from "../../../src/daemon/collector";
import { DEFAULT_RENDERER_NAME } from "../../../src/daemon/foundations/renderer-name";
import {
  registrySubscriptions,
  SOURCES_NOTHING,
  type SessionView,
  type SourceOf,
} from "../../../src/renderer/render-cache";
import {
  sessionIdOf,
  type SessionId,
} from "../../../src/daemon/foundations/session-id";
import { SourceRuns } from "../../../src/daemon/source-runs";
import type { SessionEnvironment } from "../../../src/daemon/foundations/session-env";
import type { HostReadings, ViewSource } from "../../../src/dsl/view-source";
import {
  UNREAD_ENV,
  UNREAD_RUN,
  type WorldState,
} from "../../../src/facts/world-state";
import type { Launcher } from "../../../src/proc/launcher";
import { systemTimekeeper } from "../system-clock";
import { ownValue } from "../../../src/utils/plain";
import type { SourceRegistry } from "../../../src/var-system/sources";
import { noCounters } from "./directory-watches";
import { daemonFactsOf } from "./daemon-facts";
import { absentOwners, withTranscriptLanes } from "./payload-owners";
import { viewFacts } from "./view-facts";

export interface CollectedRuns {
  // What a view's source reads of the runs: each run's and each variable's
  // fact in the session's latest world state.
  readonly readings: HostReadings;
  // [LAW:no-ambient-temporal-coupling] Resolves when no variable the registry
  // declares is pending for an answer a draw waits for, or when `signal` ends
  // the wait, to the stragglers by variable name.
  settled(signal: AbortSignal): Promise<readonly string[]>;
  close(): void;
}

// `registry`'s runs, referenced for session `session` in `cwd` by a collector over
// `sourceRuns`, with `environment` as what the host heard of the session's.
export function collectedRuns(
  {
    sourceRuns,
    ledger,
  }: { sourceRuns: Pick<SourceRuns, "declare">; ledger: RefreshLedger },
  registry: SourceRegistry,
  environment: SessionEnvironment,
  { cwd = "/tmp", session = "s1" }: { cwd?: string; session?: string } = {},
): CollectedRuns {
  const sid = sessionIdOf(session);
  const owners = withTranscriptLanes({
    ...absentOwners(environment, ledger),
    sourceRuns,
  });
  // The session's latest world state, as the collector last handed it in.
  const latest = observable.box<WorldState | null>(null, { deep: false });
  const collector = new Collector({
    owners,
    daemon: () => daemonFactsOf(),
    destination: () => DEFAULT_RENDERER_NAME,
    displays: () => NO_DISPLAY_ISSUES,
    clock: systemTimekeeper,
    watched: () => false,
    deliver: async (event) => {
      if (event.kind === "world-state") {
        // The renderer's slot comes up here, at once, and reads the document as it stands.
        const worldState = event.document();
        runInAction(() => latest.set(worldState));
      }
      return null;
    },
    log: () => {},
  });
  runInAction(() => {
    collector.requested(viewFacts(cwd, session), environment);
    latest.set(collector.documentOf(sid));
  });
  // [LAW:one-source-of-truth] The registry's set, whole, every time it moves:
  // what a renderer's output hands back for the session.
  const stop = reaction(
    () => registrySubscriptions(registry),
    (subscribed) => collector.subscribed({ sources: { [sid]: subscribed } }),
    { fireImmediately: true },
  );
  const document = (): WorldState => {
    const held = latest.get();
    if (held === null) throw new Error("the collector stamped no world state");
    return held;
  };
  const readings: HostReadings = {
    run: (digest) => document().runs[digest] ?? UNREAD_RUN,
    env: (name) => ownValue(document().env, name) ?? UNREAD_ENV,
  };
  // A case is settled once no run the registry names is still pending: a run
  // the host has not answered for yet holds the case open. A re-run under a
  // moved key is not counted, since its old value stands on the bar.
  const stragglers = (): string[] =>
    [...registry.namedRuns()]
      .filter(([, run]) => {
        const { reading } = readings.run(run.digest);
        return reading.kind === "pending";
      })
      .map(([name]) => name);
  // Ends the reference whichever comes first, the case's close or the registry's
  // own teardown: a case that replaces a view closes the old reference while its
  // registry lives on, and one that ends the registry has ended the reference.
  let open = true;
  const close = (): void => {
    if (!open) return;
    open = false;
    stop();
    collector.close();
    owners.transcriptLanes.close();
  };
  // [LAW:single-enforcer] The registry's teardown ends what is referenced over it.
  // A disposed registry still reports its subscriptions, so a collector left
  // open keeps referencing the session's lanes, and each lane's refresh period
  // re-arms for the life of the worker.
  registry.own(close);
  return {
    readings,
    settled: async (signal) => {
      // [LAW:no-silent-failure] A closed reference stamps no world state again,
      // so a wait on one could only spin.
      if (!open) throw new Error("a wait on runs whose reference has ended");
      try {
        await when(() => stragglers().length === 0, { signal });
      } catch (e) {
        // The signal's abort is the one rejection the wait expects.
        if (!signal.aborted) throw e;
      }
      return stragglers();
    },
    close,
  };
}

interface HeldRuns {
  readonly source: SourceOf<ViewSource>;
  // The session's runs, referenced from its view's registry from now on.
  reference(view: SessionView): void;
}

// Each session's runs referenced in `environment`, what the host heard of the one
// its client reported.
export function referencedRuns(
  launcher: Launcher,
  environment: SessionEnvironment,
  cleanups: Array<() => void>,
): HeldRuns {
  const ledger = new RefreshLedger();
  const sourceRuns = new SourceRuns({
    ledger,
    watchers: new WatcherRegistry({
      counters: noCounters(),
      clock: systemTimekeeper,
      watchDirectory: systemWatchDirectory,
    }),
    launcher,
    clock: systemTimekeeper,
  });
  const references = observable.map<SessionId, CollectedRuns>(undefined, {
    deep: false,
  });
  cleanups.push(() => {
    for (const reference of references.values()) reference.close();
    sourceRuns.close();
  });
  return {
    source: (view) => ({
      ...SOURCES_NOTHING(view),
      run: (digest) =>
        references.get(view.sessionId)?.readings.run(digest) ?? UNREAD_RUN,
      env: (name) =>
        references.get(view.sessionId)?.readings.env(name) ?? UNREAD_ENV,
    }),
    reference: (view) => {
      const reference = collectedRuns(
        { sourceRuns, ledger },
        view.registry,
        environment,
        {
          session: view.sessionId,
        },
      );
      const prior = references.get(view.sessionId);
      runInAction(() => references.set(view.sessionId, reference));
      prior?.close();
    },
  };
}
