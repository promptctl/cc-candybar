import { QUIET_OBSERVERS } from "./quiet-observers";
import { byteCountOf } from "../../src/daemon/foundations/memory-limit";
import { RefreshLedger } from "../../src/utils/refresh-ledger";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { manualDirectoryWatches, noCounters } from "../../scripts/lib/draw-fixtures/directory-watches";
// A session's view, opened through the daemon's own composition (the render
// cache serving views from the session source) over owners that answer one
// fixed world at one fixed instant, whichever machine runs the test.
// [LAW:one-source-of-truth] The golden over the payload's composition and the
// tests of the turn a view draws from open their views through this one rig.

import fs from "node:fs";
import path from "node:path";
import {
  RenderCache,
  type RenderCacheObservers,
  type RenderDeps,
  type SessionView,
} from "../../src/renderer/render-cache";
import { WatcherRegistry } from "../../src/daemon/cache/watchers";
import { stateDir } from "../../src/daemon/paths";
import type { DaemonFacts, DisplayFacts } from "../../src/facts/world-state";
import { daemonFactsOf } from "../../scripts/lib/draw-fixtures/daemon-facts";
import { NO_DISPLAY_ISSUES } from "../../scripts/lib/draw-fixtures/displays";
import { collected } from "./collected";
import { settledWorld } from "../../scripts/lib/draw-fixtures/settled";
import {
  sessionSource,
  type SessionSource,
  type SessionSourceDeps,
} from "../../src/renderer/session-source";
import { SessionState } from "../../src/renderer/session-state";
import { EMPTY_HISTORY_DEPTH } from "../../src/renderer/settings-history";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { instantOf } from "../../src/utils/instant";
import { ABSENT, failed, ok } from "../../src/utils/outcome";
import { settledLane } from "../../src/utils/reading";
import { bareGates } from "./gates";
import { locs } from "./host";
import type { Locations } from "../../src/config/loader/chain-places";
import {
  absentOwners,
  withTranscriptLanes,
  fakeActivity,
  fakeAutoCompact,
  fakeCacheExpiry,
  fakeContext,
  fakeGit,
  fakeMetrics,
  fakeTmux,
  fakeUsage,
} from "../../scripts/lib/draw-fixtures/payload-owners";
import { sumsOf } from "./today";
import { viewHook } from "../../scripts/lib/draw-fixtures/view-facts";
import { checkedHook } from "../../scripts/lib/hook-data";
import type { ClaudeHookData } from "../../src/utils/claude";
import { heardRequest } from "./click";
import { takenRequestOf } from "../../src/renderer/world-states";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { DiscoveringCache, originOf } from "./config-host";
import { TEST_ENV, TEST_ENVIRONMENT } from "./session-environment";
import { EMPTY_ENV_HINTS } from "../../scripts/lib/draw-fixtures/view-facts";

export const SESSION = sessionIdOf("golden0a-1b2c-4d3e-8f4a-5b6c7d8e9f0a");
export const AT = instantOf(new Date(1_700_000_000_000));
const NOW_SEC = Math.floor(AT);
export const PROJECT = "/home/tester/code/project";
const PANE = {
  socket: "/tmp/tmux.sock",
  pane: "%7",
  server: 1,
  truecolor: null,
};

// A keyed fake whose lane starts its read where it is declared, as every real
// owner's does, so the first read is never made inside a derivation (a view's
// computed over the lane), where the fake could not store it.
function started<
  L extends { declare: (...args: never[]) => { current: () => unknown } },
>(owner: L): L {
  return {
    ...owner,
    declare: (...args: never[]) => {
      const lane = owner.declare(...args);
      lane.current();
      return lane;
    },
  };
}

// Every built-in answers a value, so every preset's every segment has data to
// draw.
export function fixedOwners(
  log: (level: string, message: string) => void = () => {},
  ledger = new RefreshLedger(log),
) {
  return {
    ...absentOwners(TEST_ENVIRONMENT, ledger),
    home: "/home/tester",
    log,
    gitProvider: started(
      fakeGit(() =>
        ok({
          branch: "main",
          status: "dirty",
          aheadBehind: ok({ ahead: 2, behind: 1 }),
          head: ok("c0ffee"),
          workingTree: { staged: 0, unstaged: 2, untracked: 1, conflicts: 0 },
          sha: ok("abc1234"),
          operation: ABSENT,
          committedAt: ok(NOW_SEC - 3600),
          stashCount: ok(1),
          upstream: ABSENT,
          repoName: ok("project"),
          repoUrl: ABSENT,
          pullRequest: ok({
            number: 7,
            state: "open",
            url: "https://example.test/pr/7",
            head: "c0ffee",
          }),
        }),
      ),
    ),
    tmuxService: started(fakeTmux(() => ok("work"))),
    hostService: {
      declareName: () => settledLane(ok("tester-box")),
      declareUser: () => settledLane(ok("tester")),
    },
    usageStore: fakeUsage({
      usage: () =>
        ok({ calculatedCost: 0.39, tokens: 241_400, tokenBreakdown: null }),
      today: () => ok(sumsOf(AT, 12.5, 3_400_000)),
      speed: () => ABSENT,
    }),
    // The transcript's folds; the request's hook carries the native window,
    // the cost, the durations and the lines laid over them (`requestOf`).
    contextProvider: fakeContext(() => ok(48_487)),
    metricsProvider: fakeMetrics(() =>
      ok({ lastResponseTime: 8.2, messageCount: 8 }),
    ),
    activityProvider: fakeActivity(() => failed("no transcript", "read")),
    cacheExpiry: fakeCacheExpiry(() => ok(NOW_SEC + 900)),
    autoCompact: fakeAutoCompact(() => ok(400_000)),
  };
}

