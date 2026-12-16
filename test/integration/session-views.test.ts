import { QUIET_OBSERVERS } from "../helpers/quiet-observers";
import { byteCountOf } from "../../src/daemon/foundations/memory-limit";
import { RefreshLedger } from "../../src/utils/refresh-ledger";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { manualDirectoryWatches } from "../../scripts/lib/draw-fixtures/directory-watches";
import { drawPayload } from "../../scripts/lib/draw-fixtures/draw-payload";
import { HOST } from "../../scripts/lib/host";
import { fixtureLauncher, meteredFixtureLauncher, locs, processLauncher } from "../helpers/host";
import { textOf } from "../../src/render/frame";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runInAction } from "mobx";
import {
  SOURCES_NOTHING,
  RenderCache,
  type SessionView,
} from "../../src/renderer/render-cache";
import type { ViewFacts } from "../../src/renderer-interface/request-context";
import { WatcherRegistry } from "../../src/daemon/cache/watchers";
import { SessionState } from "../../src/renderer/session-state";
import { instantOf, type Tick } from "../../src/utils/instant";
import type { EffectId } from "../../src/renderer-interface/interface";
import {
  describeWarning,
  frameWarnings,
} from "../../src/renderer/render-warnings";
import {
  PresentedFrames,
  type DrawSurface,
  type FrameCandidate,
} from "../../src/renderer/presented-frames";
import { ABSENT } from "../../src/utils/outcome";
import { viewFacts } from "../../scripts/lib/draw-fixtures/view-facts";
import { type Launcher } from "../../src/proc/launcher";
import { answerRepo } from "../helpers/repo-approval";
import { stateDir } from "../../src/daemon/paths";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { SourceRuns } from "../../src/daemon/source-runs";
import {
  collectedRuns,
  type CollectedRuns,
} from "../../scripts/lib/draw-fixtures/referenced-runs";
import { TEST_ENV, TEST_ENVIRONMENT } from "../helpers/session-environment";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { DiscoveringCache, originOf } from "../helpers/config-host";
import { messagesOf } from "../helpers/diagnostic-messages";
import { brokenOf } from "../helpers/discovered-load";
const S_A = sessionIdOf("s-a");
const S_COPY = sessionIdOf("s-copy");

// brandon-unfiled-3248.8ro6, step 2: each value lives where its scope says. A
// directory's store holds the sources no session value reaches; each session
// draws through a view of its own over it. Before, one store per directory was
// switched to each rendering session's values in turn, so a source keyed on a
// session value re-ran on every alternation between two sessions, and each saw
// whichever ran last.
//
// The host runs a view's `shell` and `file` sources from the runs its registry
// names. Here each view's runs are referenced for the view's life over one owner, as
// the collector references a session's, so views naming one digest share its run.

let dir: string;
let cleanups: Array<() => void>;
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ccb-views-")));
  // The configs these sessions draw are the directory's own.
  answerRepo(dir);
  cleanups = [() => fs.rmSync(dir, { recursive: true, force: true })];
});
afterEach(() => {
  for (const fn of cleanups.reverse()) fn();
});

// What references each view's runs, over the one owner the test's cache was made
// with.
let runFixture: {
  ledger: RefreshLedger;
  sourceRuns: SourceRuns;
  references: Map<SessionView, CollectedRuns>;
};
const runsOf = (view: SessionView): CollectedRuns => {
  let reference = runFixture.references.get(view);
  if (reference === undefined) {
    reference = collectedRuns(runFixture, view.registry, TEST_ENVIRONMENT);
    runFixture.references.set(view, reference);
  }
  return reference;
};

