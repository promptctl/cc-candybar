import { TABS } from "../../src/config/menu-places";
import { debugSampleLabel } from "../../src/config/about-labels";
import { ABOUT_GLYPH as ABOUT_BUTTON, DEBUG_CLOSED_GLYPH } from "../../src/config/glyph-library";
import type { DebugSamples } from "../../src/config/debug-segments";
import { DISCLOSURE_OPEN, DISCLOSURE_CLOSED } from "../../src/config/disclosure";
import { ANIMATION_KEY, DEBUG_KEY, PREVIEW_SEGMENTS, PREVIEW_MULTIPLIER } from "../../src/config/reserved-names";
import { QUIET_OBSERVERS } from "../helpers/quiet-observers";
import { withoutCheckout } from "../helpers/working-directory";
import { wholeBar } from "../../src/config/view-level";
import { byteCountOf } from "../../src/daemon/foundations/memory-limit";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { manualDirectoryWatches } from "../../scripts/lib/draw-fixtures/directory-watches";
import { drawPayload } from "../../scripts/lib/draw-fixtures/draw-payload";
import { HOST } from "../../scripts/lib/host";
import { locs } from "../helpers/host";
import { unscriptedRuns } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { textOf } from "../../src/render/frame";
import type { Frame } from "../../src/render/frame";
import { linksOf } from "../../src/click/read";
import { retainerPathsFrom } from "../helpers/retainer-path";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { heapUsed } from "../helpers/gc";
import {
  COMPILE_BYTES,
  SOURCES_NOTHING,
  ENTRY_BYTES,
  LOAD_BYTES,
  openView,
  RenderCache,
  VIEW_BYTES,
  type SessionView,
} from "../../src/renderer/render-cache";
import { WatcherRegistry } from "../../src/daemon/cache/watchers";
import { SessionState } from "../../src/renderer/session-state";
import {
  compileDslConfig,
  compileInputOf,
  declareDslVariables,
  EVERY_SCOPE,
  type CompiledConfig,
} from "../../src/dsl/render";
import type { ValidatedConfig } from "../../src/config/dsl-types";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { SourceRegistry } from "../../src/var-system/sources";
import { VariableStore } from "../../src/var-system/store";
import { instantOf } from "../../src/utils/instant";
import { effectsOf, menuTriggerOf, CLICK_VERBS } from "../helpers/click";
import { clickVerb, recordRender, testVerbContext } from "../helpers/click";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { parseEffects, VERB_DISPATCH } from "../../src/click/wire";
import { discoveryNow, linkClick } from "../helpers/click";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { viewFacts } from "../../scripts/lib/draw-fixtures/view-facts";
import { LEVEL_KEY } from "../../src/config/view-level";
import { ASKER_GROUPS, askerOf } from "../helpers/level-groups";
import { handedIn } from "../helpers/stored-state";
import { stateDir } from "../../src/daemon/paths";
import { configHost, originOf } from "../helpers/config-host";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { SourceRuns } from "../../src/daemon/source-runs";
import { brokenOf } from "../helpers/discovered-load";

// brandon-unfiled-3248.8yp: the render cache held one 9.3 MB state per
// directory a session rendered from, and released one only past 256 of them,
// so the daemon's 512 MB RSS backstop tripped several times a day. A compile is
// now one per config, shared by every entry whose config compiles alike, and
// the cache evicts by bytes out of the daemon's one budget.

let dir: string;
let cleanups: Array<() => void>;
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ccb-share-")));
  cleanups = [() => fs.rmSync(dir, { recursive: true, force: true })];
});
afterEach(() => {
  for (const fn of cleanups.reverse()) fn();
});

function makeCache(budgetBytes: number, maxEntries?: number) {
  const lines: string[] = [];
  const counters = {
    watchersOpened: 0,
    watchersClosed: 0,
    watchRefusals: 0,
    watchErrors: 0,
    dirWatchesOpened: 0,
    dirWatchesClosed: 0,
  };
  const watchers = new WatcherRegistry({
    watchDirectory: manualDirectoryWatches().open,
    clock: systemTimekeeper,
    counters,
    logger: () => {},
  });
  cleanups.push(() => watchers.closeAll());
  const sessionState = new SessionState();
  const cache = new RenderCache(
    {
      region: SAMPLE_REGION,
      editRevision: () => null,
      clock: systemTimekeeper,
      locations: locs(),
      sessionState,
      source: SOURCES_NOTHING,
      log: (_level, line) => lines.push(line),
    },
    { observers: QUIET_OBSERVERS, budgetBytes: byteCountOf(budgetBytes), maxEntries },
  );
  // Run first (cleanups run in reverse): every state the cache serves is torn
  // down before the watchers and git close under it.
  cleanups.push(() => cache.close());
  const configs = configHost(cache, {
    locations: locs(),
    stateDir: stateDir(HOST),
    watchers,
  });
  cleanups.push(() => configs.close());
  return {
    cache,
    originAt: configs.at,
    configs,
    lines,
    sessionState,
    watchers,
    counters,
  };
}

