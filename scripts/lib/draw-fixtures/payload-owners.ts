// Fake owners of the payload's lanes (src/renderer/render-payload.ts), each over a
// reader a test writes: what the lane's source answers for the arguments the
// payload reads it with.
//
// A fake keeps what its reader answered as a real owner keeps its source's
// value: a keyed lane (git, tmux) is declared into a lane that is
// pending from its first read until its reader lands, as the real owner's is;
// a request lane (session, today, speed, context, metrics,
// activity, cache, autocompact) stores what its refresh's reader answered, and
// a draw reads that back. So a test says what a lane answers, and the payload
// reads it the way it reads the daemon's. `requestPayload` below declares
// the lanes over the fakes as the collector declares a session's.

import type { TranscriptRef } from "../../../src/utils/transcript-types";
import { NO_DISPLAY_ISSUES } from "./displays";
import { SAMPLE_CALENDAR } from "./sample-region.js";
import type { SessionEnvironment } from "../../../src/daemon/foundations/session-env";
import { daemonFactsOf } from "./daemon-facts";
import { observable, runInAction, when } from "mobx";
import { References } from "../../../src/utils/references";
import type { SessionUsageStore } from "../../../src/daemon/cache/session-usage-store";
import { HOST } from "../host";
import type { TodayTarget } from "../../../src/agents/types";
import type { ManagedStorage } from "../../../src/daemon/cache/managed-storage";

// [LAW:no-silent-failure] The storage owner of a rig whose configs declare no
// plugin source: a subscription naming one is a test that needs a real owner.
const NO_STORAGE: Pick<ManagedStorage, "declare"> = {
  declare: (_references, folder) => {
    throw new Error(`this rig reads no plugin source (${folder})`);
  },
};
import type { ClaudeHookData } from "../../../src/utils/claude";
import type { ViewFacts } from "../../../src/renderer-interface/request-context";
import type { HookSections } from "../../../src/daemon/foundations/hook-sections";
import { checkedHook } from "../hook-data";
import type { GitInfo } from "../../../src/segments/git";
import type { TmuxHint } from "../../../src/tmux-hint";
import type { MetricsFold } from "../../../src/segments/metrics";
import type { ActivityInfo } from "../../../src/segments/activity";
import type { TranscriptUsage } from "../../../src/segments/session";
import type { DaySums } from "../../../src/daemon/cache/session-usage-store";
import type { SpeedObservation } from "../../../src/facts/world-state";
import type { AutoCompactWindow } from "../../../src/segments/autocompact";
import type { Instant } from "../../../src/utils/instant";
import {
  ABSENT,
  isPending,
  ok,
  PENDING,
  type Outcome,
  type PayloadNode,
  type Pending,
  type Reading,
} from "../../../src/utils/outcome";
import type { Lane } from "../../../src/utils/reading";
import {
  HostService,
  type HostReads,
} from "../../../src/daemon/cache/host-identity";
import { assembleFacts } from "../../../src/daemon/facts-assembly";
import { instantOf } from "../../../src/utils/instant";
import { settledWorld } from "./settled";
import {
  composePayload,
  statuslineShown,
  todayOf,
  type ConfigFileFacts,
  type DrawInputs,
  type DrawnPayload,
} from "../../../src/renderer/render-payload";
import {
  declareLanes,
  readingsOf,
  type DeclaredLanes,
  type PayloadInputs,
  type RenderPayloadDeps,
} from "../../../src/daemon/readings";
import {
  declaredLane,
  type EffectiveGlobals,
} from "../../../src/config/effective-globals";
import type { ClientHints } from "../../../src/daemon/foundations/protocol";
import { EMPTY_HISTORY_DEPTH } from "../../../src/renderer/settings-history";
import {
  UNFOLLOWED_FEEDS,
  declaredRenderer,
  type Renderer,
} from "../../../src/config/lanes";
import { CacheExpiryProvider } from "../../../src/segments/cache";
import { RefreshFaults } from "../../../src/daemon/refresh-faults";
import { systemTimekeeper } from "../system-clock";
import { unscriptedRuns } from "./fake-launcher";
import {
  TranscriptLanes,
  type LaneOwners,
} from "../../../src/daemon/cache/transcript-lanes";
import { RefreshLedger } from "../../../src/utils/refresh-ledger";
import type { DaemonLogger } from "../../../src/utils/logger";