function makeCache(
  opts: {
    budgetBytes?: number;
    log?: (line: string) => void;
  } = {},
  launcher: Launcher = processLauncher,
) {
  const lines: string[] = [];
  const watchers = new WatcherRegistry({
    watchDirectory: manualDirectoryWatches().open,
    clock: systemTimekeeper,
    counters: {
      watchersOpened: 0,
      watchersClosed: 0,
      watchRefusals: 0,
      watchErrors: 0,
      dirWatchesOpened: 0,
      dirWatchesClosed: 0,
    },
    logger: () => {},
  });
  cleanups.push(() => watchers.closeAll());
  const cache = new DiscoveringCache(
    {
      region: SAMPLE_REGION,
      editRevision: () => null,
      clock: systemTimekeeper,
      stateDir: stateDir(HOST),
      locations: locs(),
      sessionState: new SessionState(),
      watchers,
      source: SOURCES_NOTHING,
      log: (_level, line) => {
        opts.log?.(line);
        lines.push(line);
      },
    },
    { observers: QUIET_OBSERVERS, budgetBytes: byteCountOf(opts.budgetBytes ?? 1024 * 1024 * 1024) },
  );
  cleanups.push(() => cache.close());
  const ledger = new RefreshLedger();
  const sourceRuns = new SourceRuns({
    ledger,
    watchers,
    launcher,
    clock: systemTimekeeper,
  });
  runFixture = { sourceRuns, ledger, references: new Map() };
  const reference = runFixture.references;
  cleanups.push(() => {
    for (const h of reference.values()) h.close();
    sourceRuns.close();
  });
  return { cache, lines };
}

// Each run of a shell appends a line naming it, so the file counts its runs.
const runs = (name: string): number => {
  const p = path.join(dir, `${name}.runs`);
  return fs.existsSync(p)
    ? fs.readFileSync(p, "utf8").split("\n").filter(Boolean).length
    : 0;
};
const counted = (name: string, out: string): string =>
  `echo run >> ${JSON.stringify(path.join(dir, `${name}.runs`))}; echo ${out}`;

// `edition` moves a literal no template reads, so configuring again with a
// new one is an edit a reload builds a state for: a reload of unchanged
// inputs keeps the state it serves.
function configure(cwd: string, edition = 0): void {
  const config = {
    variables: {
      edition: { kind: "literal", value: String(edition) },
      sid: { kind: "input", path: "session_id" },
      // Re-runs when the session it is keyed on changes.
      perSession: {
        kind: "shell",
        command: counted("perSession", "ps"),
        cache: { key: "{{ .sid }}" },
      },
      // Reads no session value: one per directory.
      perDirectory: {
        kind: "shell",
        command: counted("perDirectory", "pd"),
        cache: { ttl: "1h" },
      },
    },
    segments: {
      who: { template: "who={{ .sid }} {{ .perSession }} {{ .perDirectory }}" },
    },
    root: { h: ["who"] },
  };
  fs.writeFileSync(
    path.join(cwd, ".cc-candybar.json5"),
    JSON.stringify(config),
  );
  answerRepo(cwd);
}

const drawViewFrame = (
  view: SessionView,
  sid: string = view.sessionId,
  at = new Date(),
) =>
  drawPayload(
    view.state.config,
    view.state.compiled,
    view.store,
    view.registry,
    { session_id: sid, workspace: { project_dir: dir } },
    instantOf(at),
    {
      endcaps: "plain",
      colorCompatibility: "none",
      wrap: true,
      padding: 1,
      width: 300,
    },
    undefined,
    runsOf(view).readings,
  );

const drawn = (view: SessionView, sid?: string, at?: Date) =>
  textOf(drawViewFrame(view, sid, at).frame);

// One render of session `sid` from `cwd`, as the daemon draws one: through the
// session's view, referenced for the render. The first draw owes the runs its view
// names, which settle, and the draw that answers reads them.
async function render(
  cache: RenderCache,
  sid: string,
  cwd = dir,
  at = new Date(),
): Promise<{ text: string; view: SessionView }> {
  using reference = cache.referenceSession(
    originOf(cwd, cwd, undefined),
    viewFacts(cwd, sid),
  );
  drawn(reference.view, sid, at);
  expect(
    await runsOf(reference.view).settled(AbortSignal.timeout(5000)),
  ).toEqual([]);
  return { text: drawn(reference.view, sid, at), view: reference.view };
}

test("two sessions alternating on one directory each keep their own values", async () => {
  configure(dir);
  const { cache } = makeCache();
  const a = await render(cache, "s-a");
  const b = await render(cache, "s-b");
  expect(a.text).toContain("who=s-a");
  expect(b.text).toContain("who=s-b");
  // One view per session, over the one entry.
  expect(a.view).not.toBe(b.view);
  expect(a.view.state).toBe(b.view.state);
  expect(cache.stats).toMatchObject({ size: 1, views: 2 });
  const settledRuns = runs("perSession");

  for (let i = 0; i < 4; i++) {
    expect((await render(cache, "s-a")).text).toContain("who=s-a");
    expect((await render(cache, "s-b")).text).toContain("who=s-b");
  }
  // Alternating re-runs nothing: each session's key is its own, and never
  // moved by the other's render.
  expect(runs("perSession")).toBe(settledRuns);
  // A source no session value reaches is one digest, run once for every
  // session rendering there.
  expect(runs("perDirectory")).toBe(1);
});