function file(rel: string, text: string): string {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
  return p;
}

// A session's frame, drawn through its view as the daemon draws one.
const drawn = (view: SessionView): string => textOf(drawnBytes(view));

const drawnBytes = (view: SessionView): Frame =>
  drawPayload(
    view.state.config,
    view.program.compiled,
    view.store,
    view.registry,
    { session_id: view.sessionId, project_dir: dir },
    instantOf(new Date()),
    {
      endcaps: "powerline",
      colorCompatibility: "truecolor",
      wrap: true,
      padding: 1,
      width: 200,
    },
  ).frame;

// A frame of `state` through a view of its own, disposed after.
const render = (
  state: ReturnType<RenderCache["getOrCreate"]>["state"],
): Frame => {
  const view = openView(state, viewFacts(dir, "s"), {
    source: SOURCES_NOTHING,
    changed: () => {},
    log: () => {},
    // Every state drawn here is an entry's whole bar: no view is held.
    whole: () => ({
      config: wholeBar(state.config),
      authoredRoots: state.authoredRoots,
    }),
  });
  try {
    return drawnBytes(view);
  } finally {
    view.dispose();
  }
};

// A store whose own name a heap snapshot can find it by, since a plain
// VariableStore is also what every other case in the process draws from.
class ProbeStore extends VariableStore {}

// Draw one frame of `compiled` from a store and registry of its own, as a
// render-cache entry would. The caller can hold that store independently
// of the compile after the registry is disposed.
const drawAlone = (
  config: ValidatedConfig,
  compiled: CompiledConfig,
): ProbeStore => {
  const store = new ProbeStore(systemTimekeeper);
  const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: new SessionState() });
  declareDslVariables(config, registry, withoutCheckout(dir), EVERY_SCOPE);
  drawPayload(
    config,
    compiled,
    store,
    registry,
    { session_id: "s", project_dir: dir },
    instantOf(new Date()),
    {
      endcaps: "powerline",
      colorCompatibility: "truecolor",
      wrap: true,
      padding: 1,
      width: 200,
    },
  );
  registry.dispose();
  return store;
};

// Where `state`'s carousel's ▶ lands, clicked as the daemon lands it for a
// session whose key is unset. Over two options that is the one the ring is not
// centred on, so it shows which variable the ring read back.
const nextOf = (
  state: ReturnType<RenderCache["getOrCreate"]>["state"],
): string | undefined => {
  const url = linksOf(render(state)).find((l) => l.text === "▶")!.url;
  const session = sessionIdOf(effectsOf(url)[0]!.args[0]!);
  const sessionState = new SessionState();
  recordRender(sessionState, session, dir);
  const { verb, value } = linkClick(url);
  clickVerb(
    verb,
    value,
    testVerbContext(sessionState, undefined, state.config),
  );
  return sessionState.get(session, "k") ?? undefined;
};

// One action over session key `k`, and a carousel centred on what reads it
// back; `reader` names the state variable over `k`, `value` its default.
const carouselConfig = (reader: string, value: string): string =>
  JSON.stringify({
    variables: { [reader]: { kind: "state", key: "k", default: value } },
    actions: {
      pick: { set: "k", from: ["alpha", "beta"] },
      list: { copy: "x" },
    },
    segments: { ring: { template: '{{ carousel "pick" "list" "k" }}' } },
    root: { h: ["ring"] },
  });