export type SessionRig = ReturnType<typeof sessionRig>;

// The daemon's composition over those owners: the host's collector reading
// them into world states handed straight to the store the views read, as the
// daemon's renderer takes them. `daemon` is what every world state carries
// of the daemon itself, `source` overrides what the session source reads beyond the world
// state (the depths), `log` is the daemon's log, and `observers` hear what the
// cache tells the daemon. `owners` replaces the fixed owners it names.
// `locations` are where a load finds the user's home and folders, and
// `displays` what the host observes of the session's displays.
export function sessionRig(
  dir: string,
  cleanups: Array<() => void>,
  {
    daemon = () => daemonFactsOf(),
    displays = () => NO_DISPLAY_ISSUES,
    owners = {},
    source = {},
    log = () => {},
    observers = QUIET_OBSERVERS,
    locations = locs(),
    editRevision = () => null,
  }: {
    readonly daemon?: () => DaemonFacts;
    readonly displays?: () => DisplayFacts;
    readonly owners?: Partial<ReturnType<typeof fixedOwners>>;
    readonly source?: Partial<SessionSourceDeps>;
    readonly log?: (level: string, message: string) => void;
    readonly observers?: RenderCacheObservers;
    readonly locations?: Locations;
    readonly editRevision?: RenderDeps<SessionSource>["editRevision"];
  } = {},
) {
  const providers = withTranscriptLanes({ ...fixedOwners(log, owners.ledger), ...owners });
  const sessionState = new SessionState();
  // The rig serves its one session, as a hand-off would.
  sessionState.take(SESSION, null, null);
  const served = collected(
    { owners: providers as never, daemon, displays, log },
    cleanups,
  );
  const watchers = new WatcherRegistry({
    counters: noCounters(),
    watchDirectory: manualDirectoryWatches().open,
    clock: systemTimekeeper,
    logger: () => {},
  });
  const cache = new DiscoveringCache<SessionSource>(
    {
      region: SAMPLE_REGION,
      editRevision,
      clock: systemTimekeeper,
      stateDir: stateDir({ env: {}, home: dir, tmp: dir }),
      locations,
      sessionState,
      watchers,
      gates: bareGates(),
      log,
      source: sessionSource({
        sessionState,
        worldStates: served.worldStates,
        home: providers.home,
        log,
        history: () => EMPTY_HISTORY_DEPTH,
        navigation: () => 0,
        ...source,
      }),
    },
    { budgetBytes: byteCountOf(1024 * 1024 * 1024), observers },
  );
  served.serve(cache);
  cleanups.push(() => {
    cache.close();
    providers.transcriptLanes.close();
    watchers.closeAll();
  });
  return { cache, sessionState, providers, served };
}

// The hook the session's client sends. The session works in a directory that
// is the same on every machine; the temporary one is only where the config is
// read from.
export function rigHook(): ClaudeHookData {
  return {
    ...viewHook(PROJECT, SESSION),
    version: "1.15.0",
      effort: { level: "xhigh" },
      cost: {
        total_cost_usd: 0.39,
        total_duration_ms: 930_000,
        total_api_duration_ms: 4_200,
        total_lines_added: 512,
        total_lines_removed: 88,
      },
      context_window: {
        context_window_size: 1_000_000,
        used_percentage: 76,
        remaining_percentage: 24,
        current_usage: {
          input_tokens: 48_487,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
      rate_limits: {
        five_hour: { used_percentage: 63, resets_at: NOW_SEC + 2 * 3600 },
        seven_day: { used_percentage: 21, resets_at: NOW_SEC + 5 * 86400 },
      },
  };
}

// The session's request as the checkpoint passed it on.
export function requestOf() {
  return {
    cwd: PROJECT,
    hints: { ...EMPTY_ENV_HINTS, tmux: PANE },
    ...checkedHook(rigHook()),
  };
}

// A request of the session over `configFile`, as the daemon makes one: the
// request and the world state read at its keys taken as the daemon's renderer
// takes them, and the view held.
export async function settledRequest(
  rig: SessionRig,
  dir: string,
  configFile: string,
  cleanups: Array<() => void>,
): Promise<SessionView<SessionSource>> {
  const request = takenRequestOf(heardRequest(SESSION, PROJECT, {
    hookData: rigHook(),
    tmux: PANE,
    // Fixed, so the payload the golden holds names no worker's directory.
    env: { ...TEST_ENV, CLAUDE_CONFIG_DIR: "/home/tester/.claude" },
    args: ["cc-candybar", "--config", configFile],
  }));
  const held = rig.served.config(request, () =>
    rig.cache.referenceSession(originOf(dir, dir, configFile), request),
  );
  cleanups.push(() => held[Symbol.dispose]());
  await settledWorld(
    () => rig.served.worldStates.of(request.sighting.sessionId),
    () => [...held.view.registry.namedRuns().values()].map((r) => r.digest),
  );
  return held.view;
}

// A session's view under `preset` (the config's own when null).
export async function openSettled(
  rig: SessionRig,
  dir: string,
  cleanups: Array<() => void>,
  preset: string | null,
): Promise<SessionView<SessionSource>> {
  if (preset !== null) rig.sessionState.set(SESSION, "preset", preset);
  const configFile = path.join(dir, "config.json5");
  fs.writeFileSync(configFile, "{}");
  return settledRequest(rig, dir, configFile, cleanups);
}