test("a session's render from another directory replaces its view", async () => {
  configure(dir);
  const other = path.join(dir, "sub");
  fs.mkdirSync(other);
  configure(other);
  const { cache, lines } = makeCache();
  const first = await render(cache, "s-a");
  const moved = await render(cache, "s-a", other);
  expect(moved.view).not.toBe(first.view);
  expect(cache.stats).toMatchObject({ size: 2, views: 1 });
  expect(lines).toContainEqual(
    expect.stringMatching(/^session view closed sid="s-a" reason=moved /),
  );
  // The other session's view is untouched by the move.
  const b = await render(cache, "s-b");
  expect(cache.stats.views).toBe(2);
  expect(b.view.state).toBe(first.view.state);
});

test("a reload opens each of the entry's views anew on the new state, and retires the old", async () => {
  configure(dir);
  const { cache, lines } = makeCache();
  const before = await render(cache, "s-a");
  configure(dir, 1);
  cache.configs.again();
  // The successor is open before any render, so the next frame draws a view
  // (brandon-unfiled-3248.8ro6, 4a).
  expect(cache.stats.views).toBe(1);
  expect(cache.latestView()?.state).not.toBe(before.view.state);
  expect(lines).toContainEqual(
    expect.stringMatching(/^session view closed sid="s-a" reason=reload /),
  );
  const after = await render(cache, "s-a");
  expect(after.view.state).not.toBe(before.view.state);
  expect(after.text).toContain("who=s-a");
});

test("a session the host retired has its view closed, and its next render opens it again", async () => {
  configure(dir);
  const { cache, lines } = makeCache();
  await render(cache, "s-a");
  await render(cache, "s-b");
  cache.retireSession(S_A);
  expect(cache.stats.views).toBe(1);
  expect(lines).toContainEqual(
    expect.stringMatching(/^session view closed sid="s-a" reason=idle /),
  );
  expect((await render(cache, "s-a")).text).toContain("who=s-a");
  expect(cache.stats.views).toBe(2);
});

// [LAW:no-ambient-temporal-coupling] MobX holds a reaction created inside a
// batch until the batch ends: a kept view takes the request it is given
// before it is handed back.
test("a kept view draws by each request referenceSession is given, inside a batch too", () => {
  configure(dir);
  const { cache } = makeCache();
  const first = viewFacts(dir, "s-a");
  cache
    .referenceSession(originOf(dir, dir, undefined), first)
    [Symbol.dispose]();
  const next = viewFacts(dir, "s-a");
  runInAction(() => {
    using reference = cache.referenceSession(
      originOf(dir, dir, undefined),
      next,
    );
    expect(reference.view.facts()).toBe(next);
  });
});

test("a view referenced by a render in flight is disposed only when the render returns", async () => {
  configure(dir);
  const { cache, lines } = makeCache();
  const reference = cache.referenceSession(
    originOf(dir, dir, undefined),
    viewFacts(dir, "s-a"),
  );
  configure(dir, 1);
  cache.configs.again();
  expect(cache.stats).toMatchObject({ views: 1, retiredViews: 1 });
  // Retired, not disposed: the render still draws through it, and what its
  // sources answer is its own session's.
  expect(lines.some((l) => l.startsWith("session view closed"))).toBe(false);
  drawn(reference.view);
  expect(
    await runsOf(reference.view).settled(AbortSignal.timeout(5000)),
  ).toEqual([]);
  expect(drawn(reference.view)).toContain("who=s-a");
  reference[Symbol.dispose]();
  expect(cache.stats.retiredViews).toBe(0);
  expect(lines).toContainEqual(
    expect.stringMatching(
      /^session view closed sid="s-a" reason=reload .* references=1 /,
    ),
  );
});

// [LAW:no-ambient-temporal-coupling] The instant is the draw's, and a
// directory is never drawn: a key over it could only be answered by whichever
// session's draw last touched the directory, so it is refused at load.
test("a source keyed on the instant is refused at load, naming the period that re-runs it", () => {
  fs.writeFileSync(
    path.join(dir, ".cc-candybar.json5"),
    JSON.stringify({
      variables: {
        clocked: {
          kind: "shell",
          command: counted("clocked", "c"),
          cache: { key: '{{ now | date "15:04" }}' },
        },
      },
      segments: { s: { template: "{{ .clocked }}" } },
      root: { h: ["s"] },
    }),
  );
  const { cache } = makeCache();
  const entry = cache.getOrCreate(originOf(dir, dir, undefined));
  expect(brokenOf(entry.state)).toContain('cache.key calls "now"');
  expect(brokenOf(entry.state)).toContain('cache: { ttl: "<duration>" }');
});