describe("entries share a compile exactly when their configs compile alike", () => {
  test("one config in many directories: one load and one compile, a further entry costs ENTRY_BYTES", () => {
    const { cache, originAt, lines } = makeCache(64 * COMPILE_BYTES);
    const cfg = file("config.json5", carouselConfig("mode", "alpha"));
    const states = ["a", "b", "c"].map((d) => {
      const cwd = path.join(dir, d);
      fs.mkdirSync(cwd);
      return cache.getOrCreate(originAt(cwd, cwd, cfg)).state;
    });
    expect(new Set(states.map((s) => s.compiled)).size).toBe(1);
    expect(cache.stats).toMatchObject({
      size: 3,
      compiles: 1,
      loads: 1,
      accountedBytes: 3 * ENTRY_BYTES + LOAD_BYTES + COMPILE_BYTES,
    });
    // [LAW:verifiable-goals] The cache says what it built and what it shared.
    expect(
      lines.filter((l) => l.startsWith("render-cache compile built ")),
    ).toHaveLength(1);
    const made = lines.filter((l) => l.startsWith("render-cache entry "));
    expect(made).toHaveLength(3);
    expect(made[2]).toMatch(/ entries=3 compiles=1 accounted=\d+\/\d+MB$/);
    for (const s of states) expect(nextOf(s)).toBe("beta");
  });

  // An edit to a config many directories render from reloads every one of
  // their entries. The first reload builds the edited config's compile; the
  // rest take it from the table, so the edit costs one compile, not one per
  // entry.
  test("a changed config reloaded across its entries builds one compile", () => {
    const { cache, originAt, configs, lines } = makeCache(64 * COMPILE_BYTES);
    const cfg = file("config.json5", carouselConfig("mode", "alpha"));
    const dirs = ["a", "b", "c"].map((d) => path.join(dir, d));
    for (const d of dirs) {
      fs.mkdirSync(d);
      cache.getOrCreate(originAt(d, d, cfg));
    }
    const built = () =>
      lines.filter((l) => l.startsWith("render-cache compile built ")).length;
    expect(built()).toBe(1);
    fs.writeFileSync(cfg, carouselConfig("other", "beta"));
    configs.again();
    expect(built()).toBe(2);
    const states = dirs.map(
      (d) => cache.getOrCreate(originAt(d, d, cfg)).state,
    );
    expect(new Set(states.map((s) => s.compiled)).size).toBe(1);
    expect(cache.stats).toMatchObject({ size: 3, compiles: 1 });
    for (const s of states) expect(nextOf(s)).toBe("alpha");
  });

  // A comment or whitespace edit moves the digest of the files without moving
  // what they load to. The first entry to reload resolves the edited files;
  // every other entry reaches the load their states already carry, and every
  // state is kept.
  test("an edit that loads alike resolves once across its entries and keeps every state", () => {
    const { cache, originAt, configs, lines } = makeCache(64 * COMPILE_BYTES);
    const text = carouselConfig("mode", "alpha");
    const cfg = file("config.json5", text);
    const dirs = ["a", "b", "c"].map((d) => path.join(dir, d));
    const before = dirs.map((d) => {
      fs.mkdirSync(d);
      return cache.getOrCreate(originAt(d, d, cfg)).state;
    });
    const resolves = () =>
      lines.filter((l) => l.startsWith("render-cache load "));
    expect(resolves()).toHaveLength(1);
    fs.writeFileSync(cfg, `// a note\n${text}`);
    configs.again();
    const after = dirs.map((d) => cache.getOrCreate(originAt(d, d, cfg)).state);
    expect(after).toEqual(before);
    expect(resolves()).toHaveLength(2);
    expect(resolves()[1]).toMatch(/ shared=Y /);
    // A directory first drawn after the edit is built from the same load.
    const later = path.join(dir, "d");
    fs.mkdirSync(later);
    expect(cache.getOrCreate(originAt(later, later, cfg)).state.load).toBe(
      before[0]!.load,
    );
    expect(cache.stats).toMatchObject({ size: 4, compiles: 1, loads: 1 });
  });

  // A broken file is left out alike in every directory, so a restart with
  // many sessions open over it resolves it once, not once per directory.
  test("a chain with a broken file is resolved once across its entries", () => {
    const { cache, originAt, lines } = makeCache(64 * COMPILE_BYTES);
    const broken = file(
      "broken.json5",
      `{ variables: { x: { kind: "bogus" } } }`,
    );
    const entries = ["a", "b", "c"].map((d) => {
      const cwd = path.join(dir, d);
      fs.mkdirSync(cwd);
      return cache.getOrCreate(originAt(cwd, cwd, broken));
    });
    for (const e of entries) {
      expect(e.lastError).toBeNull();
      expect(brokenOf(e.state)).toContain(broken);
      expect(e.state.load).toBe(entries[0]!.state.load);
    }
    expect(cache.stats).toMatchObject({ loads: 1 });
  });

  // [LAW:types-are-the-program] The one per-entry fact a compile reads is
  // which variable reads a session key back. Two configs differing only there
  // must not share: the second's carousel would read a variable its store
  // never declared.
  test("configs differing only in which variable reads a key back get two compiles", () => {
    const { cache, originAt, sessionState } = makeCache(64 * COMPILE_BYTES);
    const one = file("one.json5", carouselConfig("mode", "alpha"));
    const two = file("two.json5", carouselConfig("other", "beta"));
    const a = cache.getOrCreate(originAt(dir, dir, one)).state;
    const b = cache.getOrCreate(originAt(dir, dir, two)).state;
    expect(a.compiled).not.toBe(b.compiled);
    expect(cache.stats.compiles).toBe(2);
    expect(nextOf(a)).toBe("beta");
    expect(nextOf(b)).toBe("alpha");
  });
});

