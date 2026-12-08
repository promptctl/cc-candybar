// Boundary contract for the provider lanes — every lane carries a typed
// Outcome, and payloadOf collects the failures of the lanes it reads, which a
// request's answer logs (git logs its own refreshes);
// `absent` and `failed` both project as MISSING payload fields — distinct
// from a real 0/"" — so the DSL input fallback chain (default + last_error)
// fires. [LAW:no-silent-failure][LAW:single-enforcer][LAW:one-type-per-behavior]

import { RefreshLedger } from "../../src/utils/refresh-ledger";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { prFactOf } from "../../src/renderer/render-payload";
import { claudeConfigDir } from "../../src/claude-settings";
import type { ClientHints } from "../../src/daemon/foundations/protocol";
import { type EffectiveGlobals } from "../../src/config/effective-globals";
import { globalsFor } from "../../scripts/lib/draw-fixtures/selection";
import { EMPTY_ENV_HINTS } from "../../scripts/lib/draw-fixtures/view-facts";
import { VALUED_FIELDS } from "../../src/config/globals-fields";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import type { GitInfo, PrState, PullRequest } from "../../src/segments/git";
import {
  ABSENT,
  pendingOf,
  failed,
  ok,
  type Outcome,
} from "../../src/utils/outcome";
import { NO_CONFIG_FILE } from "../helpers/config-file-facts";
import type { DaySums } from "../../src/daemon/cache/session-usage-store";
import { instantOf } from "../../src/utils/instant";
import { sumsOf } from "../helpers/today";
import type { Current } from "../../src/utils/reading";
import {
  absentOwners,
  fakeAutoCompact,
  fakeContext,
  fakeGit,
  fakeMetrics,
  fakeTmux,
  fakeUsage,
  requestPayload,
  settled,
  type FixtureOwners,
} from "../../scripts/lib/draw-fixtures/payload-owners";
import { TEST_ENVIRONMENT } from "../helpers/session-environment";
import { mainChain } from "../helpers/transcript-records";

type LogEntry = { level: string; msg: string };

function depsWith(
  gitOutcome: Outcome<GitInfo>,
  logs: LogEntry[],
  overrides: Partial<FixtureOwners> = {},
): FixtureOwners {
  return {
    ...absentOwners(TEST_ENVIRONMENT, overrides.ledger),
    gitProvider: fakeGit(async () => gitOutcome),
    usageStore: fakeUsage({
      usage: async () => ABSENT,
      today: () => ABSENT,
    }),
    contextProvider: fakeContext(async () => ABSENT),
    metricsProvider: fakeMetrics(async () => ABSENT),
    tmuxService: fakeTmux(async () => ABSENT),
    log: (level: string, msg: string) => logs.push({ level, msg }),
    ...overrides,
  };
}

// One read of a clean repo on `main` with no upstream, stash, remote or PR —
// every field a read carries — with what a test exercises laid over it.
function gitRead(over: Partial<GitInfo> = {}): GitInfo {
  return {
    branch: "main",
    status: "clean",
    aheadBehind: ABSENT,
    head: ok("c0ffee"),
    workingTree: { staged: 0, unstaged: 0, untracked: 0, conflicts: 0 },
    sha: ABSENT,
    operation: ABSENT,
    committedAt: ABSENT,
    stashCount: ABSENT,
    upstream: ABSENT,
    repoName: ABSENT,
    repoUrl: ABSENT,
    pullRequest: ABSENT,
    ...over,
  };
}

// What `gitRead`'s clean, empty working tree projects to.
const CLEAN_TREE = { staged: 0, unstaged: 0, untracked: 0, conflicts: 0 };

// The effective globals the daemon resolves per render; these lane tests
// don't exercise them, so any well-formed struct serves as the required
// argument.
// The hints of a session whose environment sets nothing: these fixtures
// exercise the daemon-side folds, not the wire boundary.
const NO_HINTS: ClientHints = EMPTY_ENV_HINTS;
const TMUX_PANE = {
  socket: "/tmp/tmux.sock",
  pane: "%7",
  server: 1,
  truecolor: null,
};

