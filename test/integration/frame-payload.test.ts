// brandon-unfiled-3248.8ro6, step 3: sources refresh on their own triggers,
// and a frame only reads. A statusline request refreshes what its arrival
// triggers (`settleLanes`) and draws from what that left; the view's payload
// (`payloadOf`), which every frame draws, reads every owner's stored value as
// it stands — no I/O, no refresh, no instant — and a value not answered yet
// crosses as pending, which the draw takes as its loading cell. What moves
// with the instant (`today`, the feeds) is the draw's own projection.
//
// [LAW:behavior-not-structure] Each owner is a fake over a counted reader
// (scripts/lib/draw-fixtures/payload-owners.ts), so "refreshes nothing" is a count of the
// reads its source made, and "reads what the request stored" is the payload
// a frame draws beside the one the request drew.

import { SAMPLE_CALENDAR } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { EMPTY_HISTORY_DEPTH } from "../../src/renderer/settings-history";
import { sumsOf } from "../helpers/today";
import { renderWidth, todayOf } from "../../src/renderer/render-payload";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { globalsFor } from "../../scripts/lib/draw-fixtures/selection";
import { NO_CONFIG_FILE } from "../helpers/config-file-facts";
import { instantOf } from "../../src/utils/instant";
import { ABSENT, failed, pendingOf, ok } from "../../src/utils/outcome";
import type { ClientHints } from "../../src/daemon/foundations/protocol";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { checkedHook } from "../../scripts/lib/hook-data";
import type { GitRead } from "../../src/segments/git";
import {
  absentOwners,
  declaredLanes,
  settleLanes,
  todayReadingOf,
  type LanedInputs,
  fakeActivity,
  fakeAutoCompact,
  fakeCacheExpiry,
  fakeContext,
  fakeGit,
  fakeMetrics,
  fakeTmux,
  fakeUsage,
  payloadOf,
  withTranscriptLanes,
} from "../../scripts/lib/draw-fixtures/payload-owners";
import { TEST_ENVIRONMENT } from "../helpers/session-environment";
import { EMPTY_ENV_HINTS } from "../../scripts/lib/draw-fixtures/view-facts";

const EFFECTIVE = globalsFor(DEFAULT_DSL_CONFIG);
const DRAW = {
  effective: EFFECTIVE,
  configFacts: NO_CONFIG_FILE,
  history: EMPTY_HISTORY_DEPTH,
  back: 0,
};
const PANE = {
  socket: "/tmp/tmux.sock",
  pane: "%7",
  server: 1,
  truecolor: null,
};
const HINTS: ClientHints = { ...EMPTY_ENV_HINTS, tmux: PANE };
const AT = instantOf(new Date(1_700_000_000_000));

const HOOK = checkedHook({
  hook_event_name: "Status",
  session_id: "frame-payload",
  transcript_path: "/no/such/transcript.jsonl",
  cwd: "/tmp",
  model: { id: "claude-opus-4-7", display_name: "Opus" },
  workspace: { current_dir: "/tmp", project_dir: "/tmp", added_dirs: [] },
  // A cost block, so the metrics the payload composes follow their fold.
  cost: {
    total_cost_usd: 2,
    total_duration_ms: 60_000,
    total_api_duration_ms: 1_000,
    total_lines_added: 0,
    total_lines_removed: 0,
  },
});

const GIT: GitRead = {
  branch: "main",
  status: "clean",
  aheadBehind: ok({ ahead: 0, behind: 0 }),
  head: ok("c0ffee"),
  workingTree: { staged: 0, unstaged: 0, untracked: 0, conflicts: 0 },
  sha: ok("abc1234"),
  operation: ABSENT,
  committedAt: ok(1_699_996_400),
  stashCount: ok(0),
  upstream: ABSENT,
  repoName: ok("project"),
  repoUrl: ABSENT,
};

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