// An action table that cannot gate is refused by the load itself, so the
// refused config never reaches a compile and leaves none behind.
test("a config whose actions conflict leaves no compile behind", () => {
  const { cache, originAt, sessionState } = makeCache(64 * COMPILE_BYTES);
  const clash = file(
    "clash.json5",
    `{ actions: { step: { set: "k", min: 0, max: 3, by: 1 }, flip: { set: "k", cycle: ["x", "y"] } } }`,
  );
  const entry = cache.getOrCreate(originAt(dir, dir, clash));
  expect(brokenOf(entry.state)).toMatch(/key "k" is an integer spec/);
  // The entry draws the bundled default: its load and compile are the only
  // ones held, since the refused config never loaded.
  expect(cache.stats).toMatchObject({ size: 1, compiles: 1, loads: 1 });
});

describe("the cache is bounded by bytes", () => {
  test("past the budget the least recently used entry leaves, never the newest", () => {
    const { cache, originAt, lines } = makeCache(
      2 * ENTRY_BYTES + LOAD_BYTES + COMPILE_BYTES,
    );
    const cfg = file("config.json5", carouselConfig("mode", "alpha"));
    const at = (d: string) =>
      cache.getOrCreate(originAt(path.join(dir, d), path.join(dir, d), cfg));
    const [, b, c] = ["a", "b", "c"].map((d) => at(d).state);
    expect(cache.stats).toMatchObject({ size: 2, compiles: 1 });
    expect(cache.stats.accountedBytes).toBeLessThanOrEqual(
      cache.stats.budgetBytes,
    );
    expect(
      lines.filter((l) => l.startsWith("config disposed reason=evict")),
    ).toHaveLength(1);
    // `b` and `c` are still served; `a` left, so asking for it builds it again.
    const built = () =>
      lines.filter((l) => l.startsWith("render-cache entry ")).length;
    expect(at("c").state).toBe(c);
    expect(at("b").state).toBe(b);
    expect(built()).toBe(3);
    at("a");
    expect(built()).toBe(4);
  });

  // Every entry holds watchers and timers the byte budget does not see; the
  // count ceiling bounds them however high the RSS limit is raised.
  test("past the count ceiling the least recently used entry leaves, whatever the bytes", () => {
    const { cache, originAt, lines } = makeCache(64 * COMPILE_BYTES, 2);
    const cfg = file("config.json5", carouselConfig("mode", "alpha"));
    const at = (d: string) =>
      cache.getOrCreate(originAt(path.join(dir, d), path.join(dir, d), cfg));
    const [, b, c] = ["a", "b", "c"].map((d) => at(d).state);
    expect(cache.stats.size).toBe(2);
    expect(cache.stats.accountedBytes).toBeLessThan(cache.stats.budgetBytes);
    expect(
      lines.filter((l) => l.startsWith("config disposed reason=evict")),
    ).toHaveLength(1);
    expect(at("b").state).toBe(b);
    expect(at("c").state).toBe(c);
  });

  test("a budget no entry fits still serves the newest", () => {
    const { cache, originAt } = makeCache(0);
    const cfg = file("config.json5", carouselConfig("mode", "alpha"));
    const state = cache.getOrCreate(originAt(dir, dir, cfg)).state;
    expect(cache.stats.size).toBe(1);
    expect(nextOf(state)).toBe("beta");
  });

  // [LAW:single-enforcer] The budget is held after every change to what the
  // map serves: a reload can move an entry onto a compile no other entry
  // carries, which charges a compile as surely as a new entry does.
  test("a reload onto a compile of its own is held to the budget", () => {
    const { cache, originAt, configs, lines } = makeCache(
      2 * (ENTRY_BYTES + LOAD_BYTES) + COMPILE_BYTES,
    );
    const a = path.join(dir, "a");
    const b = path.join(dir, "b");
    fs.mkdirSync(a);
    fs.mkdirSync(b);
    const cfgA = file("a.json5", carouselConfig("mode", "alpha"));
    const cfgB = file("b.json5", carouselConfig("mode", "alpha"));
    cache.getOrCreate(originAt(a, a, cfgA));
    cache.getOrCreate(originAt(b, b, cfgB));
    expect(cache.stats).toMatchObject({ size: 2, compiles: 1 });
    fs.writeFileSync(cfgB, carouselConfig("other", "beta"));
    configs.again();
    // `b` moved onto a compile of its own; `a`, least recently used, left.
    expect(cache.stats).toMatchObject({ size: 1, compiles: 1 });
    expect(cache.stats.accountedBytes).toBeLessThanOrEqual(
      cache.stats.budgetBytes,
    );
    expect(
      lines.filter((l) => l.startsWith("config disposed reason=evict")),
    ).toHaveLength(1);
    expect(nextOf(cache.getOrCreate(originAt(b, b, cfgB)).state)).toBe("alpha");
  });

  test("a compile and a load leave with the last state carrying them, with or without a live reference", () => {
    const { cache, originAt } = makeCache(
      ENTRY_BYTES + LOAD_BYTES + COMPILE_BYTES,
    );
    const one = file("one.json5", carouselConfig("mode", "alpha"));
    const two = file("two.json5", carouselConfig("other", "beta"));
    const three = file("three.json5", carouselConfig("third", "alpha"));
    cache.getOrCreate(originAt(dir, dir, one));
    cache.getOrCreate(originAt(dir, dir, two));
    // `one`'s entry was evicted with zero references: its compile and its
    // load left with it.
    expect(cache.stats).toMatchObject({ size: 1, compiles: 1, loads: 1 });
    {
      using reference = cache.reference(originAt(dir, dir, two));
      cache.getOrCreate(originAt(dir, dir, three));
      // `two`'s state is retired but a render draws with it: its compile stays.
      expect(cache.stats).toMatchObject({
        size: 1,
        compiles: 2,
        loads: 2,
        retired: 1,
      });
      expect(nextOf(reference.state)).toBe("alpha");
    }
    expect(cache.stats).toMatchObject({
      size: 1,
      compiles: 1,
      loads: 1,
      retired: 0,
    });
  });
});