// A key over the depth reads a session's setting, which only its view holds:
// the source is each view's own, floored at the depth that view draws at. Two
// views drawing at one depth hash one key value, so they reference one digest and
// share its one run (source-runs.ts).
test("a source keyed on the drawn depth is each view's own, and one run where their depths agree", async () => {
  fs.writeFileSync(
    path.join(dir, ".cc-candybar.json5"),
    JSON.stringify({
      variables: {
        inked: {
          kind: "shell",
          command: counted("inked", "i"),
          cache: { key: '{{ readableOn "#777777" "#000000" 4.5 }}' },
        },
      },
      segments: { s: { template: "{{ .inked }}" } },
      root: { h: ["s"] },
    }),
  );
  const { cache } = makeCache();
  const a = await render(cache, "s-a");
  const afterA = runs("inked");
  const b = await render(cache, "s-b");
  expect(a.view.state.registry.variableStore.has("inked")).toBe(false);
  expect(drawn(a.view)).toContain(" i ");
  expect(drawn(b.view)).toContain(" i ");
  expect(runs("inked")).toBe(afterA);
});

test("debug introspection samples the most recently rendered session's view", async () => {
  configure(dir);
  const { cache } = makeCache();
  await render(cache, "s-a");
  await render(cache, "s-b");
  await render(cache, "s-a");
  expect(cache.latestView()?.sessionId).toBe("s-a");
});

test("a move whose new view fails to open still retires the view it replaces", () => {
  configure(dir);
  const other = path.join(dir, "sub");
  fs.mkdirSync(other);
  configure(other);
  let opens = 0;
  const { cache, lines } = makeCache({
    log: (line) => {
      if (line.startsWith("session view opened") && ++opens === 2)
        throw new Error("log boom");
    },
  });
  cache
    .referenceSession(originOf(dir, dir, undefined), viewFacts(dir, "s-a"))
    [Symbol.dispose]();
  expect(() =>
    cache.referenceSession(
      originOf(other, other, undefined),
      viewFacts(other, "s-a"),
    ),
  ).toThrow("log boom");
  expect(lines).toContainEqual(
    expect.stringMatching(/^session view closed sid="s-a" reason=moved /),
  );
  expect(cache.stats.retiredViews).toBe(0);
});

test("a view that fails to open releases the state reference it was opened under", () => {
  configure(dir);
  let boom = true;
  const { cache } = makeCache({
    log: (line) => {
      if (boom && line.startsWith("session view opened")) {
        boom = false;
        throw new Error("log boom");
      }
    },
  });
  expect(() =>
    cache.referenceSession(
      originOf(dir, dir, undefined),
      viewFacts(dir, "s-a"),
    ),
  ).toThrow("log boom");
  // Retired by the reload and referenced by nothing, the state is reclaimed now.
  configure(dir, 1);
  cache.configs.again();
  expect(cache.stats.retired).toBe(0);
});

test("views the served entry alone carries past the budget are said, not hidden", async () => {
  configure(dir);
  const { cache, lines } = makeCache({ budgetBytes: 1 });
  await render(cache, "s-a");
  expect(lines).toContainEqual(
    expect.stringMatching(/^render-cache over budget entries=1 views=1 /),
  );
});