// Every lane over a counted reader; `pr` is the PR the git value carries
// (none, unless given).
function counted(pr: unknown = ABSENT) {
  const reads: Record<string, number> = {};
  const logs: string[] = [];
  const count =
    <T>(lane: string, answer: T) =>
    (): T => {
      reads[lane] = (reads[lane] ?? 0) + 1;
      return answer;
    };
  const owners = {
    ...absentOwners(TEST_ENVIRONMENT),
    gitProvider: fakeGit(count("git", ok({ ...GIT, pullRequest: pr }))),
    tmuxService: fakeTmux(count("tmux", ok("work"))),
    usageStore: fakeUsage({
      usage: count(
        "session",
        ok({ calculatedCost: 2, tokens: 10, tokenBreakdown: null }),
      ),
      today: count("today", ok(sumsOf(AT, 5, 50))),
      speed: count("speed", ABSENT),
    }),
    contextProvider: fakeContext(count("context", ABSENT)),
    metricsProvider: fakeMetrics(count("metrics", ABSENT)),
    activityProvider: fakeActivity(count("activity", ABSENT)),
    cacheExpiry: fakeCacheExpiry(count("cache", ok(1_700_003_600))),
    autoCompact: fakeAutoCompact(count("autocompact", ok(400_000))),
    log: (level: string, msg: string) => logs.push(`${level} ${msg}`),
  };
  // The lanes the session's declaration took: every frame and the request
  // read the same handles, as the collector's do.
  const deps = withTranscriptLanes(owners);
  cleanups.push(() => deps.transcriptLanes.close());
  const lanes = declaredLanes(
    owners,
    {
      ...HOOK,
      cwd: undefined,
      hints: HINTS,
    },
    cleanups,
  );
  const inputs = (): LanedInputs => ({
    ...HOOK,
    deps,
    cwd: undefined,
    hints: HINTS,
    lanes,
  });
  // A request: its wait, then the view's payload it draws.
  const request = async () => {
    await settleLanes(inputs());
    return payloadOf(inputs(), DRAW);
  };
  // `today` as a draw at `at` projects it.
  const today = (at = AT) =>
    todayOf(todayReadingOf(inputs()), at, SAMPLE_CALENDAR);
  return { reads, inputs, request, today, deps, owners, logs };
}