const EFFECTIVE_GLOBALS: EffectiveGlobals = globalsFor(DEFAULT_DSL_CONFIG);

function hookData(transcriptPath: string) {
  return {
    hook_event_name: "Status",
    session_id: "test-session",
    transcript_path: transcriptPath,
    cwd: "/tmp",
    model: { id: "claude-opus-4-7", display_name: "Opus" },
    workspace: { current_dir: "/tmp", project_dir: "/tmp", added_dirs: [] },
  };
}

describe("payloadOf — git outcome lane", () => {
  // A git failure is logged by the refresh that read it (src/daemon/cache/git.ts,
  // test/integration/daemon-git-cache.test.ts): the value is stored, so a payload that
  // logged it would repeat it on every render.
  test("whole-fetch failure: no git key, and the payload logs nothing", async () => {
    const logs: LogEntry[] = [];
    const deps = depsWith(
      failed("git status --porcelain=v2 --branch: timeout", "read"),
      logs,
    );

    const payload = await requestPayload(
      hookData("/no/such/transcript.jsonl"),
      instantOf(new Date()),
      deps,
      undefined,
      EFFECTIVE_GLOBALS,
      NO_HINTS,
      NO_CONFIG_FILE,
    );

    expect(payload.git).toBeUndefined();
    expect(logs).toEqual([]);
  });

  test("absent (not a repo): no git key, NOTHING logged", async () => {
    const logs: LogEntry[] = [];
    const deps = depsWith(ABSENT, logs);

    const payload = await requestPayload(
      hookData("/no/such/transcript.jsonl"),
      instantOf(new Date()),
      deps,
      undefined,
      EFFECTIVE_GLOBALS,
      NO_HINTS,
      NO_CONFIG_FILE,
    );

    expect(payload.git).toBeUndefined();
    expect(logs).toEqual([]);
  });

  test("per-field failure: field missing, siblings present, nothing logged here", async () => {
    const logs: LogEntry[] = [];
    const deps = depsWith(
      ok(
        gitRead({
          aheadBehind: ok({ ahead: 1, behind: 2 }),
          sha: ok("abc1234"),
          stashCount: failed("git stash list: timeout, exit null", "read"),
        }),
      ),
      logs,
    );

    const payload = await requestPayload(
      hookData("/no/such/transcript.jsonl"),
      instantOf(new Date()),
      deps,
      undefined,
      EFFECTIVE_GLOBALS,
      NO_HINTS,
      NO_CONFIG_FILE,
    );

    // ok fields project as values; the failed field is MISSING (the DSL
    // default + last_error chain fires) — never a fabricated 0.
    expect(payload.git).toEqual({
      branch: "main",
      status: "clean",
      ahead: 1,
      behind: 2,
      ...CLEAN_TREE,
      sha: "abc1234",
      // Read, and the branch has none.
      tracking: "none",
    });
    expect("stash" in payload.git!).toBe(false);
    // Neither the absent upstream nor the failed stash is logged here: the
    // refresh that read the stash logged it.
    expect(logs).toEqual([]);
  });

  // The git provider stores one GitInfo between reads; the age must move with
  // each draw's instant, not stay frozen at the read.
  test("the commit date is stored as an instant, whatever the render's instant", async () => {
    // [LAW:one-source-of-truth] Its age is the draw's (the bundled
    // git.timeSinceCommit): a payload holding an age would be stale in every
    // frame drawn after the read that built it.
    const committedAt = Date.UTC(2026, 9, 15, 12, 0, 0) / 1000;
    const deps = depsWith(ok(gitRead({ committedAt: ok(committedAt) })), []);
    const storedAt = async (secondsLater: number) =>
      (
        settled(
          (
            await requestPayload(
              hookData("/no/such/transcript.jsonl"),
              instantOf(new Date((committedAt + secondsLater) * 1000)),
              deps,
              undefined,
              EFFECTIVE_GLOBALS,
              NO_HINTS,
              NO_CONFIG_FILE,
            )
          ).git,
        ) as { committedAt?: number } | undefined
      )?.committedAt;

    expect(await storedAt(90.5)).toBe(committedAt);
    expect(await storedAt(3600)).toBe(committedAt);
  });
});