test("a compile's clock is the draw's: read outside one, it refuses", () => {
  const compiled = compileDslConfig(
    compileInputOf(
      parseAndValidate(
        "<test>",
        `{ segments: { clock: { template: '{{ now | date "15:04" }}' } }, root: { h: ["clock"] } }`,
      ),
      SAMPLE_REGION,
    ),
  );
  expect(() => compiled.segments["clock"]!.template.evaluate({})).toThrow(
    /the clock was read outside a draw/,
  );
});

// A compile outlives the entries that share it, so it may keep nothing of a
// render once that render returns: the store, the scope its layout rows were
// laid under. Kept, an evicted entry's store would stay on the heap for as
// long as any other entry carried the compile, charged to no one.
class CompileHolder {
  readonly control = new ProbeStore(systemTimekeeper);
  constructor(readonly compiled: CompiledConfig) {}
}

test("a compile keeps nothing of a render once it returns", () => {
  const config = parseAndValidate("<test>", carouselConfig("mode", "alpha"));
  const holder = new CompileHolder(
    compileDslConfig(compileInputOf(config, SAMPLE_REGION)),
  );
  const drawnStore = drawAlone(config, holder.compiled);
  // The control is the one store strongly reachable from this holder. A
  // second path names precisely how the compile keeps the render's store.
  const paths = retainerPathsFrom("CompileHolder", "ProbeStore");
  expect(paths).toEqual([
    ["object / CompileHolder --control-->", "object / ProbeStore"],
  ]);
  // This store is still live on the test stack. Only the control is held
  // by the compile holder, regardless of when V8 collects.
  expect(drawnStore).not.toBe(holder.control);
  expect(holder.compiled.menuRuntime.action.bound).toBeUndefined();
});

test("the compiler names a placement with no declaration", () => {
  const config = parseAndValidate("<test>", '{root:"model"}', undefined, DEFAULT_DSL_CONFIG);
  const input = compileInputOf(config, SAMPLE_REGION);
  const segments = { ...input.config.segments };
  delete segments.model;
  expect(() => compileDslConfig({ ...input, config: { ...input.config, segments } }))
    .toThrow('Layout segment "model" has no matching segment');
});

test("sessions share a budgeted preview until its last reader leaves", () => {
  const { cache, sessionState, originAt } = makeCache(4 * COMPILE_BYTES);
  const origin = originAt(dir, dir, undefined);
  const a = sessionIdOf("a");
  const b = sessionIdOf("b");
  const draw = (sid: typeof a) => {
    using reference = cache.referenceSession(origin, viewFacts(dir, sid));
    return drawn(reference.view);
  };
  for (const sid of [a, b]) {
    handedIn(sessionState, sid);
    sessionState.set(sid, PREVIEW_SEGMENTS, DISCLOSURE_OPEN);
    expect(draw(sid)).not.toContain(debugSampleLabel(0));
  }
  const base = cache.stats.accountedBytes;
  const preview = { compiles: 2, accountedBytes: base + COMPILE_BYTES };
  sessionState.set(a, DEBUG_KEY, DISCLOSURE_OPEN);
  cache.settleViews();
  expect(draw(a)).toContain(debugSampleLabel(0));
  expect(draw(b)).not.toContain(debugSampleLabel(0));
  expect(cache.stats).toMatchObject(preview);
  sessionState.set(b, DEBUG_KEY, DISCLOSURE_OPEN);
  expect(draw(b)).toContain(debugSampleLabel(0));
  expect(cache.stats).toMatchObject(preview);
  {
    using held = cache.referenceView(a);
    if (!held) throw new Error("a has no view");
    for (const sid of [a, b]) sessionState.set(sid, DEBUG_KEY, DISCLOSURE_CLOSED);
    cache.settleViews();
    for (const sid of [a, b]) {
      using settled = cache.referenceView(sid);
      if (!settled) throw new Error(`${sid} has no settled view`);
      expect(drawn(settled.view)).not.toContain(debugSampleLabel(0));
    }
    expect(drawn(held.view)).toContain(debugSampleLabel(0));
    expect(cache.stats).toMatchObject({ compiles: 2, retiredViews: 1 });
  }
  expect(cache.stats).toMatchObject({ compiles: 1, retiredViews: 0, accountedBytes: base });
});