describe("a frame's payload", () => {
  test("reads what the request's refresh stored, and refreshes nothing", async () => {
    const { reads, inputs, request, today } = counted();
    const drawn = await request();
    today();
    const afterRequest = { ...reads };
    expect(Object.keys(afterRequest).sort()).toEqual(
      [
        "activity",
        "autocompact",
        "cache",
        "context",
        "git",
        "metrics",
        "session",
        "speed",
        "today",
        "tmux",
      ].sort(),
    );
    for (let frame = 0; frame < 5; frame++) {
      expect(payloadOf(inputs(), DRAW)).toEqual(drawn);
      expect(today()).toEqual({ cost: 5, tokens: 50 });
    }
    // The day a draw picks of the sums its fact holds is a projection, so
    // every frame picks its own (a frame may be drawn after midnight) with
    // nothing read: every lane was read by the request alone.
    expect(reads).toEqual(afterRequest);
  });

  test("draws every lane no request has answered as not answered yet", () => {
    const { inputs, today } = counted();
    const payload = payloadOf(inputs(), DRAW);
    expect(today()).toEqual(pendingOf("unread"));
    expect(payload.git).toEqual(pendingOf("unread"));
    expect(payload.tmux).toEqual({ pane: "%7", session: pendingOf("unread") });
    for (const lane of [
      payload.session,
      payload.context,
      payload.metrics,
      payload.activity,
      payload.cache,
      payload.autocompact,
      payload.speed,
    ]) {
      expect(lane).toEqual(pendingOf("unread"));
    }
  });

  test("a speed lane that failed draws no speed; the rest of the frame draws", async () => {
    const { inputs, request, deps } = counted();
    await request();
    deps.usageStore.speedOf = () => failed("transcript unreadable", "read");
    const payload = payloadOf(inputs(), DRAW);
    expect(payload.speed).toBeUndefined();
    expect(payload.git).toMatchObject({ branch: "main" });
  });

  test("a lane whose read throws is that lane's failure; the rest of the frame draws", async () => {
    const { inputs, request, deps, logs } = counted();
    await request();
    deps.contextProvider.tokensOf = () => {
      throw new Error("context bug");
    };
    const payload = payloadOf(inputs(), DRAW);
    expect(payload.context).toBeUndefined();
    expect(payload.git).toMatchObject({ branch: "main" });
    expect(payload.session).not.toEqual(pendingOf("unread"));
    // Logged by the frame's read, which no request's failures reach.
    expect(logs).toContainEqual(
      expect.stringMatching(/^error context read threw: Error: context bug/),
    );
  });

  test("a `today` read that throws is today's failure, logged; the rest of the frame draws", async () => {
    const { inputs, request, deps, logs } = counted();
    await request();
    deps.usageStore.daysOutside = () => {
      throw new Error("days bug");
    };
    expect(todayReadingOf(inputs())).toMatchObject({
      kind: "failed",
    });
    expect(payloadOf(inputs(), DRAW).git).toMatchObject({ branch: "main" });
    expect(logs).toContainEqual(
      expect.stringMatching(/^error today read threw: Error: days bug/),
    );
  });

  test("a `today` whose session lane's refresh threw is that failure, before the lane is read", async () => {
    const { inputs, reads, request, owners } = counted();
    await request();
    const before = reads["today"];
    owners.faults.refreshed(
      HOOK.hookData.session_id,
      "session",
      "ingest threw",
    );
    expect(todayReadingOf(inputs())).toEqual(failed("ingest threw", "read"));
    expect(reads["today"]).toBe(before);
  });

  test("autocompact's controls are not answered while the context window they are capped to is not", async () => {
    // The settings file is shared, the window is per session: another
    // session's frame has the one answered and not the other.
    const { inputs, request } = counted();
    await request();
    const other = {
      ...inputs(),
      hookData: { ...HOOK.hookData, session_id: sessionIdOf("other") },
    };
    expect(payloadOf(other, DRAW).autocompact).toEqual(pendingOf("unread"));
    expect(payloadOf(inputs(), DRAW).autocompact).not.toEqual(
      pendingOf("unread"),
    );
  });

  test("a PR not answered yet draws only the PR's fields as not answered", async () => {
    const pr = {
      kind: "pending",
      why: "unread",
      landed: new Promise<void>(() => {}),
    };
    const { inputs } = counted(pr);
    // The frame that first reads the repo queues its read; the next one draws
    // what it stored.
    payloadOf(inputs(), DRAW);
    await new Promise((resolve) => setImmediate(resolve));
    const { git } = payloadOf(inputs(), DRAW);
    expect(git).toMatchObject({ branch: "main", sha: "abc1234" });
    expect(git).toMatchObject({
      prNumber: pendingOf("deferred"),
      prState: pendingOf("deferred"),
      prUrl: pendingOf("deferred"),
      prError: pendingOf("deferred"),
      prEarlier: pendingOf("deferred"),
    });
  });

  test("carries no fact of the draw's instant, and the width it is drawn to", () => {
    // [LAW:no-ambient-temporal-coupling] `today` and the feeds move with the
    // clock, so they are each draw's projections (DRAW_PROJECTIONS), never a
    // stored value of the view's payload.
    const { inputs } = counted();
    const payload = payloadOf(inputs(), DRAW);
    expect(payload).not.toHaveProperty("today");
    expect(payload).not.toHaveProperty("feeds");
    expect(payload.term).toEqual({ cols: renderWidth(HINTS) });
  });

  test("a lane whose refresh threw is its failure on every frame, until a refresh runs clean", async () => {
    const { inputs, request, owners } = counted();
    const refresh = owners.contextProvider.refresh;
    owners.contextProvider.refresh = () => {
      throw new Error("refresh bug");
    };
    await request();
    for (let frame = 0; frame < 2; frame++) {
      expect(payloadOf(inputs(), DRAW).context).toBeUndefined();
    }
    owners.contextProvider.refresh = refresh;
    await request();
    expect(
      owners.faults.of(HOOK.hookData.session_id, "context"),
    ).toBeUndefined();
  });

  // [LAW:no-silent-failure] A failed lane was logged by the refresh that
  // failed, its owner's; the payload derived from it, and each draw of it,
  // logs nothing again.
  test("a failed lane draws as missing, and its payload logs nothing of it", async () => {
    const { inputs, request, deps, logs } = counted();
    await request();
    deps.contextProvider.tokensOf = () => ({
      kind: "failed",
      reason: "context: no window",
      failedAt: "read",
    });
    const before = logs.length;
    expect(payloadOf(inputs(), DRAW).context).toBeUndefined();
    expect(payloadOf(inputs(), DRAW).context).toBeUndefined();
    expect(logs.slice(before)).toEqual([]);
  });
});