describe("payloadOf — cache outcome lane", () => {
  test("unreadable transcript: no cache key, one warn log", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cc-payload-cache-"));
    const transcript = join(dir, "transcript.jsonl");
    writeFileSync(transcript, "{}\n");
    chmodSync(transcript, 0o000);

    const logs: LogEntry[] = [];
    // The owner logs the refresh that failed, once, as the daemon's does.
    const deps = depsWith(ABSENT, logs, {
      ledger: new RefreshLedger((level, msg) => logs.push({ level, msg })),
    });
    const payload = await requestPayload(
      hookData(transcript),
      instantOf(new Date()),
      deps,
      undefined,
      EFFECTIVE_GLOBALS,
      NO_HINTS,
      NO_CONFIG_FILE,
    );
    chmodSync(transcript, 0o644);

    expect(payload.cache).toBeUndefined();
    expect(logs.filter((entry) => entry.level === "warn")).toEqual([
      { level: "warn", msg: expect.stringContaining("readTail") },
    ]);
  });

  test("cache-bearing transcript: cache.expiresAt projected, clean cache read is quiet", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cc-payload-cache-"));
    const transcript = join(dir, "transcript.jsonl");
    const ts = "2026-05-30T12:00:00.000Z";
    writeFileSync(
      transcript,
      mainChain.assistant({
        at: new Date(ts),
        id: "msg-cache",
        requestId: "req-cache",
        model: "claude-opus-4-8",
        usage: { cache_read_input_tokens: 100 },
        stopReason: "end_turn",
        content: [],
      }),
    );

    const logs: LogEntry[] = [];
    const ledger = new RefreshLedger((level, msg) => logs.push({ level, msg }));
    const deps = depsWith(ABSENT, logs, { ledger });
    const payload = await requestPayload(
      hookData(transcript),
      instantOf(new Date()),
      deps,
      undefined,
      EFFECTIVE_GLOBALS,
      NO_HINTS,
      NO_CONFIG_FILE,
    );

    expect(payload.cache).toEqual({
      expiresAt: Math.floor(Date.parse(ts) / 1000) + 3600,
    });
    expect(ledger.snapshot().find((row) => row.name === "cache")).toMatchObject({
      refreshes: { first: 1 },
      failures: 0,
    });
    expect(logs.filter(({ msg }) => msg.startsWith("cache refresh "))).toEqual([]);
  });
});