// A config load declares the session values into a view no session draws, to
// find what cannot declare. Every `shell` source is a view's, and a load holds
// no run, so it starts none of them: counted at the spawn, since the probe's
// teardown aborts a shell it started before the shell can leave a trace of its
// own.
test("a config load starts no view's source, and still names a session value that cannot declare", async () => {
  const shell = (name: string, cache: object) => ({
    kind: "shell",
    command: counted(name, name),
    cache,
  });
  fs.writeFileSync(
    path.join(dir, ".cc-candybar.json5"),
    JSON.stringify({
      variables: {
        sid: { kind: "input", path: "session_id" },
        mode: { kind: "state", key: "mode", default: "a" },
        byInput: shell("byInput", { key: "{{ .sid }}" }),
        byState: shell("byState", { key: "{{ .mode }}" }),
        afterState: shell("afterState", { depends_on: ["mode"] }),
        byDepth: shell("byDepth", {
          key: '{{ readableOn "#777777" "#000000" 4.5 }}',
        }),
        perDirectory: shell("perDirectory", { ttl: "1h" }),
        unclosed: { kind: "template", template: "{{ .sid " },
      },
      segments: {
        s: {
          template:
            "{{ .byInput }} {{ .byState }} {{ .afterState }} {{ .byDepth }} {{ .perDirectory }}",
        },
      },
      root: { h: ["s"] },
    }),
  );
  let shells = 0;
  const launcher = meteredFixtureLauncher({
    inherited: process.env,
    stats: {
      onStart: (c) => {
        if (c === "user-shell") shells++;
      },
      onEnd: () => {},
      onRefused: () => {},
      onDrainOpen: () => {},
      onDrainClose: () => {},
      onDrainRead: () => {},
      onPipeError: () => {},
    },
  });
  const { cache } = makeCache({}, launcher);

  const entry = cache.getOrCreate(originOf(dir, dir, undefined));
  expect(entry.lastError).toBeNull();
  // The one value that cannot declare, and no view source faulted for want of
  // a session.
  expect(messagesOf(entry.lastWarnings)).toEqual([
    'Variable "unclosed": unclosed action',
  ]);
  expect(shells).toBe(0);

  // A session asks for each of them, and a render settles what it started.
  await render(cache, "s-a");
  for (const name of [
    "byInput",
    "byState",
    "afterState",
    "byDepth",
    "perDirectory",
  ]) {
    expect([name, runs(name)]).toEqual([name, 1]);
  }
  expect(shells).toBe(5);
});

function copyCandidate(
  cache: RenderCache,
  view: SessionView,
  by: DrawSurface,
  text: string,
): FrameCandidate {
  const drawn = drawViewFrame(view, view.sessionId);
  return {
    session: view.sessionId,
    by,
    target: view.presentationTargets[by],
    frame: {
      rows: drawn.frame.rows,
      layout: { record: drawn.memory.record, segments: drawn.segments },
      motion: drawn.memory.motion,
      diagnostics: frameWarnings([], []),
      copies: new Map([["7", text]]),
      menu: { shown: false, tick: 0 as Tick, timeoutS: 30 },
      config: cache.presentations.configOf(view.state.config),
    },
  };
}

test("a copy click reads the frame its own renderer last delivered, not another's", async () => {
  configure(dir);
  const { cache } = makeCache();
  const { view } = await render(cache, "s-copy");
  // One key, two surfaces whose frames list it with different text: the
  // statusline's answer from before a fix, the feed's from after.
  cache.acceptFrame(
    1 as EffectId,
    copyCandidate(cache, view, "request", "before the fix"),
  );
  cache.acceptFrame(
    2 as EffectId,
    copyCandidate(cache, view, "feed", "after the fix"),
  );
  expect(cache.drawnCopy(S_COPY, "request", "7")).toBe("before the fix");
  expect(cache.drawnCopy(S_COPY, "feed", "7")).toBe("after the fix");
  expect(cache.drawnCopy(S_COPY, "request", "8")).toBeUndefined();
  // A feed that stops drawing takes its list with it.
  cache.stopDrawing(S_COPY, "feed");
  expect(cache.drawnCopy(S_COPY, "feed", "7")).toBeUndefined();
  expect(cache.drawnCopy(S_COPY, "request", "7")).toBe("before the fix");
});

test("the segment inspector reads the newest delivered layout still in the view", async () => {
  configure(dir);
  const { cache } = makeCache();
  const { view } = await render(cache, "s-copy");
  const request = copyCandidate(cache, view, "request", "request");
  const feed = copyCandidate(cache, view, "feed", "feed");
  const inspected = () =>
    cache.presentations.latestLayout(view.sessionId, view.presentationTargets);

  cache.acceptFrame(2 as EffectId, feed);
  cache.acceptFrame(1 as EffectId, request);
  expect(inspected()).toBe(feed.frame.layout);
  cache.stopDrawing(view.sessionId, "feed");
  expect(inspected()).toBe(request.frame.layout);
});