// [LAW:verifiable-goals] ENTRY_BYTES, COMPILE_BYTES and VIEW_BYTES are the
// cache's map of what an entry, a compile and a session's view hold; this
// redraws the map from the heap, so a change that grows any fails here rather
// than quietly over-filling the budget. The bundled default, as `test/setup.ts`
// leaves the XDG config empty.
test("an entry, a compile and a view hold no more than the cache charges for them", async () => {
  // A compile outlives the entry that built it whenever another entry shares
  // it, so it is charged for everything it holds then: its own heap, and
  // whatever of its builder's config it still reaches — measured after it has
  // drawn, with that config, store and registry all dropped. The bundled
  // default; the first compile in a process also pays the process's one-time
  // allocations, which are no compile's, so a second is measured.
  const orphan = (choice: DebugSamples): CompiledConfig => {
    const config = parseAndValidate(
      "<test>",
      "{}",
      undefined,
      DEFAULT_DSL_CONFIG,
    );
    const compiled = compileDslConfig(compileInputOf(config, SAMPLE_REGION, choice));
    drawAlone(config, compiled);
    return compiled;
  };
  for (const choice of ["off", "both"] as const) {
    const held = [orphan(choice)];
    const beforeCompile = heapUsed();
    held.push(orphan(choice));
    const compileBytes = heapUsed() - beforeCompile;
    expect(held).toHaveLength(2);
    expect(compileBytes).toBeLessThan(COMPILE_BYTES);
  }

  const { cache, sessionState } = makeCache(64 * COMPILE_BYTES);
  const discovery = discoveryNow(HOST);
  const N = 6;
  const origins = Array.from({ length: N + 1 }, (_, i) => {
    const cwd = path.join(dir, `c${i}`);
    fs.mkdirSync(cwd);
    return originOf(cwd, cwd);
  });
  // Measure an entry after a session drew it and retired its view. The
  // renderer receives the host's snapshot; the host's discovery watches
  // live in another process and are outside the renderer's memory budget.
  const entry = (i: number) => drawnOnce(origins[i]!, `e${i}`);
  const drawnOnce = (origin: (typeof origins)[number], sid: string) => {
    cache.configure(origin, discovery.snapshotOf(origin));
    const session = sessionIdOf(sid);
    {
      using reference = cache.referenceSession(
        origin,
        viewFacts(origin.cwd, session),
      );
      drawn(reference.view);
    }
    cache.retireSession(session);
  };
  entry(0);
  const before = heapUsed();
  for (let i = 1; i <= N; i++) entry(i);
  const perEntry = (heapUsed() - before) / N;
  expect(cache.stats).toMatchObject({
    size: N + 1,
    compiles: 1,
    loads: 1,
    views: 0,
  });
  expect(perEntry).toBeLessThan(ENTRY_BYTES);

  // A further session in a directory already rendered from costs its view.
  const shared = origins[0]!;
  const view = (i: number): SessionView => {
    using reference = cache.referenceSession(
      shared,
      viewFacts(shared.cwd, `v${i}`),
    );
    drawn(reference.view);
    return reference.view;
  };
  const views = [view(0)];
  const beforeViews = heapUsed();
  for (let i = 1; i <= N; i++) views.push(view(i));
  const perView = (heapUsed() - beforeViews) / N;
  expect(cache.stats).toMatchObject({ size: N + 1, compiles: 1, views: N + 1 });
  expect(perView).toBeLessThan(VIEW_BYTES);

  // [LAW:verifiable-goals] A compile change releases the previous view's
  // parts. Measure the menu walk and the fullest preview separately, with a
  // warm first session so the shared compile is outside each view's charge.
  const walked = async (i: number, preview: boolean): Promise<SessionView> => {
    const sid = sessionIdOf(`${preview ? "d" : "w"}${i}`);
    handedIn(sessionState, sid);
    if (preview)
      for (const key of [DEBUG_KEY, ANIMATION_KEY, PREVIEW_SEGMENTS, PREVIEW_MULTIPLIER])
        sessionState.set(sid, key, DISCLOSURE_OPEN);
    using reference = cache.referenceSession(shared, viewFacts(shared.cwd, sid));
    if (preview) {
      const frame = await walkMenu(reference.view, sessionState, reference.state.config, ["🍫", ABOUT_BUTTON]);
      expect(textOf(frame)).toContain(debugSampleLabel(0));
      expect(textOf(frame)).toContain("[+16]  [x4]");
    } else {
      await walkMenu(reference.view, sessionState, reference.state.config, [...TAB_WALK, ABOUT_BUTTON, DEBUG_CLOSED_GLYPH, "Animation ▸"]);
    }
    return reference.view;
  };
  for (const preview of [false, true]) {
    const active = [await walked(0, preview)];
    const beforeWalked = heapUsed();
    for (let i = 1; i <= N; i++) active.push(await walked(i, preview));
    const perWalked = (heapUsed() - beforeWalked) / N;
    expect(perWalked).toBeLessThan(VIEW_BYTES);
    expect(cache.stats.compiles).toBe(preview ? 2 : 1);
    for (const view of active) cache.retireSession(view.sessionId);
  }

  // An entry drawn from config files no other entry reads holds its load
  // beside its own heap, and the cache charges it both. Each is a file of its
  // own, whose path its load holds (where its writes go): a load of its own
  // each, and the one compile. Measured whole, never less another window's
  // reading, so that window's noise does not land on this one.
  const loadedAlone = (i: number) => {
    const cwd = path.join(dir, `l${i}`);
    fs.mkdirSync(cwd);
    drawnOnce(originOf(cwd, cwd, file(`l${i}.json5`, `// ${i}\n{}`)), `l${i}`);
  };
  loadedAlone(0);
  const beforeLoads = heapUsed();
  for (let i = 1; i <= N; i++) loadedAlone(i);
  const perLoaded = (heapUsed() - beforeLoads) / N;
  expect(cache.stats).toMatchObject({ compiles: 1, loads: N + 2 });
  expect(perLoaded).toBeLessThan(ENTRY_BYTES + LOAD_BYTES);

  // A level view in a directory whose project file it cuts is one more entry,
  // drawn from the files beneath the cut. The user's file, which places the
  // level groups, is every directory's; the cut file sets a setting, which no
  // compile reads, so the views add no compile; and what they read is the
  // user's file alone, so they share one load. The session keeps its one
  // view, which moves onto the level entry.
  const asking = file(
    "levels.json5",
    JSON.stringify({ root: { h: ASKER_GROUPS } }),
  );
  const projects = Array.from({ length: N + 1 }, (_, i) => {
    const cwd = path.join(dir, `p${i}`);
    fs.mkdirSync(cwd);
    const origin = originOf(cwd, cwd, asking);
    const found = discovery.snapshotOf(origin);
    cache.configure(origin, {
      ...found,
      chain: [
        ...found.chain,
        {
          role: "project",
          path: path.join(cwd, ".cc-candybar.json5"),
          content: { kind: "text", text: "{ globals: { padding: 2 } }" },
          listed: {},
        },
      ],
    });
    cache.getOrCreate(origin);
    return origin;
  });
  const levelled = (i: number) => {
    const origin = projects[i]!;
    const session = sessionIdOf(`p${i}`);
    handedIn(sessionState, session);
    sessionState.set(session, LEVEL_KEY, askerOf("user"));
    {
      using reference = cache.referenceSession(
        origin,
        viewFacts(origin.cwd, session),
      );
      expect(reference.entry.whole).not.toBe(reference.entry);
      drawn(reference.view);
    }
    cache.retireSession(session);
  };
  levelled(0);
  const { size, loads, compiles } = cache.stats;
  const beforeLevels = heapUsed();
  for (let i = 1; i <= N; i++) levelled(i);
  const perLevel = (heapUsed() - beforeLevels) / N;
  expect(cache.stats).toMatchObject({ size: size + N, compiles, loads });
  expect(perLevel).toBeLessThan(ENTRY_BYTES);
});