// The five lanes migrated after PR #96 (session/today/context/metrics/tmux)
// share the exact same contract as git/cache — one behavior, one type.
describe("payloadOf — migrated lanes share the outcome contract", () => {
  // [LAW:no-silent-failure] A failed lane was logged by the refresh that
  // failed, its owner's (these stubs stand in for owners); the payload
  // derived from it logs nothing again.
  test("failed lanes project as missing fields, and the payload logs none of them", async () => {
    const logs: LogEntry[] = [];
    const deps = depsWith(ABSENT, logs, {
      contextProvider: fakeContext(async () =>
        failed("context transcript: EACCES", "read"),
      ),
      metricsProvider: fakeMetrics(async () =>
        failed("metrics (s): boom", "read"),
      ),
    });

    const payload = await requestPayload(
      hookData("/no/such/transcript.jsonl"),
      instantOf(new Date()),
      deps,
      undefined,
      EFFECTIVE_GLOBALS,
      NO_HINTS,
      NO_CONFIG_FILE,
    );

    expect(payload.context).toBeUndefined();
    expect(payload.metrics).toBeUndefined();
    expect(logs).toEqual([]);
  });

  test("ok lanes project values; absent lanes are missing with nothing logged", async () => {
    const logs: LogEntry[] = [];
    const deps = depsWith(ABSENT, logs, {
      tmuxService: fakeTmux(async () => ok("main-session")),
      usageStore: fakeUsage({
        usage: async () =>
          ok({ calculatedCost: 1.25, tokens: 42, tokenBreakdown: null }),
        today: () => ABSENT,
      }),
    });

    const payload = await requestPayload(
      hookData("/no/such/transcript.jsonl"),
      instantOf(new Date()),
      deps,
      undefined,
      EFFECTIVE_GLOBALS,
      { ...NO_HINTS, tmux: TMUX_PANE },
      NO_CONFIG_FILE,
    );

    expect(payload.tmux).toEqual({ pane: "%7", session: "main-session" });
    expect(payload.session).toEqual({ cost: 1.25, tokens: 42 });
    expect(payload.today).toBeUndefined();
    expect(logs).toEqual([]);
  });

  test("a lane stub that THROWS is totalized to failed and logged with its lane name", async () => {
    const logs: LogEntry[] = [];
    const deps = depsWith(ABSENT, logs, {
      contextProvider: fakeContext(async () => {
        throw new Error("stub bug");
      }),
      tmuxService: fakeTmux(async () => failed("no server", "read")),
    });

    const payload = await requestPayload(
      hookData("/no/such/transcript.jsonl"),
      instantOf(new Date()),
      deps,
      undefined,
      EFFECTIVE_GLOBALS,
      { ...NO_HINTS, tmux: TMUX_PANE },
      NO_CONFIG_FILE,
    );

    expect(payload.context).toBeUndefined();
    // The pane is the client's report and survives the failed name lookup,
    // whose failure its owner logged when the refresh failed: the render
    // logs only the throw, where it was caught.
    expect(payload.tmux).toEqual({ pane: "%7" });
    expect(logs.map((l) => l.level)).toEqual(["error"]);
    expect(logs[0]!.msg).toContain("context lane threw: Error: stub bug");
  });

  // brandon-tmux-tk7: the tmux family is the session's own client hint. With
  // no pane reported the service is never asked, whatever it would answer —
  // the daemon's own tmux is not this session's.
  test.each<[string, ClientHints]>([
    ["not in tmux", NO_HINTS],
  ])("%s: no tmux family, and tmux is not asked", async (_name, hints) => {
    const logs: LogEntry[] = [];
    let asked = 0;
    const deps = depsWith(ABSENT, logs, {
      tmuxService: fakeTmux(async () => {
        asked++;
        return ok("the-daemons-own-session");
      }),
    });

    const payload = await requestPayload(
      hookData("/no/such/transcript.jsonl"),
      instantOf(new Date()),
      deps,
      undefined,
      EFFECTIVE_GLOBALS,
      hints,
      NO_CONFIG_FILE,
    );

    expect(payload.tmux).toBeUndefined();
    expect(asked).toBe(0);
    expect(logs).toEqual([]);
  });

  test("the pane the client reported is the pane tmux is asked about", async () => {
    const asked: unknown[] = [];
    const deps = depsWith(ABSENT, [], {
      tmuxService: fakeTmux(async (_references: unknown, hint: unknown) => {
        asked.push(hint);
        return ABSENT;
      }),
    });

    await requestPayload(
      hookData("/no/such/transcript.jsonl"),
      instantOf(new Date()),
      deps,
      undefined,
      EFFECTIVE_GLOBALS,
      { ...NO_HINTS, tmux: TMUX_PANE },
      NO_CONFIG_FILE,
    );

    expect(asked).toEqual([TMUX_PANE]);
  });
});