test("a frame on screen stays copyable across a reload's successor view, and goes when the session closes", async () => {
  configure(dir);
  const { cache } = makeCache();
  const { view } = await render(cache, "s-copy");
  const message = copyCandidate(cache, view, "request", "the message");
  const warning = describeWarning({
    kind: "segment",
    placement: "row",
    message: "the warning",
  });
  const delivered = {
    ...message,
    frame: { ...message.frame, diagnostics: frameWarnings([warning], []) },
  };
  const delayed = copyCandidate(
    cache,
    view,
    "request",
    "late from the retired view",
  );
  cache.acceptFrame(1 as EffectId, delivered);
  const outgoing = copyCandidate(cache, view, "feed", "still on screen");
  cache.acceptFrame(3 as EffectId, outgoing);
  configure(dir, 1);
  cache.configs.again();
  expect(cache.acceptFrame(2 as EffectId, delayed)).toBeNull();
  expect(cache.presentations.diagnostics(S_COPY, "request")).toBe(
    delivered.frame.diagnostics,
  );
  expect(
    cache.presentations.layout(S_COPY, "request", delivered.target),
  ).toBeUndefined();
  expect(cache.presentations.displayed(S_COPY, "request")).toBe(delivered.frame.rows);
  const painted = [{kind: "bar" as const, runs: [{text:"painted"}]}];
  cache.presentations.acceptPaint(S_COPY, 3, 4, painted);
  expect(cache.presentations.displayed(S_COPY, "feed")).toBe(painted);
  expect(cache.drawnCopy(S_COPY, "request", "7")).toBe("the message");
  // The host retires the session: its view closes, and its frames.
  cache.retireSession(S_COPY);
  cache.presentations.acceptPaint(S_COPY, 3, 5, painted);
  expect(cache.presentations.displayed(S_COPY, "feed")).toBeUndefined();
  expect(cache.presentations.displayed(S_COPY, "request")).toBeUndefined();
  expect(cache.stats.views).toBe(0);
  expect(cache.drawnCopy(S_COPY, "request", "7")).toBeUndefined();
  // A session with no view keeps nothing it delivers.
  expect(cache.acceptFrame(3 as EffectId, delivered)).toBeNull();
  expect(cache.drawnCopy(S_COPY, "request", "7")).toBeUndefined();
});

test("the bounded presentation owner evicts a session as one record", async () => {
  configure(dir);
  const { cache } = makeCache();
  const { view: a } = await render(cache, "s-a");
  const { view: b } = await render(cache, "s-b");
  const evicted: string[] = [];
  const frames = new PresentedFrames((session) => evicted.push(session), 1);
  const request = copyCandidate(cache, a, "request", "request copy");
  const feed = copyCandidate(cache, a, "feed", "feed copy");
  const next = copyCandidate(cache, b, "request", "next");
  frames.accept(1 as EffectId, request);
  frames.accept(2 as EffectId, feed);
  expect(frames.diagnostics(a.sessionId, "feed")?.warnings).toEqual([]);
  frames.accept(3 as EffectId, next);
  expect(evicted).toEqual([a.sessionId]);
  expect(frames.diagnostics(a.sessionId, "request")).toBeUndefined();
  expect(frames.diagnostics(a.sessionId, "feed")).toBeUndefined();
  expect(frames.copy(a.sessionId, "feed", "7")).toBeUndefined();
  expect(frames.layout(a.sessionId, "request", request.target)).toBeUndefined();
  expect(frames.stats().effects.sessions).toBe(1);
});

test("menu expiry and an actual click outlive unmatched draws", async () => {
  configure(dir);
  const { cache } = makeCache();
  const { view } = await render(cache, "s-copy");
  const base = copyCandidate(cache, view, "request", "menu");
  const observed = (tick: number) => ({
    ...base,
    frame: {
      ...base.frame,
      menu: { shown: true, tick: tick as Tick, timeoutS: 10 },
    },
  });
  cache.acceptFrame(1 as EffectId, observed(1));
  const menu = cache.presentations.menuIdle;
  menu.clicked(view.sessionId, 5 as Tick);
  cache.acceptFrame(2 as EffectId, observed(3));
  expect(menu.next()).toBe(15);
  expect(menu.due(15 as Tick)).toEqual([
    { session: view.sessionId, idle: { idleS: 10, timeoutS: 10 } },
  ]);
  cache.acceptFrame(3 as EffectId, observed(14));
  expect(menu.next()).toBeNull();
  cache.acceptFrame(4 as EffectId, observed(16));
  expect(menu.next()).toBe(26);
});