// A session clicks through MENU_WALK on its view, drawing after each click as
// the daemon draws the frame a click lands on.
const walkMenu = async (
  view: SessionView,
  sessionState: SessionState,
  config: ValidatedConfig,
  labels = [...TAB_WALK, "✖"],
): Promise<Frame> => {
  recordRender(sessionState, view.sessionId);
  const ctx = testVerbContext(sessionState, undefined, config);
  let last = drawnBytes(view);
  const follow = async (url: string) => {
    const { verb, value } = linkClick(url);
    const effects =
      verb === VERB_DISPATCH ? parseEffects(value) : [{ verb, value }];
    for (const e of effects) await CLICK_VERBS.get(e.verb)!(e.value, ctx);
    last = drawnBytes(view);
  };
  for (const text of labels) {
    const hit = linksOf(last).find((l) => l.text === text);
    if (hit === undefined)
      throw new Error(`no link "${text}" in:\n${textOf(last)}`);
    await follow(hit.url);
    if (!TABS.some((tab) => tab.label === text)) continue;
    // Exercise the lists this tab offers, wherever the settings live.
    const visited = new Set<string>();
    for (;;) {
      const next = linksOf(last)
        .map(({ url }) => ({ url, trigger: menuTriggerOf(config, effectsOf(url)) }))
        .find(({ trigger }) => trigger && !visited.has(trigger.member));
      if (!next?.trigger) break;
      visited.add(next.trigger.member);
      await follow(next.url);
    }
  }
  return last;
};