// [LAW:one-source-of-truth] candybar-config-engine-71o.3: style/
// colorCompatibility/autoWrap/padding are style's twins — this pins
// that payloadOf projects the EffectiveGlobals struct into the
// payload verbatim (no name typo, no dropped field, unconditionally present
// with no `wants` gate — unlike theme/style, which drawDsl produces).
describe("payloadOf — effective globals projection", () => {
  test("every template-facing EffectiveGlobals field lands under its own *.effective payload key, unconditionally; the two drawDsl-produced fields have none", async () => {
    // The bundled default's globals with every kind of valued field moved
    // off its floor: a word, a flag, an integer, a config-only depth, a lane.
    const effective: EffectiveGlobals = {
      ...globalsFor(DEFAULT_DSL_CONFIG),
      presetCustomized: true,
      endcaps: "capsule",
      variation: "mono",
      shade: "muted",
      colorCompatibility: "256",
      autoWrap: false,
      padding: 3,
      renderer: "tmux",
    };
    const logs: LogEntry[] = [];
    const payload = await requestPayload(
      hookData("/no/such/transcript.jsonl"),
      instantOf(new Date()),
      depsWith(ABSENT, logs),
      undefined,
      effective,
      NO_HINTS,
      NO_CONFIG_FILE,
    );
    // `theme` and `style` are the two fields this projection does NOT carry:
    // drawDsl injects both `.effective` values, because under a RULE in that
    // globals slot it is the only thing that knows the answer (brandon-looks-pe6
    // for `style`, brandon-themes-dzl for `theme`). Asserted absent rather than
    // left unmentioned, so re-adding a second producer fails here.
    expect("theme" in payload).toBe(false);
    expect("style" in payload).toBe(false);
    expect("effect" in payload).toBe(false);
    expect(payload.preset).toEqual({
      effective: "default",
      customized: true,
      bundled: true,
    });
    for (const field of VALUED_FIELDS) {
      expect(payload[field]).toEqual({ effective: effective[field] });
    }
    expect(payload.endcaps).toEqual({ effective: "capsule" });
    expect(payload.padding).toEqual({ effective: 3 });
    expect(payload.renderer).toEqual({ effective: "tmux" });
    expect(payload).not.toHaveProperty("separator");
  });
});

describe("payloadOf — git PR projection", () => {
  // [LAW:no-silent-failure] The PR field is the one git field whose `failed`
  // does NOT collapse to a missing key: it surfaces as `prError` (a visible
  // render value) AND logs, so a forge outage is distinct from "no PR".
  test("open PR (ok) → prNumber/prState/prUrl projected, nothing logged", async () => {
    const logs: LogEntry[] = [];
    const deps = depsWith(
      ok(
        gitRead({
          branch: "feature",
          pullRequest: ok({
            number: 76,
            state: "open",
            url: "https://github.com/x/y/pull/76",
            head: "c0ffee",
          }),
        }),
      ),
      logs,
    );

    const payload = await requestPayload(
      hookData("/no/such/transcript.jsonl"),
      instantOf(new Date()),
      deps,
      undefined,
      EFFECTIVE_GLOBALS,
      NO_HINTS,
      NO_CONFIG_FILE,
    );

    expect(payload.git).toMatchObject({
      prNumber: 76,
      prState: "open",
      prUrl: "https://github.com/x/y/pull/76",
    });
    expect("prError" in payload.git!).toBe(false);
    expect(logs).toEqual([]);
  });

  // A branch name reused after its PR concluded: HEAD moved off the PR's
  // head, or is unborn on the reused name. The branch has no PR; the forge's
  // older one is kept as its state alone.
  test.each<[PrState, Outcome<string>]>([
    ["merged", ok("c0ffee")],
    ["closed", ok("c0ffee")],
    ["merged", ABSENT],
  ])(
    "a %s PR whose head is not HEAD (%j) → only prEarlier",
    async (state, head) => {
      const logs: LogEntry[] = [];
      const deps = depsWith(
        ok(
          gitRead({
            branch: "feature",
            head,
            pullRequest: ok({
              number: 76,
              state,
              url: "https://github.com/x/y/pull/76",
              head: "0ld0id",
            }),
          }),
        ),
        logs,
      );

      const payload = await requestPayload(
        hookData("/no/such/transcript.jsonl"),
        instantOf(new Date()),
        deps,
        undefined,
        EFFECTIVE_GLOBALS,
        NO_HINTS,
        NO_CONFIG_FILE,
      );

      expect(payload.git).toEqual({
        branch: "feature",
        status: "clean",
        ...CLEAN_TREE,
        tracking: "none",
        prEarlier: state,
      });
      expect(prFactOf(payload.git)).toBe(`earlier-${state}`);
      expect(logs).toEqual([]);
    },
  );

  test("the PR fact is pending while git is, and none without a repository", () => {
    expect(prFactOf(pendingOf("unread"))).toBe("pending");
    expect(prFactOf(undefined)).toBe("-");
  });

  test("lookup failed → prError surfaced (visible, distinct); the lookup logged it", async () => {
    const logs: LogEntry[] = [];
    const deps = depsWith(
      ok(
        gitRead({
          branch: "feature",
          pullRequest: failed("gh pr view: non-zero, exit 1, HTTP 401", "read"),
        }),
      ),
      logs,
    );

    const payload = await requestPayload(
      hookData("/no/such/transcript.jsonl"),
      instantOf(new Date()),
      deps,
      undefined,
      EFFECTIVE_GLOBALS,
      NO_HINTS,
      NO_CONFIG_FILE,
    );

    expect(settled(payload.git)!.prError).toBe(
      "gh pr view: non-zero, exit 1, HTTP 401",
    );
    expect("prNumber" in payload.git!).toBe(false);
    expect("prUrl" in payload.git!).toBe(false);
    expect(logs).toEqual([]);
  });

  test("no PR (absent) → no pr* fields, nothing logged", async () => {
    const logs: LogEntry[] = [];
    const deps = depsWith(
      ok(gitRead({ branch: "feature", pullRequest: ABSENT })),
      logs,
    );

    const payload = await requestPayload(
      hookData("/no/such/transcript.jsonl"),
      instantOf(new Date()),
      deps,
      undefined,
      EFFECTIVE_GLOBALS,
      NO_HINTS,
      NO_CONFIG_FILE,
    );

    expect("prNumber" in payload.git!).toBe(false);
    expect("prUrl" in payload.git!).toBe(false);
    expect("prError" in payload.git!).toBe(false);
    expect(logs).toEqual([]);
  });
});