// The machine a fixture's payload says it was drawn on.
export const FIXTURE_HOST_READS: HostReads = {
  hostname: () => "fixture-box.local",
  username: () => "fixture-user",
};

type Answer<T> = Outcome<T> | Promise<Outcome<T>>;

// What a test's reader answers: a lane's value as far as the test spells it
// (fixtures name only the fields under test), taken as the lane's type.
type Loose = Answer<unknown>;
const lane = <T>(answer: Loose): Answer<T> => answer as Answer<T>;

// One keyed source: its value per key, pending from the key's first read until
// its reader lands. The values are observable, as every real owner's are, so a
// derivation over a lane is run again when the reader lands. The first read of
// a key (which stores) is made where the lane is declared, outside any
// derivation, as a real owner's declaration takes its entry: a derivation that
// read a key before it was stored tracks only the key's presence, and never
// hears its landing.
function keyed<A extends unknown[], T>(
  read: (references: References, ...args: A) => Loose,
) {
  const values = observable.map<string, Reading<T>>({}, { deep: false });
  return (references: References, ...args: A): Reading<T> => {
    const key = JSON.stringify(args);
    const known = values.get(key);
    if (known !== undefined) return known;
    void Promise.resolve(lane<T>(read(references, ...args))).then((outcome) => {
      runInAction(() => values.set(key, outcome));
    });
    runInAction(() => values.set(key, PENDING));
    return PENDING;
  };
}

// One request lane: what its last refresh's reader answered, per session. The
// store is observable, as the real owners' are.
function refreshed<T>() {
  const stored = observable.map<string, Outcome<T>>({}, { deep: false });
  return {
    store: async (sessionId: string, answer: Loose): Promise<Outcome<T>> => {
      const outcome = await lane<T>(answer);
      runInAction(() => stored.set(sessionId, outcome));
      return outcome;
    },
    read: (sessionId: string): Reading<T> => stored.get(sessionId) ?? PENDING,
  };
}

export function fakeGit(
  read: (
    references: References,
    workingDir: string,
    projectDir: string | undefined,
  ) => Loose,
) {
  const current = keyed<[string, string | undefined], GitInfo>(read);
  return {
    declare: (
      references: References,
      workingDir: string,
      projectDir?: string,
    ): Lane<GitInfo> => {
      current(references, workingDir, projectDir);
      return { current: () => current(references, workingDir, projectDir) };
    },
  };
}

// A request's inputs with the lanes a session's declaration took for it, as
// the collector reads them (src/daemon/collector.ts), and the hook's sections
// its payload composes.
export interface LanedInputs extends PayloadInputs {
  readonly lanes: () => DeclaredLanes;
  readonly sections: HookSections;
}

// The world state the collector stamps from what the owners hold over the
// inputs' lanes.
export function documentOf(inputs: LanedInputs) {
  return assembleFacts(
    undefined,
    inputs.sighting.sessionId,
    readingsOf(inputs, inputs.lanes()),
    daemonFactsOf(),
    instantOf(new Date(0)),
    NO_DISPLAY_ISSUES,
  );
}

// The day sums and the session's own days a draw projects `today` from.
export function todayReadingOf(inputs: LanedInputs) {
  return readingsOf(inputs, inputs.lanes()).today;
}

// A test's wait over the inputs' lanes, as `settledWorld` waits over a world
// state: the document is stamped again on every owner landing the wait hears.
export async function settleLanes(inputs: LanedInputs): Promise<void> {
  await settledWorld(
    () => documentOf(inputs),
    () => [],
  );
}

// The renderer a session's view source says it draws on, by the same
// functions (src/renderer/session-source.ts): a fixture's config is one level,
// so its globals are the whole bar's.
export const declaredRendererOf = (
  effective: EffectiveGlobals,
  sighting: Parameters<typeof statuslineShown>[0],
): Renderer =>
  declaredRenderer(declaredLane(effective, statuslineShown(sighting)));