const TAB_WALK = ["🍫", ...TABS.map(({ label }) => label)];

// [LAW:verifiable-goals] What a steady daemon holds stays what it held: once
// every session has drawn, drawing again builds nothing, retires nothing and
// moves no watch. A few sessions over a few directories make each claim one
// event, so the case is a count, never a load.
describe("a steady stream of renders", () => {
  const DIRS = ["a", "b", "c"];
  const SESSIONS_PER_DIR = 2;
  beforeEach(() => {
    for (const d of DIRS) fs.mkdirSync(path.join(dir, d));
  });

  // Every session draws once from its directory, as each statusline tick does,
  // and the turn ends, so what a render deferred has run before the next.
  const round = async ({
    cache,
    originAt,
  }: ReturnType<typeof makeCache>): Promise<void> => {
    for (const d of DIRS) {
      const cwd = path.join(dir, d);
      for (let s = 0; s < SESSIONS_PER_DIR; s++) {
        using reference = cache.referenceSession(
          originAt(cwd, cwd, undefined),
          viewFacts(cwd, `${d}${s}`),
        );
        drawn(reference.view);
      }
    }
    await new Promise((turn) => setImmediate(turn));
  };

  // The cache logs every entry it builds and every view it opens or closes, so
  // a rebuild on every render, disposed as soon as it is replaced, holds the
  // counts flat and still shows here as a line.
  test("builds and retires nothing: the counts hold and nothing is logged", async () => {
    const made = makeCache(64 * COMPILE_BYTES);
    const { cache, lines, watchers } = made;
    const counts = () => {
      const { size, compiles, views } = cache.stats;
      return { size, compiles, views, watches: watchers.size() };
    };
    await round(made);
    const first = counts();
    expect(first).toMatchObject({
      size: DIRS.length,
      views: DIRS.length * SESSIONS_PER_DIR,
    });
    const logged = lines.length;
    await round(made);
    await round(made);
    expect({ counts: counts(), logged: lines.slice(logged) }).toEqual({
      counts: first,
      logged: [],
    });
  });

  test("opens and closes no watcher", async () => {
    const made = makeCache(64 * COMPILE_BYTES);
    const { counters } = made;
    await round(made);
    const first = { ...counters };
    // The first round's entries each watch their config, so a reopened watch
    // would count here.
    expect(first.watchersOpened).toBeGreaterThan(0);
    await round(made);
    await round(made);
    expect(counters).toEqual(first);
  });

  // A view keeps the parts of every placement it has drawn (src/dsl/parts.ts),
  // so a session's observers rise the first time its menu draws each list and
  // tab. A click keeps none of its own: a second walk over what the view has
  // drawn leaves the count where the first left it, and once the cache closes
  // its views nothing observes the session state at all.
  test("a session's clicks through its menu keep no observer of the session state", async () => {
    const { cache, originAt, sessionState } = makeCache(64 * COMPILE_BYTES);
    const cwd = path.join(dir, DIRS[0]!);
    const walks = async () => {
      using reference = cache.referenceSession(
        originAt(cwd, cwd, undefined),
        viewFacts(cwd, `${DIRS[0]}0`),
      );
      drawn(reference.view);
      const bar = sessionState.observers();
      await walkMenu(reference.view, sessionState, reference.state.config);
      const walked = sessionState.observers();
      await walkMenu(reference.view, sessionState, reference.state.config);
      return { bar, walked, again: sessionState.observers() };
    };
    const { bar, walked, again } = await walks();
    // The walk drew lists and tabs the bar alone does not, so its clicks landed.
    expect(walked).toBeGreaterThan(bar);
    cache.close();
    expect({ again, released: sessionState.observers() }).toEqual({
      again: walked,
      released: 0,
    });
  });
});