// brandon-context-ceiling-xta.e3p: the autocompact lane reads the settings file
// of the Claude Code directory THIS render's client reported — never the
// daemon's own env — and its refusal is carried into the payload as text the
// segment shows. The refusal is logged by its owner, once per read that
// failed (test/integration/autocompact-provider.test.ts), never by the render.
describe("payloadOf — autocompact lane", () => {
  const run = async (
    read: Outcome<number | "auto">,
    hints: ClientHints,
    logs: LogEntry[],
  ) => {
    const asked: string[] = [];
    const deps = depsWith(ABSENT, logs, {
      autoCompact: fakeAutoCompact((settingsPath: string) => {
        asked.push(settingsPath);
        return read;
      }),
    });
    const payload = await requestPayload(
      hookData("/no/such/transcript.jsonl"),
      instantOf(new Date()),
      deps,
      undefined,
      EFFECTIVE_GLOBALS,
      hints,
      NO_CONFIG_FILE,
    );
    return { payload, asked };
  };

  test("the settings file is the one in the client's claudeConfigDir", async () => {
    const logs: LogEntry[] = [];
    const { payload, asked } = await run(
      ok(400_000),
      { ...NO_HINTS, claudeConfigDir: "/home/u/.claude-work" },
      logs,
    );
    expect(asked).toEqual(["/home/u/.claude-work/settings.json"]);
    // No context payload: the cap is the range's own top.
    expect(payload.autocompact).toEqual({
      window: 400_000,
      applied: 400_000,
      lower: 300_000,
      higher: 500_000,
    });
    expect(logs).toEqual([]);
  });

  // The controls are capped to the model's window, which only the context
  // lane knows.
  test("the cap comes from the context lane's window", async () => {
    const deps = depsWith(ABSENT, [], {
      autoCompact: fakeAutoCompact(() => ok(800_000)),
      // The transcript's tokens, against the window the hook reports: none,
      // so the 200k floor.
      contextProvider: fakeContext(async () => ok(1)),
    });
    const payload = await requestPayload(
      hookData("/no/such/transcript.jsonl"),
      instantOf(new Date()),
      deps,
      undefined,
      EFFECTIVE_GLOBALS,
      NO_HINTS,
      NO_CONFIG_FILE,
    );
    expect(payload.autocompact).toEqual({
      window: 800_000,
      applied: 200_000,
      lower: 100_000,
      higher: 0,
    });
  });

  // A provider that throws before it returns a promise is the lane's to
  // catch too: the render still builds, and the throw is logged.
  test("a provider that throws at once: failed in the payload, and logged", async () => {
    const logs: LogEntry[] = [];
    const deps = depsWith(ABSENT, logs, {
      autoCompact: fakeAutoCompact(() => {
        throw new Error("stub bug");
      }),
    });
    const payload = await requestPayload(
      hookData("/no/such/transcript.jsonl"),
      instantOf(new Date()),
      deps,
      undefined,
      EFFECTIVE_GLOBALS,
      NO_HINTS,
      NO_CONFIG_FILE,
    );
    expect(payload.autocompact).toEqual({
      error: "autocompact: Error: stub bug",
    });
    expect(logs).toHaveLength(1);
    expect(logs[0]!.level).toBe("error");
    expect(logs[0]!.msg).toContain("autocompact lane threw: Error: stub bug");
  });

  test("a refused read: the reason in the payload, and no log of it from the render", async () => {
    const logs: LogEntry[] = [];
    const { payload } = await run(
      failed("cannot read /c/settings.json: nope", "read"),
      NO_HINTS,
      logs,
    );
    expect(payload.autocompact).toEqual({
      error: "cannot read /c/settings.json: nope",
    });
    expect(logs).toEqual([]);
  });
});