// The payload a view's source derives, over the owners and lanes the inputs
// name: the world state stamped from what the owners hold, and the payload
// composed from it, over the sources its lanes declare.
export function payloadOf(
  inputs: LanedInputs,
  draw: Omit<DrawInputs, "sources" | "declaredRenderer">,
) {
  return composePayload(
    documentOf(inputs),
    {
      sighting: inputs.sighting,
      sections: inputs.sections,
      ...(inputs.location !== undefined && { location: inputs.location }),
      hints: inputs.hints,
      home: inputs.deps.home,
    },
    {
      ...draw,
      sources: [...inputs.lanes().sources.keys()],
      declaredRenderer: declaredRendererOf(draw.effective, inputs.sighting),
    },
  );
}

export function fakeTmux(
  read: (references: References, hint: TmuxHint) => Loose,
) {
  const current = keyed<[TmuxHint], string>(read);
  return {
    declare: (references: References, hint: TmuxHint): Lane<string> => {
      current(references, hint);
      return { current: () => current(references, hint) };
    },
  };
}

export function fakeUsage(
  readers: {
    readonly usage?: (sessionId: string) => Loose;
    // The day sums of the transcript tree `target` scans, as its scan
    // answered them.
    readonly today?: (target: TodayTarget) => Outcome<DaySums>;
    readonly speed?: (
      sessionId: string,
      transcriptPath: string,
      nowMs: number,
    ) => Loose;
  } = {},
): Pick<
  SessionUsageStore,
  "refresh" | "usageOf" | "declareToday" | "daysOutside" | "speedOf"
> {
  const usage = refreshed<TranscriptUsage>();
  const speed = refreshed<SpeedObservation>();
  // A directory set's scans: not answered until the first lands.
  const scans = keyed<[TodayTarget], DaySums>(
    (_references, target) => readers.today?.(target) ?? ABSENT,
  );
  return {
    // A refresh's lanes over its session, as the real store's `refresh`.
    refresh: (sessionId: string, transcript: TranscriptRef) => ({
      usage: () => usage.store(sessionId, readers.usage?.(sessionId) ?? ABSENT),
      speed: (nowMs: number) =>
        speed.store(
          sessionId,
          readers.speed?.(sessionId, transcript.path, nowMs) ?? ABSENT,
        ),
    }),
    usageOf: (sessionId: string): Reading<TranscriptUsage> =>
      usage.read(sessionId),
    // What the reader gave for the set, once its first scan lands.
    declareToday: (
      references: References,
      target: TodayTarget,
    ): Lane<DaySums> => {
      scans(references, target);
      return { current: () => scans(references, target) };
    },
    daysOutside: () => ok({}),
    speedOf: (sessionId: string): Reading<SpeedObservation> =>
      speed.read(sessionId),
  };
}

// The transcript's context tokens, as the context owner folds them; the
// payload lays the hook's window over them.
export function fakeContext(
  read: (sessionId: string, transcriptPath: string) => Loose,
) {
  const lane = refreshed<number>();
  return {
    refresh: (sessionId: string, transcript: TranscriptRef) =>
      lane.store(sessionId, read(sessionId, transcript.path)),
    tokensOf: (sessionId: string): Reading<number> => lane.read(sessionId),
  };
}

// The transcript's metrics fold; the payload lays the hook's durations and
// lines over it.
export function fakeMetrics(
  read: (sessionId: string, transcriptPath: string) => Loose,
) {
  const lane = refreshed<MetricsFold>();
  return {
    refresh: (sessionId: string, transcript: TranscriptRef) =>
      lane.store(sessionId, read(sessionId, transcript.path)),
    foldOf: (sessionId: string): Reading<MetricsFold> => lane.read(sessionId),
  };
}

export function fakeActivity(
  read: (sessionId: string, transcriptPath: string) => Loose,
) {
  const lane = refreshed<ActivityInfo>();
  return {
    refresh: (sessionId: string, transcript: TranscriptRef) =>
      lane.store(sessionId, read(sessionId, transcript.path)),
    activityOf: (sessionId: string): Reading<ActivityInfo> =>
      lane.read(sessionId),
  };
}