// brandon-client-hints-7ua: the today lane answers for the Claude Code THIS
// render's client runs under — its config directory — never the daemon's env.
describe("payloadOf — the lanes that read a session's Claude Code", () => {
  const run = async (hints: ClientHints) => {
    const seeded: unknown[] = [];
    const deps = depsWith(ABSENT, [], {
      usageStore: fakeUsage({
        usage: async () => ABSENT,
        today: (claudeConfigDir: unknown) => {
          seeded.push(claudeConfigDir);
          return ABSENT;
        },
      }),
    });
    await requestPayload(
      hookData("/no/such/transcript.jsonl"),
      instantOf(new Date()),
      deps,
      undefined,
      EFFECTIVE_GLOBALS,
      hints,
      NO_CONFIG_FILE,
    );
    return { seeded };
  };

  test("today seeds the client's directory", async () => {
    const zai = await run({
      ...NO_HINTS,
      claudeConfigDir: "/home/u/.claude.zai",
    });
    expect(zai.seeded).toEqual(["/home/u/.claude.zai"]);
    expect((await run(NO_HINTS)).seeded).toEqual([undefined]);
  });
});

// brandon-menu-ia-q30.ge5: the facts behind the menu's `⎘ resume` and
// `↗ config` — the config file's path rides the payload exactly while the
// session renders from one, and the resume command carries the session's
// configuration directory from the client's hint.
describe("payloadOf — config file and resume command", () => {
  const build = (configPath: string | null, hints: typeof NO_HINTS) =>
    requestPayload(
      hookData("/no/such/transcript.jsonl"),
      instantOf(new Date()),
      depsWith(ABSENT, []),
      undefined,
      EFFECTIVE_GLOBALS,
      hints,
      { ...NO_CONFIG_FILE, configPath },
    );

  test("a config file's path is present; the bundled default's is absent", async () => {
    expect((await build("/c/config.json5", NO_HINTS)).configPath).toBe(
      "/c/config.json5",
    );
    expect("configPath" in (await build(null, NO_HINTS))).toBe(false);
  });

  test("the resume command resumes this session under its config dir", async () => {
    expect((await build(null, NO_HINTS)).resumeCommand).toBe(
      "cd /tmp && claude --resume test-session",
    );
    expect(
      (await build(null, { ...NO_HINTS, claudeConfigDir: "/c/.claude" }))
        .resumeCommand,
    ).toBe(
      "cd /tmp && CLAUDE_CONFIG_DIR=/c/.claude claude --resume test-session",
    );
  });

  test("a hook with no added_dirs resumes with none rather than failing", async () => {
    const { added_dirs: _, ...workspace } = hookData("/x").workspace;
    const payload = await requestPayload(
      { ...hookData("/no/such/transcript.jsonl"), workspace },
      instantOf(new Date()),
      depsWith(ABSENT, []),
      undefined,
      EFFECTIVE_GLOBALS,
      NO_HINTS,
      NO_CONFIG_FILE,
    );
    expect(payload.resumeCommand).toBe(
      "cd /tmp && claude --resume test-session",
    );
  });
});