export function fakeCacheExpiry(
  read: (sessionId: string, transcriptPath: string) => Loose,
) {
  const lane = refreshed<number>();
  return {
    refresh: (sessionId: string, transcript: TranscriptRef) =>
      lane.store(sessionId, read(sessionId, transcript.path)),
    expiryOf: (sessionId: string): Reading<number> => lane.read(sessionId),
  };
}

export function fakeAutoCompact(
  read: (settingsPath: string) => Outcome<unknown>,
) {
  const stored = observable.map<string, Outcome<AutoCompactWindow>>(
    {},
    { deep: false },
  );
  return {
    window: (settingsPath: string): Outcome<AutoCompactWindow> => {
      const outcome = read(settingsPath) as Outcome<AutoCompactWindow>;
      runInAction(() => stored.set(settingsPath, outcome));
      return outcome;
    },
    stored: (settingsPath: string): Reading<AutoCompactWindow> =>
      stored.get(settingsPath) ?? PENDING,
  };
}

// What a test composes its owners as: every owner a session's reads call,
// with the refreshes its transcript lanes' trigger calls, and no trigger yet:
// `withTranscriptLanes` builds it over them.
export type FixtureOwners = Omit<RenderPayloadDeps, "transcriptLanes"> &
  LaneOwners & {
    readonly environment: SessionEnvironment;
    readonly ledger: RefreshLedger;
  };

// `owners` with the trigger of their transcript lanes built over them, as the
// daemon builds its own over its providers (createPayloadProviders): built
// where a test composes its owners, so it reads the owners the test chose, and
// logs to their log, as the daemon's both log to one. No watch hears anything
// here, and its period runs on the real clock, so a declaration's first read
// is what lands a lane.
// The clock the trigger reads: it arms the period and stamps the speed sample.
type TranscriptClock = ConstructorParameters<
  typeof TranscriptLanes
>[0]["clock"];

export function withTranscriptLanes<O extends FixtureOwners>(
  owners: O,
  clock: TranscriptClock = systemTimekeeper,
): O & { readonly transcriptLanes: TranscriptLanes } {
  // The trigger reads the owners of the object it returns, so a case that
  // swaps an owner on it after composing swaps the one the trigger reads.
  const laned: O = { ...owners };
  return Object.assign(laned, {
    transcriptLanes: new TranscriptLanes({
      owners: laned,
      watchers: {
        acquire: () => ({
          release: () => {},
          observed: () => {},
          deaf: [],
          ridesStream: false,
        }),
      },
      clock,
      logger: owners.log,
      ledger: owners.ledger,
    }),
  });
}

// A log nobody reads.
const NO_LOG: DaemonLogger = () => {};

// Every lane answering ABSENT: a payload whose sources have nothing, for a
// session started in `environment`.
export function absentOwners(
  environment: SessionEnvironment,
  ledger = new RefreshLedger(),
) {
  return {
    // The environment the session's client reported, which its lanes are
    // declared in.
    environment,
    ledger,
    // No plugin source, and a log nobody reads.
    managedStorage: NO_STORAGE,
    log: NO_LOG,
    // The user's home, which the payload's `home` and the default Claude Code
    // directory come from.
    home: HOST.home,
    // The one lane reading a real file the tests write, as the daemon's does.
    cacheExpiry: new CacheExpiryProvider(systemTimekeeper, ledger),
    gitProvider: fakeGit(() => ABSENT),
    usageStore: fakeUsage(),
    contextProvider: fakeContext(() => ABSENT),
    metricsProvider: fakeMetrics(() => ABSENT),
    activityProvider: fakeActivity(() => ABSENT),
    tmuxService: fakeTmux(() => ABSENT),
    // An owner whose runs fail to start, as a missing program does: a case
    // that subscribes one says what it runs.
    sourceRuns: unscriptedRuns(ledger),
    autoCompact: fakeAutoCompact(() => ABSENT),
    faults: new RefreshFaults(),
    // A machine's identity, read as the daemon reads it, over the one stated
    // here rather than the host's.
    hostService: new HostService({
      ledger,
      clock: systemTimekeeper,
      reads: FIXTURE_HOST_READS,
    }),
  };
}