// A request waits only for first answers. A value the daemon itself made
// stale (a click's move) may take as long as the program the click ran, so a
// request after it draws the loading cell at once rather than waiting out its
// deadline.
describe("what a request waits on", () => {
  test("a superseded lane is not waited on: the request after a click draws it pending at once", async () => {
    let current: Current<string> = {
      kind: "pending",
      why: "unread",
      landed: Promise.resolve().then(() => {
        current = ok("work");
      }),
    };
    const deps = depsWith(ABSENT, [], {
      tmuxService: { declare: () => ({ current: () => current }) },
    });
    const request = () =>
      requestPayload(
        hookData("/no/such/transcript.jsonl"),
        instantOf(new Date()),
        deps,
        undefined,
        EFFECTIVE_GLOBALS,
        {
          ...NO_HINTS,
          tmux: { socket: "/s", pane: "%7", server: 1, truecolor: null },
        },
        NO_CONFIG_FILE,
      );
    // The key's first read is waited on.
    expect((await request()).tmux).toEqual({ pane: "%7", session: "work" });
    // A click supersedes it with a read that never lands; the request draws at
    // once. Any lane stands in: the wait asks why a lane is pending, never
    // which lane it is, and the owners that supersede pin their own state
    // (keyed-source, managed-storage and run-action tests).
    current = {
      kind: "pending",
      why: "superseded",
      landed: new Promise(() => {}),
    };
    expect((await request()).tmux).toEqual({
      pane: "%7",
      session: pendingOf("superseded"),
    });
  });

  // Totality puts both in every first bar, and both are slow and external: a
  // scan of the transcript tree and a forge's network call. A first bar that
  // waited on either would be as slow as the slowest. The landings here never
  // resolve, so a request that awaited one would never return.
  test("a first bar awaits neither today's day sums nor the branch's PR: both draw pending and land on a later draw", async () => {
    const unanswered = {
      kind: "pending",
      why: "unread",
      landed: new Promise<void>(() => {}),
    } as const;
    const at = instantOf(new Date());
    let sums: Current<DaySums> = unanswered;
    let pullRequest: Current<PullRequest> = unanswered;
    const deps = depsWith(ABSENT, [], {
      gitProvider: {
        declare: () => ({
          current: () => ok(gitRead({ branch: "feature", pullRequest })),
        }),
      },
      usageStore: {
        ...fakeUsage({
          usage: async () => ABSENT,
        }),
        declareToday: () => ({ current: () => sums }),
      },
    });
    const draw = () =>
      requestPayload(
        hookData("/no/such/transcript.jsonl"),
        at,
        deps,
        undefined,
        EFFECTIVE_GLOBALS,
        NO_HINTS,
        NO_CONFIG_FILE,
      );

    const first = await draw();
    // Deferred, not unread: the frame draws them pending, and no request
    // owes the wait for them.
    expect(first.git).toMatchObject({
      branch: "feature",
      prNumber: pendingOf("deferred"),
    });
    expect(first.today).toEqual(pendingOf("deferred"));

    sums = ok(sumsOf(at, 1.5, 10));
    pullRequest = ok({
      number: 76,
      state: "open",
      url: "https://example.test/x/y/pull/76",
      head: "c0ffee",
    });
    const later = await draw();
    expect(later.git).toMatchObject({ branch: "feature", prNumber: 76 });
    expect(later.today).toMatchObject({ cost: 1.5 });
  });
});