// A request's payload as the daemon draws one: the lanes declared over the
// owners at the request's facts, as the collector declares a session's, the
// request's wait (settleLanes), then the view's payload as it
// stands (payloadOf) with the
// draw's own projections beside it — `today` at `at`, no feeds. The failures
// it projected are logged as the daemon's request logs them. The home lives
// for this one request, where the daemon's view keeps it across requests.
export async function requestPayload(
  rawHookData: ClaudeHookData,
  at: Instant,
  deps: FixtureOwners,
  cwd: string | undefined,
  effective: EffectiveGlobals,
  hints: ClientHints,
  configFacts: ConfigFileFacts,
): Promise<DrawnPayload> {
  // [LAW:one-source-of-truth] The hook is parsed by the checkpoint once
  // here; the inputs read it as the checkpoint passed it on.
  const checked = checkedHook(rawHookData, hints);
  using home = openHome(deps, {
    ...checked,
    cwd,
    hints,
  });
  const inputs: LanedInputs = {
    ...checked,
    cwd,
    hints,
    deps: home.owners,
    lanes: home.lanes,
  };
  await settleLanes(inputs);
  const payload = payloadOf(inputs, {
    effective,
    configFacts,
    history: EMPTY_HISTORY_DEPTH,
    back: 0,
  });
  return {
    ...payload,
    feeds: UNFOLLOWED_FEEDS,
    today: todayOf(todayReadingOf(inputs), at, SAMPLE_CALENDAR),
  };
}

// A field of a request's payload, which its wait answered: a request draws
// once every lane it waits on has landed, so one still pending is a bug.
export function settled<T extends PayloadNode>(value: T | Pending): T {
  if (isPending(value)) throw new Error("pending after the request settled");
  return value;
}

// The lanes a view declared at `facts` over `owners`, the transcript lanes'
// trigger built over them here as the daemon builds its own over its
// providers; disposing it closes the view's home.
function openHome(
  owners: FixtureOwners,
  facts: ViewFacts,
  clock: TranscriptClock = systemTimekeeper,
): Disposable & {
  owners: RenderPayloadDeps;
  lanes: () => ReturnType<typeof declareLanes>["lanes"];
} {
  const references = new References();
  const keyed = withTranscriptLanes(owners, clock);
  const { lanes, faults } = declareLanes(
    keyed,
    references,
    { ...facts, environment: owners.environment },
    {
      plugins: new Map(),
      runs: new Map(),
      env: [],
      unknown: [],
    },
  );
  // [LAW:no-silent-failure] An owner whose declaration throws is a broken
  // fixture, failed here with its stack, as the daemon logs it as an error.
  // The home ends what it built: its holds, and the trigger whose period a
  // hold arms.
  const close = (): void => {
    references.close();
    keyed.transcriptLanes.close();
  };
  if (faults.length > 0) {
    close();
    throw new Error(`a lane's declaration threw:\n${faults.join("\n")}`);
  }
  return {
    owners: keyed,
    lanes: () => lanes,
    [Symbol.dispose]: close,
  };
}

// One read of every transcript lane over `owners` at a request's facts, as the
// transcript's watch or period makes one, landed.
export async function readTranscriptLanes(
  owners: FixtureOwners,
  facts: ViewFacts,
  clock: TranscriptClock = systemTimekeeper,
): Promise<void> {
  using home = openHome(owners, facts, clock);
  const transcript = home.lanes().transcript;
  await when(() => transcript.current().kind !== "pending");
}

// The lanes a view declared at `facts` over `owners`, for a test that draws
// frames over deps it built itself. [LAW:no-ambient-temporal-coupling] The
// view's home closes with the case's cleanups.
export function declaredLanes(
  owners: FixtureOwners,
  facts: ViewFacts,
  cleanups: Array<() => void>,
): () => ReturnType<typeof declareLanes>["lanes"] {
  const home = openHome(owners, facts);
  cleanups.push(home[Symbol.dispose]);
  return home.lanes;
}
