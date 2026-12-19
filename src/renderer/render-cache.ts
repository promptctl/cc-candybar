import { disposeSymbol } from "../utils/dispose-symbol.js";
import { placementReader } from "./setting-drafts.js";
import { type RegionalSettings } from "../utils/region.js";
import { chainName, originKey, type RenderOrigin } from "../config-hint.js";
import {
  compareShallow,
  computed,
  makeObservable,
  observable,
  observableRef,
  reaction,
  runInAction,
} from "mobx";
import type {
  DeclaredSources,
  ViewFacts,
} from "../renderer-interface/request-context.js";
import type {
  Subscription,
  Subscriptions,
} from "../renderer-interface/interface.js";
import type { SessionId } from "../daemon/foundations/session-id.js";
import { fileHeldSettings } from "./setting-drafts.js";
import {
  layerForRole,
  retainsConfig,
  cutAt,
  revisionOf,
  writable,
  type ConfigRevision,
  type ConfigSnapshot,
  type LoadSource,
  type RepoQuestion,
} from "../config/config-snapshot.js";
import type { Drawing, Renderer } from "../config/lanes.js";
import { laneDefaultsAfterReset } from "./lane-handoff.js";
import { PresentedFrames, type FrameCandidate } from "./presented-frames.js";
import {
  loadSnapshot,
  type LoadedChain,
  type LoadedFile,
  ConfigError,
  type Advisory,
  type DroppedFileError,
  type BrokenFile,
  unreadableFile,
} from "../config/dsl-loader.js";
import type { LayerRole } from "../config/layer-role.js";
import {
  LEVEL_KEY,
  viewLevelOf,
  wholeBar,
  type ViewLevel,
  type WholeBar,
} from "../config/view-level.js";
import type {
  DslConfig,
  RawDslConfig,
  ValidatedConfig,
} from "../config/dsl-types.js";
import { debugTools, type DebugSamples } from "../config/debug-segments.js";
import { DEFAULT_DSL_CONFIG } from "../config/default-dsl-config.js";
import {
  compileAlone,
  compileDslConfig,
  compileIdentityOf,
  declareDslVariables,
  instantSegments,
  registerCompiled,
  joinedSourcePath,
  type CompileIdentity,
  type CompileInput,
  type CompileProvider,
  type CompiledConfig,
  type Registration,
  type WorkingDirectory,
} from "../dsl/render.js";
import {
  byteCountOf,
  mb,
  nearAtOf,
  type ByteCount,
} from "../daemon/foundations/memory-limit.js";
import { rendererFailureOf } from "../daemon/foundations/verb-error.js";
import {
  presetNames,
  presetRoot,
  unreadNeighbourWithholds,
} from "../config/presets.js";
import { resolveEffectiveGlobals } from "../config/effective-globals.js";
import {
  fixedSource,
  NOTHING_READ,
  type ViewSource,
} from "../dsl/view-source.js";
import { bindView } from "../dsl/parts.js";
import { VariableStore } from "../var-system/store.js";
import { SourceRegistry } from "../var-system/sources.js";
import type { VarScope } from "../dsl/variable-scope.js";
import type { SessionStateRW } from "../renderer-interface/session-state.js";
import { SETTINGS_TRANSITION_KEY } from "../config/reserved-names.js";
import {
  readTransition,
  heldRecord,
  sameClock,
  sameTracks,
} from "../renderer-interface/settings-transition.js";
import { quietLogger, type DaemonLogger } from "../utils/logger.js";
import { valueOf } from "../utils/logfmt.js";
import type { Locations } from "../config/loader/chain-places.js";
import { digestOf, type Projection } from "../utils/plain.js";
import { runEach } from "../utils/run-each.js";
import { PENDING } from "../utils/outcome.js";
import {
  pluginDataVar,
  type PluginDefinition,
} from "../config/loader/plugins.js";
import { ownedBy, pluginNs } from "../config/loader/plugin-scope.js";
import { projectionsOf } from "../config/loader/projections.js";
import type { TurnClock } from "./turn-time";
import type { RenderCacheStats } from "../renderer-interface/renderer-stats";

// [LAW:one-source-of-truth] Each cache entry owns the live DSL state for a
// (projectDir, cwd) tuple: the variable store and registry its directory's
// variables are declared into. What the state is built from is shared: its
// load (the parsed and validated config) with every entry drawn from the same
// config files, and its compile with every entry whose config compiles alike.
// The palette is resolved per render. registerCompiled + drawDsl are the
// single render path — the cache only holds state across calls.
//
// [LAW:one-source-of-truth] Bounded by bytes, out of the daemon's one memory
// budget: an entry is a new one per directory a session renders from (every
// worktree, every `cd`), so a count sized for watchers (it was 256, ~2.4 GB of
// states) let the memory backstop trip long before anything was evicted.
// The heap a state holds beside its compile and its load — measured, and held
// to by test/integration/render-cache-sharing.test.ts, which fails when any is
// exceeded. Measured 2026-12-07 over the bundled default: a rendered entry
// 0.2 MB; a user config's directory sources add to it.
export const ENTRY_BYTES = 1 * 1024 * 1024;
// A compile includes its retained config and all the per-placement wrench
// controls. Measured 2026-12-18 after drawing the bundled bar, 18.8 MiB
// normally and 19.0 MiB with +16 and x4. Leave room for V8 variation.
export const COMPILE_BYTES = 23 * 1024 * 1024;
// The same measurement held 2.1 MiB per view after a draw and 3.1 MiB
// after walking the menus or opening the largest Debug preview.
export const VIEW_BYTES = 3.75 * 1024 * 1024;
// A load (`Load`): the chain's parsed and merged layers and the validated
// config, shared by every entry drawn from one set of config files. Measured
// 2026-12-07 over the bundled default: 1.4 MB; a user config and its plugins
// merge more into it.
export const LOAD_BYTES = 3 * 1024 * 1024;

// At the default limit, the render cache gets the space below the near line
// after reserving the rest of the process. Heap measurements bound the
// charges for real entries, compiles, loads and views. The limit judges each
// process alone, and the cache lives in its renderer's: a process of its own,
// or the host's for an in-process renderer. The reserve is the ~60 MB one
// process doing the host's work and a renderer's was charged serving one
// session, and a second runtime's copy of the loaded bundle (a bare node is
// charged ~12 MB), so it holds under either. What each further session holds
// outside the cache (its sources, folds and watchers) is assumed small beside
// an entry and a view: nothing bounds it, so a source that grows per session
// is what breaks the line. The charges' own headroom over what entries hold is
// the heap's growth room, so reserving more would starve the cache at a
// lowered limit for nothing.
const RENDER_CACHE_RESERVE_BYTES = 96 * 1024 * 1024;
// The sessions the share holds at the default limit, each an entry and a view
// on one load and one compile: five times the ~20 directories a production daemon renders
// from, so sessions spread over many worktrees still hit. The default limit is
// sized to it (limits.ts).
export const SESSIONS_AT_DEFAULT_LIMIT = 100;
// Allow a modest limit to keep four sessions sharing one compiled config.
// That working set can cross the soft near line only while the hard limit
// still leaves the entire process reserve. At smaller limits the original
// quarter-share floor applies.
const FOUR_SESSION_BYTES =
  LOAD_BYTES + COMPILE_BYTES + 4 * (ENTRY_BYTES + VIEW_BYTES);
export function renderCacheBudget(memoryLimitBytes: ByteCount): ByteCount {
  const available = memoryLimitBytes - RENDER_CACHE_RESERVE_BYTES;
  return byteCountOf(
    Math.floor(
      Math.max(
        memoryLimitBytes / 4,
        Math.min(FOUR_SESSION_BYTES, available),
        nearAtOf(memoryLimitBytes) - RENDER_CACHE_RESERVE_BYTES,
      ),
    ),
  );
}

// The count ceiling beside the byte budget: every entry holds a
// SourceRegistry (fs watchers, TTL timers), a resource the byte budget does
// not see. At the default memory limit
// the bytes bind just short of it, for entries with no view; it is what
// bounds watchers above it, when CC_CANDYBAR_RSS_LIMIT_MB is raised.
export const MAX_ENTRIES = 256;
const MAX_UNPINNED_FAILURES = 256;

// [LAW:single-enforcer] Cache entries compile host-supplied facts. A view
// reads its session's values through the session source.
export interface RenderDeps<
  S extends ViewSource = ViewSource,
  F extends ViewFacts = ViewFacts,
> extends Pick<StateDeps, "region"> {
  // The renderer's turn time (StateDeps).
  clock: TurnClock;
  // Where the user's home is, which a `~` in a plugin's data path names
  // (StateDeps).
  locations: Locations;
  sessionState: SessionStateRW;
  // The session's open edit draft at `origin`, or null when it edits none.
  editRevision: (
    origin: RenderOrigin,
    session: SessionId,
  ) => ConfigRevision | null;
  // What a view draws from (src/renderer/session-source.ts); a test drawing no
  // view's own payload passes SOURCES_NOTHING.
  source: SourceOf<S>;
  // [LAW:one-source-of-truth] Live views read the renderer's session record.
  // A standalone view can own its request in the absence of a session store.
  currentRequest?: (session: SessionId) => F;
  // Where the cache's events go — every load, every teardown. Only the
  // daemon passes its log; a caller passing none logs quietly, like the
  // providers and the usage store.
  log?: DaemonLogger;
}

// What building one config's state needs.
export interface StateDeps {
  readonly region: RegionalSettings;
  // The clock its variables' ages run on, and its sources' referenced work: the
  // renderer's turn time, or the clock of a command that draws once.
  readonly clock: TurnClock;
  // Where the user's home is: a `~` in a plugin's data path names it.
  readonly locations: Locations;
  readonly sessionState: SessionStateRW;
  // The compile for a config's compile key. A cache shares one between every
  // entry whose config compiles alike (RenderCache's table); a one-shot load
  // has no other entry to share with and compiles its own.
  readonly compile?: CompileProvider;
}

// [LAW:no-ambient-temporal-coupling] The cache's outward lifecycle signal. A
// reload is the one event the cache alone knows the completion of — it runs
// when a `config` turn hands in a moved snapshot — so anything that
// must run AFTER a reload (an operator log of its outcome, a test asserting
// on the state it wrote) needs the cache to say so, or it is left betting on
// a clock. [LAW:locality-or-seam] One named bag: a caller states what it passes by name, and a new
// observer is one field here, not a constructor signature every caller
// re-counts.
export interface RenderCacheObservers {
  // Fires once per completed reload of an entry — the initial population in
  // getOrCreate and every snapshot-driven reload alike, success (a fresh
  // `state`) and failure (`lastError` set, prior state preserved) alike —
  // after the entry's fields are settled. The entry is handed
  // over as ReloadedEntry so the observer reads the outcome from the one
  // place it lives and the type, not this comment, keeps it from writing
  // there. `sessions` are those whose views drew from the entry before it
  // loaded: none for an entry just created. `cause` is why it loaded. Trusted
  // non-throwing: an observer that
  // throws is a caller bug surfaced loudly, never absorbed here.
  readonly onReload: (
    entry: ReloadedEntry,
    sessions: readonly SessionId[],
    cause: LoadCause,
    // What the load did: built a state, kept the one served, or failed.
    settled: Settled,
  ) => void;
  // Fires with a session's id when its view opens and whenever what the view
  // draws from moves (openView's `changed`): what a feed showing the session
  // wakes on.
  readonly onViewChanged: (sessionId: SessionId) => void;
}

// [LAW:types-are-the-program] The observer's view of an entry: an ALLOW-LIST
// of the load's outcome. Nothing that owns a resource — the SourceRegistry, the validator disposers, the render-cell sink — crosses
// this seam, so a handle added to either type later is closed by
// construction, not by remembering to omit it (`Readonly` alone would not:
// it cannot stop a method call such as `dispose()`).
export type ReloadedEntry = Readonly<
  Pick<
    CacheEntry,
    "origin" | "configLayers" | "revision" | "lastError" | "lastWarnings"
  >
> & { readonly state: Readonly<Pick<DslRenderState, "config" | "broken">> };

// [LAW:types-are-the-program] The DSL render state for an entry is one
// bundle, never null: an entry can ALWAYS render. It is seeded with the
// bundled default's state at creation and
// replaced by each config that loads; a config that fails to load leaves it
// as it was. So the bar under a load error is the best config the entry has
// — the last one that loaded, or the bundled default before any has — and
// the settings menu (the door back to the file) exists from the first
// render, through the same synthesis every config gets.
//
// `store` and `registry` are the entry's DIRECTORY home: the sources no
// session value reaches (variable-scope.ts). A session draws through its own
// view over them (SessionView).
export interface DslRenderState {
  readonly config: ValidatedConfig;
  // [LAW:no-silent-failure] The placements of undeclared segments the load
  // dropped to draw the rest of the bar, one error per file that wrote one.
  readonly dropped: readonly DroppedFileError[];
  // [LAW:no-silent-failure] Each file of the chain the load left out, with
  // why: the bar draws the others and names it.
  readonly broken: readonly BrokenFile[];
  // The load it was built from, shared with every state built from the same
  // files, and the place it was built in. `compiled` is the compile of
  // `load.compile`: states carrying one compile key carry one compile.
  readonly load: Load;
  readonly at: WorkingDirectory;
  // The advisories its build earned (variables that failed to register or
  // declare), shown for as long as it is served, kept or built.
  readonly buildWarnings: readonly Advisory[];
  readonly store: VariableStore;
  readonly placementProblems: (sid: SessionId) => readonly string[];
  readonly registry: SourceRegistry;
  readonly compiled: CompiledConfig;
  // [LAW:one-source-of-truth] The preset names whose layout tree the config
  // FILE authors at the path presetRoot() reports for them: `root` for a preset staging the config's own root, `presets.<n>.
  // root` otherwise. This is what `.preset.customized` means now — the file
  // declares that tree, whether a hand wrote it or a `+`/`-` click did; the
  // two are indistinguishable by design. Computed from the SAME raw parse
  // that produced `config`, on the SAME reload, so the two never drift.
  readonly authoredRoots: ReadonlySet<string>;
  // The config keys the FILE holds a value for at a layer a reset clears
  // (fileHeldSettings) — from the same raw parse, for the same reason.
  readonly fileHeldSettings: ReadonlySet<string>;
  // The user layer's file (the chain's home), once it exists — what the
  // menu's `↗ config` opens; null while it does not.
  readonly configPath: string | null;
  // The roles of the chain a click can write — what the save offers.
  readonly writable: readonly LayerRole[];
  readonly rendererAfterReset: ReadonlyMap<string, Renderer>;
  // The plugin definitions this load merged, and those it dropped.
  readonly plugins: LoadedPlugins;
  // [LAW:no-ambient-temporal-coupling] Each plugin source the config
  // declares, at its storage folder. The cache references these folders for as
  // long as it serves the state, so a reload, which references its successor's
  // first, never closes and reopens a watch, and no view touches one.
  readonly sources: DeclaredSources;
}

// The definitions — installed and listed — merged and dropped.
type LoadedPlugins = LoadedChain["installed"];

// [LAW:one-source-of-truth] Attempt diagnostics name the files whose text
// was supplied, regardless of whether the load used them successfully.
function configPaths(snapshot: ConfigSnapshot): readonly string[] {
  return snapshot.chain.flatMap(({ path, content }) =>
    content.kind === "text" ? [path] : [],
  );
}

// [LAW:dataflow-not-control-flow] Both the loaded config and the fallback
// derive their file facts from the chain used to build them. An absent layer
// can be written, while an empty chain has neither a file nor a write role.
export function configFiles(chain: ConfigSnapshot["chain"]) {
  const textPath = (role: LayerRole) => {
    const layer = layerForRole(chain, role);
    return layer?.content.kind === "text" ? layer.path : null;
  };
  return {
    user: textPath("user"),
    project: textPath("project"),
    writable: chain
      .filter(({ content }) => writable(content))
      .map(({ role }) => role),
  };
}

// [LAW:nothing-unseen] Which plugins a state's load merged, how many variables
// they declare between them, the data file each merged one reads in the
// state's directory (as authored where it has no checkout to join), the
// checkout a `{ checkout }` path joins there —
// `git:<root>`, `dir:<cwd>` for a directory in no checkout, or `-` where it
// could not be read — and which it dropped: a drop is also on the bar's
// message, but the rest is said nowhere else. The daemon's own sink.
export function pluginLoadLine(
  layers: readonly string[],
  {
    plugins,
    config,
    compiled,
    at,
  }: Pick<DslRenderState, "plugins" | "config" | "compiled" | "at">,
): string {
  const { loaded, dropped, unreached } = plugins;
  const { checkout } = at;
  const checkoutField =
    checkout === null
      ? "-"
      : `${checkout.git ? "git" : "dir"}:${checkout.root}`;
  const dataOf = (definition: PluginDefinition): string => {
    const data =
      definition.name === undefined
        ? undefined
        : config.variables[pluginDataVar(pluginNs(definition))];
    return data?.kind === "file"
      ? (joinedSourcePath(data.path, checkout) ?? JSON.stringify(data.path))
      : "none";
  };
  // What the merged plugins declare, by kind: a source is synthesized from
  // `sources:`, every other name under a namespace but the data file's came
  // from `variables:`.
  const declared = loaded
    .flatMap((d) => (d.name === undefined ? [] : [pluginNs(d)]))
    .flatMap((ns) =>
      Object.entries(config.variables).filter(
        ([v]) => ownedBy(ns)(v) && v !== pluginDataVar(ns),
      ),
    );
  const sources = declared.filter(([, d]) => d.kind === "source").length;
  const pluginVariables = declared.length - sources;
  return (
    `config load ${chainName(layers, "<default>")}: projections=${[...projectionsOf(config).keys()].join(",") || "-"} instantSegments=${instantSegments(compiled).join(",") || "-"} instantTemplates=${compiled.instant.size} plugins loaded=${loaded.length} sources=${sources} pluginVariables=${pluginVariables} dropped=${dropped.length} unplaced=${unreached.length} checkout=${checkoutField}` +
    loaded.map((p) => ` +${p.path} data=${dataOf(p)}`).join("") +
    dropped.map((d) => ` -${d.path} (${d.reason})`).join("") +
    unreached.map((d) => ` ~${d.path} (${d.reason})`).join("")
  );
}

// [LAW:nothing-unseen] A config's teardown releases every computed's MobX
// subscriptions, and says so: a teardown that released none would otherwise
// show only in a heap snapshot. Why it was torn down,
// how many it released, and how many renders were still drawing with it when
// the cache retired it — those deferred the teardown to the last one's return
// — beside the load line of what replaced it.
export interface Teardown {
  readonly reason: "reload" | "evict" | "close";
  // Renders referencing the state when it was retired: 0 is a teardown at
  // retirement, more is one deferred to the last release.
  readonly references: number;
}

// [LAW:types-are-the-program] Why an entry loaded: its first load, or a
// `config` turn that handed in a snapshot that moved.
export interface LoadCause {
  readonly kind: "open" | "config" | "edit" | "level";
}

// [LAW:nothing-unseen] Every (re)load's outcome, success and failure alike:
// why it ran, whether it built a state or kept the one served, the files it
// resolved, the files the served state left out and why, what failed or
// warned, the repository the origin's directories belong to and how it
// stands, and why its worktree link could not be proven.
export function configLoadedLine(
  entry: ReloadedEntry,
  cause: LoadCause,
  settled: Settled,
): string {
  const { repo } = entry.revision.snapshot;
  const { projectDir, cwd } = entry.origin;
  const { broken } = entry.state;
  return `config loaded projectDir=${valueOf(projectDir)} cwd=${valueOf(cwd)} cause=${cause.kind} state=${settled} files=${valueOf(chainName(entry.configLayers, "<bundled default>"))} broken=${broken.length === 0 ? "none" : valueOf(JSON.stringify(broken.map(({ message }) => message)))} repo=${repo === null ? "-" : valueOf(`${repo.standing}:${repo.dir}`)} unproven=${repo?.unproven == null ? "-" : JSON.stringify(repo.unproven)} error=${entry.lastError === null ? "none" : JSON.stringify(entry.lastError)} warnings=${entry.lastWarnings.length === 0 ? "none" : JSON.stringify(entry.lastWarnings)}`;
}

export function configDisposeLine(
  teardown: Teardown,
  released: number,
): string {
  return `config disposed reason=${teardown.reason} released=${released} references=${teardown.references}`;
}

// [LAW:one-source-of-truth] Each entry tracks the last *valid* DSL state +
// the last error AND last warning from a reload attempt. A state is only
// ever replaced by a state — a load failure means "show the error but keep
// rendering with what we had", and what we had is the bundled default until
// a config loads. Errors are scoped to the cache key (which includes cwd /
// projectDir) so a broken config in repo A cannot pollute repo B.
//
// [LAW:one-type-per-behavior] error and warning are distinct severities, so
// they get distinct channels. `lastError` is load-fatal (config didn't
// parse / validate); `lastWarnings` are advisory (e.g., extension collision —
// load succeeded but something the user should know about). The render path
// surfaces both through one diagnostics composer in src/renderer/draw-bar.ts.
// [LAW:types-are-the-program] `projectDir` and `cwd` are required inputs to
// every render request. The wire boundary in render-checkpoint.ts validates the
// underlying hookData and returns BAD_REQUEST when either is absent, so by
// the time a cache entry is built they are real non-empty paths. `configFile`
// is the explicit path a session's render origin names (`--config`, or the
// `configEnv` hint; absolute) — present when
// overriding the standard precedence chain, undefined otherwise.
export interface CacheEntry {
  // [LAW:one-source-of-truth] The origin used for loading, declaring sources
  // and subscribing is the same value.
  readonly origin: RenderOrigin;
  // The session the entry is one session's own for (an edit's draft, and a
  // level view of it), or null for one any session at its origin draws.
  readonly owner: SessionId | null;
  // [LAW:one-source-of-truth] The entry whose config is the whole bar this
  // one draws part of: itself, or for a level view the entry it cuts. What
  // the session may write, and the surface it is drawn on, are the whole
  // bar's at every level, so a view changes what is drawn and nothing else.
  readonly whole: CacheEntry;
  // The file paths in the most recent attempt, including a failed load.
  readonly configLayers: readonly string[];
  // [LAW:one-source-of-truth] The revision the last load taken read: an
  // offer that digests alike reloads nothing while no fault stands. The bar's repository question and
  // what the config's watch cannot hear are read off it.
  revision: ConfigRevision;
  selected: SelectedState;
  lastError: string | null;
  // [LAW:no-silent-failure] What the latest load threw before the entry took
  // it, or null once one is taken. The entry serves what it had, shows the
  // throw to the frames and controls of every session drawing it, and loads
  // again on its next use (`reconcile`). A write that reads no config does
  // not read the load either, so it still lands on the host's offer.
  fault: string | null;
  lastWarnings: readonly Advisory[];
  readonly state: DslRenderState;
}

// [LAW:types-are-the-program] An authored build carries its revision and
// approval through a failed reload. A bundled build follows each current
// observation, with no earlier authored revision or approval to retain.
type SelectedState =
  | {
      readonly kind: "authored";
      readonly state: DslRenderState;
      readonly digest: string;
      readonly repo: RepoQuestion | null;
    }
  | { readonly kind: "bundled"; readonly state: DslRenderState };

// [LAW:no-ambient-temporal-coupling] A state's lifetime is a fact the cache
// owns: the renders referencing it across their
// payload await, and the teardown it is due once the cache stopped serving
// it — evicted, or replaced by a reload. Deferred reclamation, RCU-style:
// the map moves at once (the cap stays a bound, a reload swaps at once) and
// a retired state is disposed when the last render releases it, never under a
// render — which otherwise resumed on a disposed store, every chained read
// recomputed untracked.
interface StateReferences {
  count: number;
  retired: Teardown | null;
}

// A render's reference on the state it draws with: the state, the entry it was
// served from, and the release that `using` runs on every exit of the
// reader's scope (return and throw alike). Released exactly once.
export interface RenderReference extends Disposable {
  readonly entry: CacheEntry;
  readonly state: DslRenderState;
}

// A render's reference on the session's view it draws through, and the state the
// view is of — both released by the one `using`.
export interface SessionReference<
  S extends ViewSource = ViewSource,
  F extends ViewFacts = ViewFacts,
> extends RenderReference {
  readonly view: SessionView<S, F>;
}

// What opened a view: a request, or a reload's successor. Never a frame
// (`referenceView`).
export type ViewOpening = "request" | "reload";

// Why a view stopped being served: its state did (reload, evict, close), its
// session's latest render resolved to another entry (`moved`), or the host
// retired its session (`idle`, src/daemon/collector.ts).
export type ViewClose = Teardown["reason"] | "moved" | "idle";

// A view's lifetime, as a state's (StateHold), and the entry it opened over.
interface ViewReferences {
  // [LAW:one-source-of-truth] The entry whose state the view is of: an entry
  // whose state changes or that is dropped retires its views first
  // (`retire`), so a served view's entry is this one.
  readonly entry: CacheEntry;
  count: number;
  retired: { readonly reason: ViewClose; readonly references: number } | null;
}

// [LAW:one-source-of-truth] The preset names whose layout the raw file
// authors — a root FRAGMENT (a whole tree or a `{ rows }` map, either is
// authorship) at the path presetRoot() reports, the one decision of "where
// does this preset's layout live" (src/config/presets.ts), projected onto
// the raw shape rather than re-derived here.
// [LAW:one-source-of-truth] `config` must be the MERGED tree, before
// validateRenderable: edit chrome materializes an explicit `presets.<n>.root`
// for every preset, so asked of the validated tree presetRoot() never
// reports `root` and a file customizing a root-staging preset reads as
// pristine.
function authoredRoots(
  config: DslConfig,
  raw: RawDslConfig,
): ReadonlySet<string> {
  return new Set(
    presetNames(config.presets).filter((name) =>
      presetRoot(config, name).path === "root"
        ? raw.root !== undefined
        : raw.presets?.[name]?.root !== undefined,
    ),
  );
}

// [LAW:one-source-of-truth] The preset roots a load's user file authors,
// over the chain it tops: the one reading for the daemon's state and for
// anything that draws a load the way the daemon does.
export function userAuthoredRoots(
  layers: LoadedChain["layers"],
  userPath: string | null,
): ReadonlySet<string> {
  return authoredRoots(
    layers.at(-1)?.config ?? DEFAULT_DSL_CONFIG,
    layers.find(({ path }) => path === userPath)?.raw ?? {},
  );
}

// [LAW:types-are-the-program] One attempt at loading a config's snapshot, and
// what became of it: a state `built`, the served state `kept` because the
// resolve named the inputs it was built from, or `failed`, with the error and
// the file to blame. A state XOR an error, never both, never neither.
// `warnings` and `layers` are facts of the attempt regardless of arm
// (collision detection runs on a broken file too).
export type LoadOutcome = {
  readonly layers: readonly string[];
  readonly warnings: readonly Advisory[];
} & (
  | {
      readonly kind: "built" | "kept";
      readonly state: DslRenderState;
      readonly error: null;
    }
  | {
      readonly kind: "failed";
      readonly state: null;
      readonly error: string;
      // What was thrown, its type and stack intact: a defect in the load is
      // told apart from a config the load refused by this, never by its
      // message.
      readonly cause: unknown;
    }
);

// What a load did with what it read, for the `config loaded` line.
export type Settled = LoadOutcome["kind"];

// A load that threw, with the advisories it earned before it did: they go
// out beside the error, never instead of it.
export interface Failed {
  readonly kind: "failed";
  readonly cause: unknown;
  readonly warnings: readonly Advisory[];
}

// [LAW:types-are-the-program] A config's files loaded: everything a state
// takes from them, the same in every directory they are drawn in. So the cache
// keeps one per key, and every entry whose snapshot reads those files is built
// from it: a restart opens an entry for every directory at once, and the
// mailbox serves them one by one.
export interface Load {
  // [LAW:one-source-of-truth] The identity of what it loaded to: two loads with
  // one key build interchangeable states in one directory, so the cache holds
  // one load per key, whatever digests of `LoadSource` resolved to it.
  readonly key: string;
  // Its config, with what that compiles from and its identity: a fact of the
  // config and the cache's region, which is fixed for the cache's life.
  readonly compile: CompileIdentity;
  // The facts of the state it builds that come from the files alone.
  readonly facts: LoadFacts;
}

// The part of a state its load decides, shared by every state built from it.
type LoadFacts = Pick<
  DslRenderState,
  | "config"
  | "dropped"
  | "broken"
  | "authoredRoots"
  | "fileHeldSettings"
  | "configPath"
  | "writable"
  | "rendererAfterReset"
  | "plugins"
  | "sources"
>;

// What resolving a config's files came to: the load, and the advisories the
// resolve earned. The advisories are the text's own (a duplicate key names its
// line), which the load's key does not cover, so two texts that load alike
// share the load and each keep their own advisories.
export interface Resolved {
  readonly kind: "resolved";
  readonly load: Load;
  readonly warnings: readonly Advisory[];
}

// A load the table holds, with each text that loaded to it: by the digest of
// the files read (`ConfigRevision.load`), the advisories that text earned.
interface HeldLoad {
  readonly load: Load;
  readonly texts: Map<string, readonly Advisory[]>;
}

// An attempt at a state from a load: the served state `kept` when it was
// built from the same load in the same place, otherwise one built.
type Attempt =
  | {
      readonly kind: "built" | "kept";
      readonly state: DslRenderState;
    }
  | Failed;

const thrown = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

// [LAW:types-are-the-program] The key covers the whole of what a load loads
// to: each projection names every field of what it projects (`Projection`),
// and the digest takes only plain values, so a field added anywhere fails to
// compile until it is keyed, and no Set or Map is written as `{}`.
function plugins(p: LoadedFile["plugins"]) {
  return {
    loaded: p.loaded,
    dropped: p.dropped,
    reached: [...p.reached].sort(),
    rendering: [...p.rendering].sort(([a], [b]) => (a < b ? -1 : 1)),
  } satisfies Projection<LoadedFile["plugins"]>;
}

// What a load loads to, which its key covers.
interface LoadOutput {
  readonly loaded: LoadedChain;
  readonly files: ConfigFiles;
  readonly sources: DeclaredSources;
}

function loadKey({ loaded, files, sources }: LoadOutput): string {
  return digestOf({
    loaded: {
      layers: loaded.layers.map(
        (l) =>
          ({
            path: l.path,
            raw: l.raw,
            config: l.config,
            plugins: plugins(l.plugins),
            // Not keyed: positions reach no state, and the resolve redraws
            // its diagnostics on every load, so a whitespace or comment edit
            // keeps the state.
            source: null,
            // Not keyed: the entry's, recomposed on every load.
            warnings: null,
          }) satisfies Projection<LoadedChain["layers"][number]>,
      ),
      base: loaded.base,
      installed: {
        ...plugins(loaded.installed),
        unreached: loaded.installed.unreached,
      } satisfies Projection<LoadedChain["installed"]>,
      // Gates not keyed: derived from the rest of the config, keyed here.
      config: { ...loaded.config, gates: null },
      // [LAW:one-source-of-truth] Keyed by message: unlike a layer's own
      // diagnostics the drops ride the state, positions and all, so a state
      // kept across an edit that moved a drop would name the old line.
      dropped: loaded.dropped.map((e) => e.message),
      // Keyed by message, as the drops are: they ride the state.
      broken: loaded.broken.map((b) => b.message),
      // Not keyed: placed from the layers' own configs and inserts, keyed
      // above.
      placed: null,
    } satisfies Projection<LoadedChain>,
    files,
    sources: [...sources]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, folder]) => [name, folder] as const),
  } satisfies Projection<LoadOutput>);
}

// The files a state's writes and resets go to: its chain's.
type ConfigFiles = ReturnType<typeof configFiles>;

// [LAW:one-source-of-truth] The identity of everything a state is built from:
// its load and the place its variables are declared at (the checkout a
// `{ checkout }` path joins included). A reload that resolves the same keeps
// the state, since rebuilding it would reopen every session view for nothing.
function buildKeyOf({ load, at }: Pick<DslRenderState, "load" | "at">): string {
  return digestOf({ load: load.key, at });
}

// Each plugin source the config declares, at its storage folder. The render
// path does no I/O for a source: a session's subscription names the folder,
// and the host's storage owner reads it.
function declaredSources(config: DslConfig): DeclaredSources {
  const sources = new Map<string, string>();
  for (const [name, decl] of Object.entries(config.variables))
    if (decl.kind === "source") sources.set(name, decl.storage);
  return sources;
}

// [LAW:single-enforcer] Load a chain from its files: each layer validated
// over the layers it joins, so cross-ref diagnostics name the failing file's
// own paths and lines, and every advisory a layer earns appended before its
// validation, so a cross-ref failure still carries them (a duplicate key
// names its line beside the error).
function resolveLoad(
  files: LoadSource,
  home: string,
  region: RegionalSettings,
): Resolved | Failed {
  const warnings: Advisory[] = [];
  try {
    const loaded = loadSnapshot(files, home, DEFAULT_DSL_CONFIG, {
      warned: (w) => warnings.push(...w),
    });
    const output = {
      loaded,
      files: configFiles(files.chain),
      sources: declaredSources(loaded.config),
    };
    return {
      kind: "resolved",
      load: {
        key: loadKey(output),
        compile: compileIdentityOf(loaded.config, region),
        facts: loadFacts(output),
      },
      warnings,
    };
  } catch (err) {
    if (err instanceof ConfigError) warnings.push(...err.warnings);
    return { kind: "failed", cause: err, warnings };
  }
}

// [LAW:single-enforcer] The one way a config's files are loaded into states:
// every resolve passes through a table, and what it came to is recorded, a
// failure included, so a config is resolved once however many directories draw
// it. [LAW:one-source-of-truth] Loads are held by key, so two loads with one
// key cannot both be held: a text that loads to a key the table holds (an edit
// to a comment or to whitespace) takes that load, and every state built from it
// is kept.
export class LoadTable {
  // By the key of what the files load to: one load per key, and each text
  // under the one load it loaded to.
  private readonly loads = new Map<string, HeldLoad>();
  // By the digest of the files read.
  private readonly failures = new Map<string, Failed>();

  // [LAW:one-source-of-truth] Home and region are the table's, fixed for its
  // life, so a load is never served to a home or region it was not resolved
  // for.
  constructor(
    private readonly at: Pick<StateDeps, "locations" | "region">,
    private readonly log: DaemonLogger = quietLogger,
  ) {}

  resolve(revision: ConfigRevision): Resolved | Failed {
    const source = revision.load;
    const known = this.lookup(source);
    if (known !== null) return known;
    // [LAW:no-silent-failure] Home is a fact of resolving, read outside the
    // resolve's catch: a read that throws is the turn's defect, never a config
    // the load refused.
    const home = this.at.locations.home;
    const fresh = resolveLoad(revision.snapshot, home, this.at.region);
    if (fresh.kind === "failed") {
      this.failures.set(source, fresh);
      this.logResolve(source, "failed");
      return fresh;
    }
    const shared = this.loads.get(fresh.load.key);
    const held = shared ?? { load: fresh.load, texts: new Map() };
    held.texts.set(source, fresh.warnings);
    this.loads.set(fresh.load.key, held);
    // [LAW:nothing-unseen] Every resolve is a line, as every compile is, so a
    // directory that resolves what another already did shows in the log.
    this.logResolve(
      source,
      `key=${fresh.load.key.slice(0, 12)} shared=${shared === undefined ? "N" : "Y"}`,
    );
    return { ...fresh, load: held.load };
  }

  // The load the text of `source` loaded to, where it loaded.
  loadAt(source: string): Load | null {
    const known = this.lookup(source);
    return known?.kind === "resolved" ? known.load : null;
  }

  get size(): number {
    return this.loads.size;
  }

  // Keep what is still drawn from: each load `carried` holds, with its texts;
  // and each text, and failure, of a digest in `named`, with the load it
  // loaded to.
  release(named: ReadonlySet<string>, carried: ReadonlySet<Load>): void {
    for (const source of this.failures.keys())
      if (!named.has(source)) this.failures.delete(source);
    for (const [key, { load, texts }] of this.loads) {
      if (carried.has(load)) continue;
      for (const source of texts.keys())
        if (!named.has(source)) texts.delete(source);
      if (texts.size === 0) this.loads.delete(key);
    }
  }

  private lookup(source: string): Resolved | Failed | null {
    const failed = this.failures.get(source);
    if (failed !== undefined) return failed;
    for (const { load, texts } of this.loads.values()) {
      const warnings = texts.get(source);
      if (warnings !== undefined) return { kind: "resolved", load, warnings };
    }
    return null;
  }

  private logResolve(source: string, outcome: string): void {
    this.log(
      "info",
      `render-cache load ${outcome} source=${source.slice(0, 12)} loads=${this.loads.size}`,
    );
  }
}

// [LAW:dataflow-not-control-flow][LAW:single-enforcer] `validateRenderable`
// (inside the resolve) is the sole producer of `ValidatedConfig`, and the
// renderer accepts only `ValidatedConfig`, so the compiler enforces the
// chain — there is no "skip validate" path that typechecks downstream.
function loadFacts({ loaded, files, sources }: LoadOutput): LoadFacts {
  const { layers, config, installed, dropped, broken } = loaded;
  const userRaw = layers.find(({ path }) => path === files.user)?.raw ?? {};
  const projectRaw = layers.find(({ path }) => path === files.project)?.raw;
  return {
    config,
    dropped,
    broken,
    // What the menu's resets clear is the user layer's: they name no other.
    authoredRoots: userAuthoredRoots(layers, files.user),
    fileHeldSettings: fileHeldSettings(userRaw),
    configPath: files.user,
    writable: files.writable,
    rendererAfterReset: laneDefaultsAfterReset(
      config,
      loaded.base,
      projectRaw ?? {},
    ),
    plugins: {
      // What renders, as the loader decided it: a nearer layer's load or
      // drop replaces a farther one's of the same namespace.
      loaded: [...installed.rendering.values()],
      dropped: [
        ...installed.dropped,
        ...layers.flatMap((l) => l.plugins.dropped),
      ],
      unreached: installed.unreached,
      reached: installed.reached,
      rendering: installed.rendering,
    },
    sources,
  };
}

// [LAW:single-enforcer] Construct the full new state — store, registry,
// compiled segments — from a load, in the place it is drawn, as one
// transaction. Any failure inside disposes the partially-built registry so we
// don't leak timers/watchers from a half-constructed reload, and is the
// attempt's `failed` arm carrying the advisories the build earned before it,
// so the caller keeps its prior state and shows both.
function buildRenderState(
  load: Load,
  at: WorkingDirectory,
  deps: StateDeps,
): Attempt {
  const { config } = load.facts;
  // [LAW:one-source-of-truth] The advisories the build earns are facts of the
  // state it builds, carried on it, so a reload that keeps the state keeps
  // them too.
  const warnings: Advisory[] = [];

  const store = new VariableStore(deps.clock);
  // The sessionState injection makes `kind: "state"` variables read/write the
  // same per-session store the click verbs mutate. `default_empty_value`
  // is honored from globals — it's the fallback used by input/env/etc.
  // sources when neither the path resolves nor the declaration carries
  // its own `default`. The loader validates it as a string; the registry
  // default ("") matches the historical behavior when omitted.
  // [LAW:one-source-of-truth] The region the load compiled for, so the
  // templates and the store read one region.
  const checked = placementReader(config, deps.sessionState);
  const registry = new SourceRegistry({
    store,
    region: load.compile.input.region,
    defaultEmptyValue: config.globals.default_empty_value ?? "",
    sessionState: checked,
  });

  let registration: Registration;
  try {
    // [LAW:one-source-of-truth] The compile holds no store: each render binds
    // its own (drawDsl), so the entry's registry is the store its renders read
    // — and the compile can be one shared by every entry whose config
    // compiles alike.
    registration = registerCompiled(
      load.compile,
      registry,
      at,
      deps.compile ?? compileAlone,
      DIRECTORY_SCOPE,
    );
    // [LAW:dataflow-not-control-flow] Partial-load warnings (variable
    // declaration failures that didn't abort the load) flow through the
    // same warning channel as collision warnings; both visible at once —
    // appended before the validator pass so a derive throw still carries
    // them.
    warnings.push(...registration.loadWarnings);
    // [LAW:single-enforcer] A session value that cannot declare (a template
    // that does not parse, a `{ checkout }` path in a directory whose checkout
    // could not be read) is a fact of the config in this place, so the build
    // finds it, as it finds a directory source's: the session values are
    // declared once into a view no session draws, then disposed. Every
    // session's view declares them identically and reports nothing (openView).
    const probe = registry.view();
    warnings.push(...declareDslVariables(config, probe, at, VIEW_SCOPE));
    probe.dispose();
  } catch (err) {
    registry.dispose();
    if (err instanceof ConfigError) warnings.push(...err.warnings);
    return { kind: "failed", cause: err, warnings };
  }

  // [LAW:one-source-of-truth] basePalette is NOT frozen here. One cache entry
  // serves many sessions, but the effective theme is per-session SessionState;
  // freezing the palette per entry would let the rendered colors diverge from
  // the session's chosen theme. The server resolves basePalette per render
  // from the effective theme (resolveSelection over the theme slot's domain,
  // settled by the view).
  return {
    kind: "built",
    state: {
      ...load.facts,
      load,
      at,
      buildWarnings: warnings,
      store,
      registry,
      placementProblems: checked.problems,
      compiled: registration.compiled,
    },
  };
}

// [LAW:single-enforcer] A load reports discovery's notices, parse advisories
// and the build's warnings together. A failed attempt keeps its own warnings
// beside its error, and a reused state keeps the warnings its build earned.
function settle(
  snapshot: ConfigSnapshot,
  resolveWarnings: readonly Advisory[],
  attempt: Attempt,
): LoadOutcome {
  const layers = configPaths(snapshot);
  // [LAW:dataflow-not-control-flow] Discovery's notices run every load,
  // independent of load success — even if the .json5 fails to parse, the user
  // still wants to know they have a shadowed .json sibling; an explicit path
  // to an absent file is named whatever the default then does. The host's
  // discovery watches every candidate path, so creating/removing a duplicate
  // — or the named file appearing — hands in a snapshot that moved.
  // Each advisory its own, as the bar lists it.
  const warnings = (own: readonly Advisory[]): readonly Advisory[] => [
    ...snapshot.notices,
    ...resolveWarnings,
    ...own,
  ];
  switch (attempt.kind) {
    case "built":
    case "kept":
      return {
        layers,
        kind: attempt.kind,
        warnings: warnings(attempt.state.buildWarnings),
        state: attempt.state,
        error: null,
      };
    case "failed":
      return {
        layers,
        kind: "failed",
        warnings: warnings(attempt.warnings),
        state: null,
        error: thrown(attempt.cause),
        cause: attempt.cause,
      };
  }
}

// [LAW:effects-at-boundaries] The renderer loads from this snapshot alone.
// [LAW:single-enforcer] A reload that resolves the same load in the same place
// keeps its served state and its existing views.
export function loadOrigin(
  cwd: string,
  revision: ConfigRevision,
  deps: StateDeps,
  served: DslRenderState | null,
  loads: LoadTable,
): LoadOutcome {
  const { snapshot } = revision;
  const resolved = loads.resolve(revision);
  if (resolved.kind === "failed") return settle(snapshot, [], resolved);
  const { load } = resolved;
  // [LAW:one-source-of-truth] The checkout is the snapshot's: discovery read
  // it for this origin's directory.
  const at = { cwd, checkout: snapshot.checkout };
  // [LAW:one-source-of-truth] A memo on build identity, as the compile table
  // is on compile identity.
  const attempt: Attempt =
    served !== null && buildKeyOf(served) === buildKeyOf({ load, at })
      ? { kind: "kept", state: served }
      : buildRenderState(load, at, deps);
  return settle(snapshot, resolved.warnings, attempt);
}

// [LAW:single-enforcer] Without an allowed last-good build, render the bundled
// default with the currently discovered plugins. The bar carries the authored
// load's diagnostic independently of this fallback.
function fallbackState(
  cwd: string,
  snapshot: ConfigSnapshot,
  deps: StateDeps,
  served: DslRenderState | null,
  loads: LoadTable,
): DslRenderState {
  const built = loadOrigin(
    cwd,
    revisionOf({ ...snapshot, chain: [] }),
    deps,
    served,
    loads,
  );
  // [LAW:no-silent-failure] The default validates by program invariant
  // (test/integration/default-dsl-config.test.ts); a throw is a daemon bug.
  if (built.kind === "failed")
    throw new Error(`bundled default failed to load: ${thrown(built.cause)}`, {
      cause: built.cause,
    });
  return built.state;
}

// The scopes a render cache entry and a session's view declare.
const DIRECTORY_SCOPE: ReadonlySet<VarScope> = new Set(["directory"]);
const VIEW_SCOPE: ReadonlySet<VarScope> = new Set(["view"]);
const NO_WRITABLE_LAYERS: readonly LayerRole[] = [];

// [LAW:types-are-the-program] A view can offer writes or show why its
// current config blocks them, even while it draws an older preview.
export type ConfigAccess =
  | {
      readonly kind: "available";
      readonly roles: readonly LayerRole[];
      // Each file of the chain the host cannot read now, which the bar
      // names whatever the view draws from.
      readonly unreadable: readonly BrokenFile[];
    }
  | { readonly kind: "unavailable"; readonly error: string };

export function writableRoles(access: ConfigAccess): readonly LayerRole[] {
  return access.kind === "available" ? access.roles : NO_WRITABLE_LAYERS;
}

// Why a new preset cannot be saved, "" where it can: its name must avoid
// every name a neighbour file could hold, so a file that cannot be read
// withholds it at every level.
export function presetSaveIssue(access: ConfigAccess): string {
  if (access.kind === "unavailable") return access.error;
  const [unread] = access.unreadable;
  return unread === undefined ? "" : unreadNeighbourWithholds(unread.file);
}

// [LAW:types-are-the-program] A view binds the program compiled from its
// own layout. The directory keeps the load and sources even when two
// sessions there ask for different layouts.
interface ViewProgram {
  readonly samples: DebugSamples;
  readonly key: string;
  readonly compiled: CompiledConfig;
}

function programFor(
  state: DslRenderState,
  samples: DebugSamples,
  compile: CompileProvider,
): ViewProgram {
  const base = state.load.compile;
  if (samples === "off")
    return { samples, key: base.key, compiled: state.compiled };
  // [LAW:one-source-of-truth] Identity includes the same declarations and
  // preset trees the compiler reads, with no session or directory in the key.
  const { key, input } = compileIdentityOf(
    base.config,
    base.input.region,
    samples,
  );
  return { samples, key, compiled: compile(key, input) };
}

// [LAW:one-source-of-truth] A session's view of one entry's state: the
// session's own values — its inputs, its state reads, its derivations, the
// sources keyed on them — in a store over the entry's directory store, which
// it reads through to. Each session renders through its own, so a request
// writes only its own session's values and no other session's render re-runs,
// reads, or reports them.
//
// What the session reads of the daemon's shared entries (a repo, a pane, a
// plugin's session file) is referenced by the host's collector at the session's
// keys and reaches the view as its world state, so a view references none.
//
// Each surface keeps its frame record and segment cells together. The debug
// command encodes the delivered cells on demand. A hidden segment has no entry.
export interface SessionView<
  S extends ViewSource = ViewSource,
  F extends ViewFacts = ViewFacts,
> {
  readonly sessionId: SessionId;
  readonly program: ViewProgram;
  readonly state: DslRenderState;
  readonly store: VariableStore;
  readonly registry: SourceRegistry;
  readonly configAccess: () => ConfigAccess;
  // What changes the view wakes its feed for, read synchronously by a draw.
  inputs(): readonly unknown[];
  // Standalone views can update the request they hold.
  requested?(facts: F): void;
  // The current request the view draws by.
  facts(): F;
  // What the view draws from: its payload and selections, bound to its
  // store's inputs and slots (`bindView`) when it opened.
  readonly source: S;
  // [LAW:types-are-the-program] A receipt holds only this identity, so the
  // view and its registry cannot be kept alive by the transport.
  readonly presentationTargets: Record<Drawing["by"], symbol>;
  // The view is no session's bar from now on (a successor took it, or it
  // closed): it stops saying what it draws from moved, though a render that
  // references it still draws from it.
  retire(): void;
  // [LAW:single-enforcer] The view's one teardown: its references close and its
  // registry is disposed, so no caller of openView can release one and leak
  // the other. Returns how many computeds the registry's store released.
  dispose(): number;
}

// What a view's source is built over: the session, the state it is a view of,
// the view's own store (a source's kept derivations are released with it),
// and the request its renders draw by, observable.
export interface SourcedView {
  readonly sessionId: SessionId;
  readonly state: DslRenderState;
  readonly store: VariableStore;
  readonly requested: () => ViewFacts;
  readonly configAccess: () => ConfigAccess;
  // The whole bar the state is a level of, or the state's own: what a save
  // would write is counted against, and what the lane is chosen by, whatever
  // level is drawn.
  readonly whole: () => WholeState;
}

// [LAW:one-source-of-truth] The whole bar's config and the presets whose
// root the user's file authors there, taken together from one state: which
// path a preset's root lives at is decided by the merged config at the top of
// the chain, so a level's answer is not the whole bar's.
export interface WholeState {
  readonly config: WholeBar;
  readonly authoredRoots: ReadonlySet<string>;
}

export type SourceOf<S extends ViewSource> = (view: SourcedView) => S;

// A source answering nothing yet: every input of the view pending, its
// session the view's own (so `state` reads answer), and the selections the
// config declares — what a test's views draw from until it binds a payload of
// its own.
export const SOURCES_NOTHING: SourceOf<ViewSource> = ({ sessionId, state }) =>
  fixedSource(
    PENDING,
    resolveEffectiveGlobals(
      state.config,
      () => null,
      (preset) => state.authoredRoots.has(preset),
    ),
    sessionId,
    NOTHING_READ,
  );

// What a view draws from, and whom it tells that what it draws from moved.
export interface ViewDeclaring<S extends ViewSource = ViewSource> {
  readonly source: SourceOf<S>;
  readonly changed: (sessionId: SessionId) => void;
  readonly log: DaemonLogger;
  readonly configAccess?: () => ConfigAccess;
  // The whole bar the state draws all or part of: an opener says which, since
  // a level's state cannot tell.
  readonly whole: () => WholeState;
}

function standaloneRequest<F>(facts: F) {
  const requested = observable.box(facts, { deep: false });
  return {
    read: () => requested.get(),
    update: (next: F) => {
      if (next !== requested.get()) runInAction(() => requested.set(next));
    },
  };
}

// [LAW:single-enforcer] The one way a view is built: the state's directory
// registry opens a view registry, and the config's view-scoped variables are
// declared into it at the state's place — where its shells run and its
// checkout-relative paths join. What the
// session reads of the world is the host's: its collector declares the
// session's keys and hands in its world state (src/daemon/collector.ts), so a
// view references no lane.
export function openView<S extends ViewSource, F extends ViewFacts>(
  state: DslRenderState,
  facts: F,
  {
    source: sourceOf,
    changed,
    log,
    configAccess = () => ({
      kind: "available",
      roles: state.writable,
      unreadable: [],
    }),
    whole,
  }: ViewDeclaring<S>,
  currentRequest?: () => F,
  program = programFor(state, "off", compileAlone),
): SessionView<S, F> {
  // [LAW:one-source-of-truth] The session is the one the request's checkpoint
  // parsed: a later request of the view's names the same one.
  const sessionId = facts.sighting.sessionId;
  const request =
    currentRequest === undefined
      ? standaloneRequest(facts)
      : { read: currentRequest, update: undefined };
  const registry = state.registry.view();
  // [LAW:no-ambient-temporal-coupling] A failed declaration, source or bind
  // releases this opening's registry before the session can try again.
  let source: S;
  try {
    // The load probes the same declarations and reports their warnings.
    declareDslVariables(state.config, registry, state.at, VIEW_SCOPE);
    source = sourceOf({
      sessionId,
      state,
      store: registry.variableStore,
      requested: request.read,
      configAccess,
      whole,
    });
    // [LAW:single-enforcer] Inputs and slots read this source at draw time.
    bindView(program.compiled, registry.variableStore, registry, source);
  } catch (e) {
    registry.dispose();
    throw e;
  }
  // [LAW:single-enforcer] The view's one say that what it draws from moved:
  // its payload (a fold of its session's world state, its request, its picks
  // and the depths of its histories), its selections, or what its own or its
  // directory's sources published. Told as it opens, since a view opening is
  // what its session's bar draws from changing. The draw writes none of these
  // (step 4e), so no frame wakes the next one.
  // [LAW:no-silent-failure] A tracked read that throws is logged: a reaction
  // that let it go would reach only the console MobX prints to.
  const inputs = computed(
    () => [
      source.payload(),
      source.selections(),
      registry.published(),
      state.registry.published(),
    ],
    { equals: compareShallow },
  );
  const stopChanged = reaction(
    () => inputs.get(),
    () => changed(sessionId),
    {
      fireImmediately: true,
      onError: (e) =>
        log(
          "error",
          `session view change threw sid=${JSON.stringify(sessionId)}: ${String(e)}`,
        ),
    },
  );
  return {
    sessionId,
    state,
    program,
    store: registry.variableStore,
    registry,
    configAccess,
    inputs: () => inputs.get(),
    source,
    requested: request.update,
    facts: request.read,
    presentationTargets: { request: Symbol(), feed: Symbol() },
    retire: stopChanged,
    dispose: () => {
      stopChanged();
      return registry.dispose();
    },
  };
}

// What a view needs read: each plugin source its config declares, at its
// storage folder, then each run its registry names, in digest order, then each
// variable of the session's environment its `env` sources read, sorted.
const subscriptionsOf = ({
  state,
  registry,
}: Pick<SessionView, "state" | "registry">): Subscription[] => [
  ...[...state.sources].map(
    ([source, folder]): Subscription => ({ kind: "plugin", source, folder }),
  ),
  ...registrySubscriptions(registry),
];

// [LAW:single-enforcer] What a registry needs read: each run it names, in
// digest order, then each variable its `env` sources read, sorted.
export const registrySubscriptions = (
  registry: Pick<SourceRegistry, "subscriptions" | "envSubscriptions">,
): Subscription[] => [
  ...registry
    .subscriptions()
    .map((run): Subscription => ({ kind: "run", run })),
  ...registry
    .envSubscriptions()
    .map((name): Subscription => ({ kind: "env", name })),
];

const draftKey = (sessionId: SessionId): string => `edit:${sessionId}`;

// [LAW:types-are-the-program] The whole bar `entry` draws all or part of:
// its whole entry's config, loaded from a chain no view cut.
export const wholeBarOf = (entry: CacheEntry): WholeBar =>
  wholeBar(entry.whole.state.config);

// What an entry is built from: its key in the map, the origin it loads at,
// the revision it is offered, the session it belongs to (an edit's draft is
// one session's; an origin's whole bar and its level views are shared), and
// why it loads.
interface EntryInput {
  readonly origin: RenderOrigin;
  readonly key: string;
  readonly offered: ConfigRevision;
  readonly owner: SessionId | null;
  readonly cause: LoadCause;
}

// [LAW:single-enforcer] Whether `entry` holds a load of `offered`: the same
// digest, and no throw since it took one. What reconciling an entry, and
// settling a view on it, both ask.
const holdsLoadOf = (entry: CacheEntry, offered: ConfigRevision): boolean =>
  entry.fault === null && entry.revision.digest === offered.digest;

// [LAW:no-ambient-temporal-coupling] A failed opening belongs to its exact
// cache entry. A retry reads the live session's request through its owner.
interface OpenFailure<F> {
  readonly entry: CacheEntry;
  readonly requestOf: (session: SessionId) => F;
  readonly error: unknown;
}

export class RenderCache<
  S extends ViewSource = ViewSource,
  F extends ViewFacts = ViewFacts,
> {
  private readonly entries = observable.map<string, CacheEntry>(undefined, {
    deep: false,
  });
  // [LAW:one-source-of-truth] What the host last offered for each retained
  // origin, digested once as it arrived; an origin absent here is pending. It
  // records the offer and nothing about how a load of it went: that is each
  // entry's own (`reconcile`). It gates admission and writes, including
  // controls on an already live view.
  private readonly configDeliveries = observable.map<string, ConfigRevision>(
    undefined,
    { deep: false },
  );
  // [LAW:one-source-of-truth] Whether the cache has closed, and the signal a
  // wait over one of its views ends at: one fact, so a render waiting as the
  // close drops its view ends then, not at its deadline.
  private readonly lifetime = new AbortController();
  readonly closing: AbortSignal = this.lifetime.signal;
  private get closed(): boolean {
    return this.closing.aborted;
  }
  // Every state the map serves or served, until reclaimed.
  private readonly stateReferences = observable.map<
    DslRenderState,
    StateReferences
  >(undefined, {
    deep: false,
  });
  // [LAW:one-source-of-truth] Each session's ONE view: of the entry its latest
  // render resolved to. A render from another entry replaces it.
  private readonly views = observable.map<SessionId, SessionView<S, F>>(
    undefined,
    { deep: false },
  );
  readonly presentations = new PresentedFrames((session) => {
    const view = this.views.get(session);
    if (view !== undefined) {
      view.presentationTargets.request = Symbol();
      view.presentationTargets.feed = Symbol();
    }
  });
  // Every view the cache serves or served, until reclaimed.
  private readonly viewReferences = new Map<
    SessionView<S, F>,
    ViewReferences
  >();
  // [LAW:no-ambient-temporal-coupling] The sessions an open feed draws, by
  // how many pins each holds: their entries are never evicted (`fit`), for as
  // long as the feed is open. The collector asks the feeds themselves whether
  // a session is watched before it retires one.
  private readonly pins = new Map<SessionId, number>();
  // [LAW:no-silent-failure] A frame sees the opening's error while the view
  // is absent. An open feed keeps the entry eligible for a config retry.
  private readonly openFailures = new Map<SessionId, OpenFailure<F>>();
  // [LAW:no-ambient-temporal-coupling] What each session's view was last
  // settled toward (`settle`): the entry it draws and the revisions it and
  // the whole bar are offered. Held until the host ends the session.
  private readonly aims = new Map<SessionId, string>();
  // [LAW:one-source-of-truth] One compile per compile key, shared by every
  // state and view carrying that key, and dropped with the last of them.
  private readonly compiles = new Map<string, CompiledConfig>();
  // A resolution stays while an entry holds a revision of its digest or a
  // state not yet reclaimed carries its load (`releaseLoads`).
  private readonly loads: LoadTable;
  private readonly deps: RenderDeps<S, F> & StateDeps;
  private readonly log: DaemonLogger;
  // [LAW:types-are-the-program] The budget is a boot-time fact, so it is a
  // number: nothing here can hold more than the value it reads.
  private readonly budgetBytes: ByteCount;
  private readonly maxEntries: number;
  private readonly observers: RenderCacheObservers;

  constructor(
    deps: RenderDeps<S, F>,
    opts: {
      budgetBytes: ByteCount;
      maxEntries?: number;
      observers: RenderCacheObservers;
    },
  ) {
    this.deps = {
      ...deps,
      compile: (key, input) => this.compileOf(key, input),
    };
    this.log = deps.log ?? quietLogger;
    this.loads = new LoadTable(deps, this.log);
    this.budgetBytes = opts.budgetBytes;
    this.maxEntries = opts.maxEntries ?? MAX_ENTRIES;
    this.observers = opts.observers;
  }

  // A `config` turn: what discovery found at `origin` now. The offer is
  // recorded before its entry, when it has one, reconciles with it, so a load
  // that throws leaves the offer for the next event that uses the entry.
  configure(origin: RenderOrigin, snapshot: ConfigSnapshot): void {
    if (this.closed) throw new Error("render cache used after close");
    const key = originKey(origin);
    const revision = revisionOf(snapshot);
    runInAction(() => {
      this.configDeliveries.set(key, revision);
      const entry = this.entries.get(key);
      if (entry !== undefined)
        this.reconcile(entry, revision, { kind: "config" });
    });
  }

  // [LAW:single-enforcer] The one test of whether an entry loads: the
  // revision offered to it (its session's draft, or else the host's
  // delivery) is not the one it holds a load of: it digests differently, or
  // the entry's latest load threw. Every event that draws or reads config
  // through an entry (`getOrCreate`) offers it, so an entry a throwing load
  // left behind catches up on the next such event, with no resend from the
  // host. Frames and the lane declaration read what the entry holds and
  // offer nothing. A reload whose load inputs did not move keeps the state
  // it serves (`loadOrigin`).
  private reconcile(
    entry: CacheEntry,
    offered: ConfigRevision,
    cause: LoadCause,
  ): void {
    if (!holdsLoadOf(entry, offered)) this.reloadInto(entry, offered, cause);
  }

  // Whether the host handed in `origin`'s config and the renderer still
  // names it: what an event that needs it waits for.
  holdsConfig(origin: RenderOrigin): boolean {
    return this.configDeliveries.has(originKey(origin));
  }

  // [LAW:one-source-of-truth] The deliveries the renderer still names, by
  // `originKey`: every other one goes, as the host lets its origin go. The
  // renderer's declaration names every origin an entry loads from
  // (`origins`), so an entry is never left without its delivery.
  prune(keep: ReadonlySet<string>): void {
    runInAction(() => {
      for (const key of [...this.configDeliveries.keys()])
        if (!keep.has(key)) this.configDeliveries.delete(key);
    });
  }

  // Enter the compile only once its state or view opens successfully.
  private compileOf(key: string, input: CompileInput): CompiledConfig {
    return this.compiles.get(key) ?? compileDslConfig(input);
  }

  // [LAW:one-source-of-truth] Release what the load table holds that no
  // entry's revision names and no state not yet reclaimed carries.
  private releaseLoads(): void {
    const named = new Set(
      [...this.entries.values()].map((e) => e.revision.load),
    );
    const carried = new Set(
      [...this.stateReferences.keys()].map((s) => s.load),
    );
    this.loads.release(named, carried);
  }

  // [LAW:one-source-of-truth] Read off the map the cache serves: an entry's
  // own heap, plus each compile and load its entries hold once, however many
  // share it. An entry holds the load its state carries and the one its
  // revision resolved to, which differ while that revision fails to build. A
  // failed resolve holds an error and its advisories, and is not charged.
  private accountedBytes(): number {
    const entries = [...this.entries.values()];
    const states = entries.map((e) => e.state);
    const compiles = new Set([
      ...states.map((s) => s.load.compile.key),
      ...[...this.views.values()].map((v) => v.program.key),
    ]);
    const loads = new Set([
      ...states.map((s) => s.load),
      ...entries.flatMap((e) => this.loads.loadAt(e.revision.load) ?? []),
    ]);
    return (
      this.entries.size * ENTRY_BYTES +
      compiles.size * COMPILE_BYTES +
      loads.size * LOAD_BYTES +
      this.views.size * VIEW_BYTES
    );
  }

  // [LAW:dataflow-not-control-flow] One uniform shape: every entry has the
  // same fields and a renderable state. The renderer reads the data; no
  // special-case branches between "first load", "reload",
  // "reload-after-error".
  //
  // The entry `session` draws from at `origin`, or with no session the
  // origin's whole bar: the whole entry, and over it the session's level
  // entry when its level leaves out a file.
  getOrCreate(origin: RenderOrigin, session?: SessionId): CacheEntry {
    return this.drawnFrom(origin, session).entry;
  }

  // The entry `session` draws from at `origin`, its key, and the level it
  // draws at.
  private drawnFrom(
    origin: RenderOrigin,
    session?: SessionId,
  ): {
    readonly entry: CacheEntry;
    readonly key: string;
    readonly at: ViewLevel;
  } {
    const whole = this.wholeInput(origin, session);
    const wholeEntry = this.entryAt(whole, null);
    const { at, level } = this.levelOf(whole, wholeEntry, session);
    return level === null
      ? { entry: wholeEntry, key: whole.key, at }
      : { entry: this.entryAt(level, wholeEntry), key: level.key, at };
  }

  // The level `session` views its whole bar at, and that level's input, or
  // none when the level leaves out no file the whole bar draws. A level entry
  // that drew every file would build the whole bar's state at the cost of an
  // entry and a second directory registry running its sources again.
  // Sessions at one origin and level share a level entry; over a draft it is
  // the editing session's own.
  private levelOf(
    whole: EntryInput,
    wholeEntry: CacheEntry,
    session?: SessionId,
  ): { readonly at: ViewLevel; readonly level: EntryInput | null } {
    // [LAW:one-source-of-truth] The level is the session state the views
    // draw by, read through the level groups the whole bar declares, so a
    // view and the level it is drawn at read one store.
    const at =
      session === undefined
        ? "every"
        : viewLevelOf(
            this.deps.sessionState.get(session, LEVEL_KEY),
            wholeEntry.state.config,
          );
    const offered = cutAt(whole.offered, at);
    return {
      at,
      level:
        offered === null
          ? null
          : {
              ...whole,
              key: `${whole.key}\0level:${at}`,
              offered,
              cause: { kind: "level" },
            },
    };
  }

  // [LAW:one-source-of-truth] The shared entry is keyed by origin. An active
  // draft branches that input for one session inside the renderer.
  private wholeInput(origin: RenderOrigin, session?: SessionId): EntryInput {
    const draft =
      session === undefined ? null : this.deps.editRevision(origin, session);
    return session === undefined || draft === null
      ? {
          origin,
          key: originKey(origin),
          offered: this.held(origin),
          owner: null,
          cause: { kind: "config" },
        }
      : {
          origin,
          key: draftKey(session),
          offered: draft,
          owner: session,
          cause: { kind: "edit" },
        };
  }

  // The entry `input` names, brought up to what it offers, or a new one built
  // from it. `whole` is the entry a level entry cuts, or null for a whole
  // entry.
  private entryAt(input: EntryInput, whole: CacheEntry | null): CacheEntry {
    const { origin, key, offered, owner, cause } = input;
    const existing = this.entries.get(key);
    if (
      existing !== undefined &&
      originKey(existing.origin) === originKey(origin)
    ) {
      runInAction(() => {
        this.entries.delete(key);
        this.entries.set(key, existing);
      });
      this.reconcile(existing, offered, cause);
      return existing;
    }
    if (existing !== undefined) this.drop(key, existing, "evict");

    const { projectDir, cwd } = origin;
    const { loaded, selected } = this.enter(origin, offered, null);
    const entry: CacheEntry = {
      origin,
      owner,
      get whole() {
        return whole ?? this;
      },
      get configLayers() {
        return configPaths(this.revision.snapshot);
      },
      revision: offered,
      selected,
      lastError: loaded.error,
      fault: null,
      lastWarnings: loaded.warnings,
      get state() {
        return this.selected.state;
      },
    };
    // [LAW:one-source-of-truth] The current load's failure gates writes even
    // when the view keeps rendering its previous compiled configuration.
    makeObservable(entry, {
      revision: observableRef,
      selected: observableRef,
      lastError: observable,
      fault: observable,
      lastWarnings: observableRef,
    });
    // [LAW:single-enforcer] Reference, insert, then bound and notify. From the
    // moment the entry is in the map it is reachable for eviction and
    // dispose, so no later step can strand a registry outside it, and a
    // reentrant getOrCreate for this key finds the entry rather than building
    // a duplicate. The reference precedes the bound: an eviction there releases
    // another state's folders, which this one may name too. Every step after
    // the insertion runs whatever another throws, so a throwing log line
    // cannot skip the bound.
    // [LAW:dataflow-not-control-flow]
    runInAction(() => this.entries.set(key, entry));
    runEach([
      () => {
        if (loaded.state !== null)
          this.log("info", pluginLoadLine(loaded.layers, loaded.state));
      },
      () => this.fit(entry),
      () =>
        this.log(
          "info",
          `render-cache entry projectDir=${projectDir} cwd=${cwd} load=${entry.state.load.key.slice(0, 12)} compile=${entry.state.load.compile.key.slice(0, 12)} entries=${this.entries.size} compiles=${this.compiles.size} accounted=${mb(this.accountedBytes())}/${mb(this.budgetBytes)}MB`,
        ),
      // An entry just created was drawn by no session.
      () => this.observers.onReload(entry, [], { kind: "open" }, loaded.kind),
    ]);

    return entry;
  }

  // [LAW:no-ambient-temporal-coupling] A render references the state it draws
  // with for as long as it runs — across the payload await, where another
  // session's first render can evict its entry and a saved file can reload
  // it. Either retires the state; the cache disposes it when this reference is
  // released, so the render finishes on the state it resolved its payload
  // from. `using` at the call site releases on
  // every exit, a throw included.
  reference(origin: RenderOrigin): RenderReference {
    const entry = this.getOrCreate(origin);
    return this.referenceState(entry, entry.state);
  }

  // The reference on `entry`'s state that `reference` and `referenceView` hand out.
  private referenceState(
    entry: CacheEntry,
    state: DslRenderState,
  ): RenderReference {
    const reference = this.referencesOf(state);
    reference.count++;
    let released = false;
    return {
      entry,
      state,
      [disposeSymbol]: () => {
        // [LAW:no-silent-failure] A second release would count a render that
        // is not there, and a later render's reference would then read as none.
        if (released) throw new Error("render-cache reference released twice");
        released = true;
        reference.count--;
        this.reclaim(state, reference);
      },
    };
  }

  // [LAW:no-ambient-temporal-coupling] A render's reference on the session's view
  // of the state it draws with, for the same reason as `reference`: a move, a
  // reload, an eviction or the host's retire retires the view, and the cache
  // disposes it when this reference is released.
  //
  // [LAW:single-enforcer] `facts` is the request the render is drawn for: the
  // view draws by it from here, opened (openView) or kept (`requested`), so
  // no view is drawn for another request.
  referenceSession(origin: RenderOrigin, facts: F): SessionReference<S, F> {
    const entry = this.getOrCreate(origin, facts.sighting.sessionId);
    const reference = this.referenceState(entry, entry.state);
    let view: SessionView<S, F>;
    let lease: ViewReferences;
    try {
      view = this.viewOf(reference.entry, reference.state, facts, "request");
      lease = this.leaseOf(view);
    } catch (err) {
      // [LAW:no-ambient-temporal-coupling] The state reference is this call's
      // until the returned reference carries it: a throw before then releases it,
      // or the state could never be reclaimed.
      reference[disposeSymbol]();
      throw err;
    }
    return this.referenceViewOf(reference, view, lease);
  }

  // [LAW:single-enforcer] The one way every session's view follows what it
  // is drawn from when that moves between requests: an edit opening, moving
  // or ending, a level held or let go, a config offered. Run as each turn
  // ends and before a due turn draws, so pushed frames and click validation
  // see what the session draws now. Each session settles on its own, and
  // stalls no other session's settle.
  settleViews(): void {
    const sessions = new Set([
      ...this.views.keys(),
      ...[...this.pins.keys()].filter((sid) => this.openFailures.has(sid)),
    ]);
    for (const sessionId of sessions)
      try {
        this.settle(sessionId);
      } catch (error) {
        // [LAW:no-silent-failure] The settle tries a move once; the session's
        // next request opens the same entries again and draws the throw on
        // its bar.
        this.log(
          "error",
          `session view settle failed sid=${JSON.stringify(sessionId)}: ${String(error)}`,
        );
      }
  }

  // The session's view moved onto the entry it is drawn from now, brought up
  // to what that entry is offered, and the entries it owned and no longer
  // draws let go. A session already drawing a current load of its entry is
  // left as it is, so a turn reorders no entry it did not use.
  private settle(sessionId: SessionId): void {
    const view = this.views.get(sessionId);
    const previous =
      view !== undefined
        ? { entry: this.leaseOf(view).entry, requestOf: view.facts }
        : this.pinnedFailure(sessionId);
    if (previous === undefined) return;
    const { origin } = previous.entry;
    const whole = this.wholeInput(origin, sessionId);
    // [LAW:no-ambient-temporal-coupling] A move is tried once: a load that
    // throws is tried again when what the session draws from moves (the
    // whole bar it is offered, or the level key it holds), or by its next
    // request, never by every turn and due draw between.
    const samples = this.samplesFor(sessionId);
    const aim = `${whole.key}\0${whole.offered.digest}\0${this.deps.sessionState.get(sessionId, LEVEL_KEY)}\0${samples}`;
    if (this.aims.get(sessionId) === aim) return;
    this.aims.set(sessionId, aim);
    const changeSamples =
      view !== undefined && view.program.samples !== samples;
    if (!changeSamples && this.drawsCurrent(previous.entry, whole, sessionId))
      return;
    const { entry, key, at } = this.drawnFrom(origin, sessionId);
    // A reload already opened its successor. A change of layout on the
    // same entry also needs fresh parts, owned by a fresh view registry.
    if (
      entry !== previous.entry ||
      (changeSamples && this.views.get(sessionId) === view)
    ) {
      this.viewOf(entry, entry.state, previous.requestOf(sessionId), "reload");
      // [LAW:nothing-unseen] Which entry a session draws, and at which level,
      // is a line whenever it moves.
      this.log(
        "info",
        `session view moved sid=${JSON.stringify(sessionId)} level=${at} samples=${samples} entry=${JSON.stringify(key)}`,
      );
    }
    this.dropOwned(sessionId, new Set([entry, entry.whole]));
    this.observers.onViewChanged(sessionId);
  }

  // Whether `drawn` is a current load of what `session` is drawn from now,
  // read without touching an entry.
  private drawsCurrent(
    drawn: CacheEntry,
    whole: EntryInput,
    session: SessionId,
  ): boolean {
    const wholeEntry = this.entries.get(whole.key);
    if (wholeEntry === undefined || !holdsLoadOf(wholeEntry, whole.offered))
      return false;
    const target = this.levelOf(whole, wholeEntry, session).level ?? whole;
    return (
      this.entries.get(target.key) === drawn &&
      holdsLoadOf(drawn, target.offered)
    );
  }

  // The entries that were the session's own (an edit's draft, a level view
  // of it), but for those it still draws.
  private dropOwned(
    sessionId: SessionId,
    drawn: ReadonlySet<CacheEntry>,
  ): void {
    for (const [key, entry] of [...this.entries])
      if (
        entry.owner === sessionId &&
        !drawn.has(entry) &&
        this.entries.get(key) === entry
      )
        this.drop(key, entry, "evict");
  }

  // [LAW:single-enforcer] The door to a session's current view, referenced for a
  // synchronous read as `referenceSession` references one, or none: a frame's draw and
  // the lane declaration's read of each view. It creates nothing — no entry,
  // no view, no declaration — so a frame performs no I/O; only an event opens
  // a view (ViewOpening).
  referenceView(sessionId: SessionId): SessionReference<S, F> | null {
    const view = this.views.get(sessionId);
    if (view === undefined) return null;
    // Taken before the state reference, so a throw leaves nothing referenced.
    const lease = this.leaseOf(view);
    // [LAW:one-source-of-truth] The state referenced is the one the view is of.
    return this.referenceViewOf(
      this.referenceState(lease.entry, view.state),
      view,
      lease,
    );
  }

  // The shared committed state, without changing the cache's use order.
  committedState(origin: RenderOrigin): DslRenderState | null {
    return this.entries.get(originKey(origin))?.state ?? null;
  }

  // `referenced` with `lease` on `view` beside it, both released by the one
  // `using`. Nothing in it throws, so `referenced` is never stranded.
  private referenceViewOf(
    reference: RenderReference,
    view: SessionView<S, F>,
    lease: ViewReferences,
  ): SessionReference<S, F> {
    lease.count++;
    let released = false;
    return {
      entry: reference.entry,
      state: reference.state,
      view,
      [disposeSymbol]: () => {
        if (released)
          throw new Error("render-cache view reference released twice");
        released = true;
        lease.count--;
        this.reclaimView(view, lease);
        reference[disposeSymbol]();
      },
    };
  }

  // Why the session has no view, when its last opening threw: what a frame
  // draws in place of the view `referenceView` found none of.
  openFailure(sessionId: SessionId): { readonly error: unknown } | null {
    return this.openFailures.get(sessionId) ?? null;
  }

  private pinnedFailure(sessionId: SessionId): OpenFailure<F> | undefined {
    return this.pins.has(sessionId)
      ? this.openFailures.get(sessionId)
      : undefined;
  }

  // [LAW:carrying-cost] Open feeds own their failures. Inactive errors keep
  // only the latest bounded set, including after the last feed unpins.
  private trimOpenFailures(): void {
    if (this.openFailures.size <= MAX_UNPINNED_FAILURES) return;
    const idle = [...this.openFailures.keys()].filter(
      (sid) => !this.pins.has(sid),
    );
    for (const sid of idle.slice(0, -MAX_UNPINNED_FAILURES))
      this.openFailures.delete(sid);
  }

  // [LAW:no-ambient-temporal-coupling] An open feed's pin on its session,
  // from the feed's open to its close (src/daemon/frame-feed.ts). Keyed by
  // session, so it follows the view wherever a request or a reload moves it.
  pin(sessionId: SessionId): () => void {
    this.pins.set(sessionId, (this.pins.get(sessionId) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) throw new Error("render-cache pin released twice");
      released = true;
      const left = (this.pins.get(sessionId) ?? 0) - 1;
      if (left > 0) this.pins.set(sessionId, left);
      else {
        this.pins.delete(sessionId);
        this.trimOpenFailures();
      }
    };
  }

  private samplesFor(session: SessionId): DebugSamples {
    return debugTools((key) => this.deps.sessionState.get(session, key))
      .samples;
  }

  // The session's view of `state`: the one it has, or a new one replacing it.
  private viewOf(
    entry: CacheEntry,
    state: DslRenderState,
    facts: F,
    by: ViewOpening,
  ): SessionView<S, F> {
    const sessionId = facts.sighting.sessionId;
    const current = this.views.get(sessionId);
    const samples = this.samplesFor(sessionId);
    if (current?.state === state && current.program.samples === samples) {
      // Move to end (most recently used), as getOrCreate does an entry.
      runInAction(() => {
        this.views.delete(sessionId);
        this.views.set(sessionId, current);
      });
      // A request is the one the view draws by from here.
      current.requested?.(facts);
      return current;
    }
    // [LAW:no-ambient-temporal-coupling] The new view opens before the old one
    // is retired, as a reload's successor does, and enters at the end, the
    // most recently used, as a kept view moves there. The old view is retired
    // whether or not the new one opens: the session's render resolved to
    // another entry either way.
    // A request can move the view between settles. Its old aim no
    // longer describes the view a feed will see on the next turn.
    if (by === "request") this.aims.delete(sessionId);
    runInAction(() => this.views.delete(sessionId));
    let view: SessionView<S, F>;
    try {
      view = this.opened(entry, state, facts, by, samples);
    } finally {
      if (current !== undefined) this.retireView(current, "moved");
    }
    // A view is charged to the budget like an entry.
    this.fit(entry);
    return view;
  }

  // [LAW:single-enforcer] The one way the cache opens a view: drawn by
  // `facts` from this turn (openView) and entered. Its caller charges it to
  // the budget, once however many it opens.
  private opened(
    entry: CacheEntry,
    state: DslRenderState,
    facts: F,
    by: ViewOpening,
    samples: DebugSamples,
  ): SessionView<S, F> {
    const sessionId = facts.sighting.sessionId;
    const { currentRequest } = this.deps;
    let view: SessionView<S, F>;
    try {
      const program = programFor(state, samples, (key, input) =>
        this.compileOf(key, input),
      );
      view = openView(
        state,
        facts,
        {
          source: this.deps.source,
          changed: (sid) => this.observers.onViewChanged(sid),
          log: this.log,
          configAccess: () => this.accessTo(entry),
          whole: () => ({
            config: wholeBarOf(entry),
            authoredRoots: entry.whole.state.authoredRoots,
          }),
        },
        currentRequest === undefined
          ? undefined
          : () => currentRequest(sessionId),
        program,
      );
      try {
        this.serveCompile(program.key, program.compiled);
      } catch (error) {
        view.dispose();
        throw error;
      }
    } catch (error) {
      this.openFailures.delete(sessionId);
      this.openFailures.set(sessionId, {
        entry,
        requestOf: currentRequest ?? (() => facts),
        error,
      });
      this.trimOpenFailures();
      throw error;
    }
    this.openFailures.delete(sessionId);
    runInAction(() => this.views.set(sessionId, view));
    this.viewReferences.set(view, { entry, count: 0, retired: null });
    this.log(
      "info",
      `session view opened sid=${JSON.stringify(sessionId)} by=${by} cwd=${state.at.cwd} samples=${samples} compile=${view.program.key.slice(0, 12)} views=${this.views.size}`,
    );
    return view;
  }

  // [LAW:one-source-of-truth] A draft holds its original file content for
  // preview. Only the current host observation says if it can write through.
  //
  // What may be written is the whole bar's at every level, since a save
  // writes files the view may leave out. A load is said by the whole bar's
  // and then the drawn level's, so a level that does not load is said too.
  private accessTo(drawn: CacheEntry): ConfigAccess {
    const { whole } = drawn;
    const held = this.configDeliveries.get(originKey(whole.origin));
    if (held === undefined)
      return {
        kind: "unavailable",
        error: "No current config is held for this session",
      };
    // [LAW:one-source-of-truth] The load of the entry the view draws gates
    // its writes: a draft that loads can save over a committed file that
    // does not. An entry whose latest load threw holds no load of what it
    // was offered, whatever it last loaded.
    const error =
      [whole, drawn]
        .map((entry) => entry.fault ?? entry.lastError)
        .find((thrown) => thrown !== null) ?? null;
    if (error !== null) return { kind: "unavailable", error };
    // [LAW:no-silent-failure] A file that cannot be read is one the load left
    // out and the bar names; every other file still takes its saves, judged
    // by what the host reads now, never by the files a draft was built from.
    const { chain } = held.snapshot;
    return {
      kind: "available",
      roles: chain
        .filter(({ content }) => writable(content))
        .map(({ role }) => role),
      unreadable: chain.flatMap(({ path, content }) =>
        content.kind === "unreadable"
          ? [unreadableFile(path, content.error)]
          : [],
      ),
    };
  }

  private leaseOf(view: SessionView<S, F>): ViewReferences {
    const lease = this.viewReferences.get(view);
    // [LAW:no-silent-failure] As holdOf: every view handed out was entered.
    if (lease === undefined) throw new Error("render-cache view never served");
    return lease;
  }

  // The cache stopped serving `view`; its teardown is due now, or when the
  // last render referencing it returns.
  private retireView(view: SessionView<S, F>, reason: ViewClose): void {
    if (this.views.get(view.sessionId) === view)
      runInAction(() => this.views.delete(view.sessionId));
    const successor = this.views.get(view.sessionId);
    this.presentations.retireView(
      view.sessionId,
      view.presentationTargets,
      successor === undefined
        ? "none"
        : successor.state === view.state
          ? successor.presentationTargets
          : "reload",
    );
    view.retire();
    const lease = this.leaseOf(view);
    lease.retired = { reason, references: lease.count };
    this.reclaimView(view, lease);
  }

  // [LAW:single-enforcer] The one place a view is disposed: retired and unreferenced.
  private reclaimView(view: SessionView<S, F>, lease: ViewReferences): void {
    if (lease.retired === null || lease.count > 0) return;
    this.viewReferences.delete(view);
    this.releaseCompile(view.program.key);
    this.log(
      "info",
      `session view closed sid=${JSON.stringify(view.sessionId)} reason=${lease.retired.reason} released=${view.dispose()} references=${lease.retired.references} views=${this.views.size}`,
    );
  }

  // [LAW:single-enforcer] The host ended the session (its collector's
  // sweep): its view closes, and the failure no feed shows goes with it.
  retireSession(sessionId: SessionId): void {
    this.openFailures.delete(sessionId);
    this.aims.delete(sessionId);
    const view = this.views.get(sessionId);
    if (view !== undefined) this.retireView(view, "idle");
    this.presentations.retire(sessionId);
    this.dropOwned(sessionId, new Set());
  }

  // [LAW:one-source-of-truth] What every session's open view needs read: the
  // plugin sources its config declares, at their storage folders, the runs
  // its `shell` and `file` sources name, and the variables of the session's
  // environment its `env` sources read. A declaration observes the current
  // views and what each sources from the host.
  // [LAW:one-source-of-truth] The origins the entries load from. An origin's
  // config is held as long as an entry at it lives, not as long as a session:
  // a session retires when idle while its entry stays to draw it again.
  origins(): readonly RenderOrigin[] {
    return [
      ...new Map(
        [...this.entries.values()].map(
          ({ origin }) => [originKey(origin), origin] as const,
        ),
      ).values(),
    ];
  }

  // [LAW:one-source-of-truth] A retired state can still serve an in-flight
  // draw. Its folders go with its last reader, just like its compile.
  managedFolders(): readonly string[] {
    const folders = new Set<string>();
    for (const state of this.stateReferences.keys())
      for (const folder of state.sources.values()) folders.add(folder);
    return [...folders].sort();
  }

  configSelections() {
    return [...this.entries]
      .filter(([key, entry]) => key === originKey(entry.origin))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, { origin, selected }]) => ({
        origin,
        digest: selected.kind === "authored" ? selected.digest : null,
      }));
  }

  subscriptions(): Pick<Subscriptions, "sources"> {
    return {
      sources: Object.fromEntries(
        [...this.views].map(([session, view]) => [
          session,
          subscriptionsOf(view),
        ]),
      ),
    };
  }

  // The cache's teardown: every entry is dropped, so its state is disposed now
  // or when the render referencing it returns. The entries' registries would
  // otherwise keep the cache, and every compile it serves, alive for as long
  // as the process runs.
  close(): void {
    if (this.closed) return;
    this.lifetime.abort(new Error("the render cache closed"));
    const entries = this.entries.size;
    for (const [key, entry] of this.entries) this.drop(key, entry, "close");
    runInAction(() => this.configDeliveries.clear());
    // [LAW:one-source-of-truth] Every state left in `stateReferences` is retired and
    // waits on a render, so `retired` is the count of teardowns deferred.
    this.log(
      "info",
      `render-cache closed entries=${entries} deferred=${this.stats.retired}`,
    );
  }

  // [LAW:single-enforcer] Opening an entry, reloading a committed config,
  // and rebuilding a draft all choose the served state here.
  // [LAW:no-silent-failure] A closed cache disposed every state it built; one
  // built after would hold timers and watchers nothing tears down.
  private selectState(
    origin: RenderOrigin,
    revision: ConfigRevision,
    previous: SelectedState | null,
  ): { readonly loaded: LoadOutcome; readonly selected: SelectedState } {
    const { snapshot, digest } = revision;
    if (this.closed) throw new Error("render cache used after close");
    const retained =
      previous?.kind === "authored" &&
      retainsConfig(origin.target, previous.repo, snapshot.repo)
        ? previous
        : null;
    const bundled = previous?.kind === "bundled" ? previous : null;
    const { cwd } = origin;
    const { repo } = snapshot;
    const loaded = loadOrigin(
      cwd,
      revision,
      this.deps,
      (retained ?? bundled)?.state ?? null,
      this.loads,
    );
    if (loaded.state !== null)
      return {
        loaded,
        selected: { kind: "authored", state: loaded.state, digest, repo },
      };
    if (retained !== null) return { loaded, selected: retained };
    // [LAW:carrying-cost] The same load identity keeps the bundled state and
    // views when an authored edit only changes the diagnostic.
    const state = fallbackState(
      cwd,
      snapshot,
      this.deps,
      bundled?.state ?? null,
      this.loads,
    );
    return {
      loaded,
      selected: bundled?.state === state ? bundled : { kind: "bundled", state },
    };
  }

  // [LAW:no-silent-failure] An entry loads, and a click writes, only from the
  // snapshot the host handed in for its origin. None is an event the renderer
  // did not park until its origin's `config` came: a bug, said with the
  // origin.
  snapshotFor(origin: RenderOrigin): ConfigSnapshot {
    return this.held(origin).snapshot;
  }

  private held(origin: RenderOrigin): ConfigRevision {
    if (this.closed) throw new Error("render cache used after close");
    const held = this.configDeliveries.get(originKey(origin));
    if (held === undefined)
      throw new Error(
        `no config is held for origin projectDir=${valueOf(origin.projectDir)} cwd=${valueOf(origin.cwd)} configFile=${valueOf(origin.target.path ?? "-")}: an event that needs it was not parked for its config`,
      );
    return held;
  }

  // [LAW:single-enforcer] The one way an entry leaves the map: the map stops
  // serving it, and its state is retired.
  private drop(
    key: string,
    entry: CacheEntry,
    reason: Teardown["reason"],
  ): void {
    runInAction(() => this.entries.delete(key));
    // [LAW:single-enforcer] A level entry is a view of its whole entry, as a
    // view is a child of its state: it goes with it, so no level entry is
    // left reading access off an entry the map no longer serves.
    for (const [cutKey, cut] of [...this.entries])
      if (cut.whole === entry && this.entries.get(cutKey) === cut)
        this.drop(cutKey, cut, reason);
    for (const [session, failure] of this.openFailures)
      if (failure.entry === entry) this.openFailures.delete(session);
    this.retire(entry.state, reason, null);
  }

  get stats(): RenderCacheStats {
    let referenced = 0;
    let retired = 0;
    for (const reference of this.stateReferences.values()) {
      if (reference.count > 0) referenced++;
      if (reference.retired !== null) retired++;
    }
    let retiredViews = 0;
    for (const lease of this.viewReferences.values()) {
      if (lease.retired !== null) retiredViews++;
    }
    return {
      size: this.entries.size,
      referenced,
      retired,
      compiles: this.compiles.size,
      loads: this.loads.size,
      views: this.views.size,
      pinned: this.pins.size,
      retiredViews,
      passages: this.presentations.stats().passages,
      accountedBytes: this.accountedBytes(),
      budgetBytes: this.budgetBytes,
    };
  }

  // [LAW:single-enforcer] The one place the cache's bounds are enforced — its
  // bytes and its count — run after every change to what the map serves (an
  // insertion, a reload): least recently used first, until the map fits both
  // — never `served`, the entry the change was for, which a render is about
  // to draw.
  private fit(served: CacheEntry): void {
    // A change to what the map serves can leave a load no entry names.
    this.releaseLoads();
    const fits = (): boolean =>
      this.entries.size <= this.maxEntries &&
      this.accountedBytes() <= this.budgetBytes;
    // [LAW:no-ambient-temporal-coupling] An open feed protects the entry its
    // view draws or will retry, and the whole entry that one cuts, which
    // decides its access. A frame never rebuilds either (`referenceView`).
    const pinned = new Set(
      [...this.pins.keys()].flatMap((sessionId) => {
        const view = this.views.get(sessionId);
        const entry =
          view === undefined
            ? this.openFailures.get(sessionId)?.entry
            : this.leaseOf(view).entry;
        return entry === undefined ? [] : [entry, entry.whole];
      }),
    );
    const kept = new Set([served, served.whole, ...pinned]);
    for (const [key, evicted] of [...this.entries]) {
      if (fits()) return;
      if (kept.has(evicted) || this.entries.get(key) !== evicted) continue;
      this.drop(key, evicted, "evict");
    }
    // [LAW:no-silent-failure] Nothing left to evict: the entry served, the
    // entries open feeds draw, and their sessions' views alone exceed the
    // budget.
    if (!fits())
      this.log(
        "warn",
        `render-cache over budget entries=${this.entries.size} views=${this.views.size} pinned=${pinned.size} accounted=${mb(this.accountedBytes())}/${mb(this.budgetBytes)}MB`,
      );
  }

  // [LAW:single-enforcer] `selectState`, entered: a state the selection built
  // is served, or disposed when serving it throws, so no build is left with
  // no owner to tear down its watchers and timers.
  private enter(
    origin: RenderOrigin,
    revision: ConfigRevision,
    previous: SelectedState | null,
  ): { readonly loaded: LoadOutcome; readonly selected: SelectedState } {
    const chosen = this.selectState(origin, revision, previous);
    const { state } = chosen.selected;
    if (state === previous?.state) return chosen;
    try {
      this.serve(state);
    } catch (error) {
      state.registry.dispose();
      throw error;
    }
    return chosen;
  }

  // The cache starts serving `state`: unreferenced, and not yet retired — and the
  // compile it carries is the table's for its key. Whatever can throw runs
  // before the cache holds it, so a throw leaves nothing entered.
  private serve(state: DslRenderState): void {
    this.serveCompile(state.load.compile.key, state.compiled);
    runInAction(() =>
      this.stateReferences.set(state, { count: 0, retired: null }),
    );
  }

  // [LAW:single-enforcer] Directory states and preview views publish into
  // the same table. No failed load or view opening owns a compile.
  private serveCompile(key: string, compiled: CompiledConfig): void {
    const held = this.compiles.get(key);
    // [LAW:no-silent-failure] compileOf hands a build the table's compile for
    // its key, so a second compile under one key is a cache bug: overwriting
    // it would leave the first alive and uncounted.
    if (held !== undefined && held !== compiled)
      throw new Error(
        `render cache: a second compile for key ${key.slice(0, 12)}`,
      );
    if (held === undefined)
      this.log(
        "info",
        `render-cache compile built key=${key.slice(0, 12)} compiles=${this.compiles.size + 1}`,
      );
    this.compiles.set(key, compiled);
  }

  private releaseCompile(key: string): void {
    // [LAW:no-ambient-temporal-coupling] Retired readers still own the
    // compile until their final reference returns.
    for (const state of this.stateReferences.keys())
      if (state.load.compile.key === key) return;
    for (const view of this.viewReferences.keys())
      if (view.program.key === key) return;
    this.compiles.delete(key);
  }

  private referencesOf(state: DslRenderState): StateReferences {
    const reference = this.stateReferences.get(state);
    // [LAW:no-silent-failure] Every state the map serves was entered at its
    // creation or its reload; one that was not is a cache bug, not a miss.
    if (reference === undefined)
      throw new Error("render-cache state never served");
    return reference;
  }

  // The cache stopped serving `state`: it left the map, or a reload
  // replaced it with `successor`. Its teardown is due — now, or at its last
  // reader's return.
  private retire(
    state: DslRenderState,
    reason: Teardown["reason"],
    successor: CacheEntry | null,
  ): void {
    // [LAW:single-enforcer] A view is a child of its state: the state going
    // retires every view of it first, so each is disposed before or with it.
    // [LAW:no-ambient-temporal-coupling] A reload opens each view's successor
    // over the new state first, drawn by the request the old one drew by, so
    // the next frame draws the successor or its opening's failure, never the
    // retired view.
    for (const view of [...this.views.values()]) {
      if (view.state !== state) continue;
      if (successor !== null)
        this.reopen(successor, view.sessionId, view.facts);
      this.retireView(view, reason);
    }
    const reference = this.referencesOf(state);
    reference.retired = { reason, references: reference.count };
    this.reclaim(state, reference);
  }

  // [LAW:single-enforcer] A reload opens a successor once. A failed opening
  // remains visible to its feed and leaves the other sessions recoverable.
  private reopen(
    entry: CacheEntry,
    session: SessionId,
    requestOf: (session: SessionId) => F,
  ): void {
    try {
      this.opened(
        entry,
        entry.state,
        requestOf(session),
        "reload",
        this.samplesFor(session),
      );
    } catch (error) {
      this.log(
        "error",
        `session view reopen failed sid=${JSON.stringify(session)}: ${String(error)}`,
      );
    }
  }

  // [LAW:single-enforcer] The one place a state is disposed: once it is
  // retired AND unreferenced, from whichever of the two transitions came last. The
  // registry owns timers, fs watchers and MobX reactions — dropping it
  // without dispose leaks every handle the config declared.
  private reclaim(state: DslRenderState, reference: StateReferences): void {
    if (reference.retired === null || reference.count > 0) return;
    runInAction(() => this.stateReferences.delete(state));
    this.log(
      "info",
      configDisposeLine(reference.retired, state.registry.dispose()),
    );
    this.releaseCompile(state.load.compile.key);
    this.releaseLoads();
  }

  // [LAW:one-source-of-truth] The sessions whose views draw from `entry`'s
  // state.
  private sessionsOn(entry: CacheEntry): SessionId[] {
    return [...this.views.values()]
      .filter((view) => view.state === entry.state)
      .map((view) => view.sessionId);
  }

  // Re-populate `entry` from `snapshot`, for `cause`.
  //
  // - Load success: swap the fresh state in, retire the prior one.
  // - Load failure: keep the prior state if still approved, otherwise serve
  //   the current snapshot's bundled default. Both report the load error.
  //
  // [LAW:single-enforcer] hot-reload contract: any reload that produces a
  // new DslConfig retires the old state, and `reclaim` disposes its
  // SourceRegistry — at once when no render references it, else when the last
  // one returns. Dropping the reference without that would leak every
  // timer, watcher and MobX reaction it owns.
  //
  // [LAW:single-enforcer] One publish point for "this reload completed":
  // straight-line, so the signal structurally cannot be skipped by whichever
  // arm the load took.
  private reloadInto(
    entry: CacheEntry,
    revision: ConfigRevision,
    cause: LoadCause,
  ): void {
    // [LAW:no-ambient-temporal-coupling] Retry only the failures held before
    // this observation. A successor that fails here waits for a new one.
    const retry = [...this.openFailures].filter(
      ([session, failed]) => failed.entry === entry && this.pins.has(session),
    );
    const sessions = [
      ...this.sessionsOn(entry),
      ...retry.map(([session]) => session),
    ];
    // A reload whose build inputs did not move keeps its state and live views.
    const served = entry.state;
    // [LAW:no-ambient-temporal-coupling] The entry takes the load once the
    // cache serves its build. A throw before leaves the entry on the revision
    // it had, holding the throw as its fault, and the next use loads again
    // (`reconcile`).
    let chosen: ReturnType<typeof this.enter>;
    try {
      chosen = this.enter(entry.origin, revision, entry.selected);
    } catch (error) {
      // [LAW:one-source-of-truth] The bar says what the turn's failure says.
      const fault = rendererFailureOf(error).message;
      runInAction(() => {
        entry.fault = fault;
      });
      // [LAW:nothing-unseen] Every attempt that throws is a line, so a fault
      // that persists shows how often it was retried and when it cleared.
      this.log(
        "error",
        `config load threw projectDir=${valueOf(entry.origin.projectDir)} cwd=${valueOf(entry.origin.cwd)} cause=${cause.kind} error=${JSON.stringify(fault)}`,
      );
      throw error;
    }
    const { loaded, selected } = chosen;
    const replaced = selected.state !== served;
    runInAction(() => {
      entry.revision = revision;
      entry.selected = selected;
      entry.lastError = loaded.error;
      entry.fault = null;
      entry.lastWarnings = loaded.warnings;
    });
    // Every step after the take runs whatever another throws, and their
    // throws are raised together: a step one throw skipped would stay
    // skipped, since the entry's revision says the load is done.
    runEach([
      () => {
        if (loaded.state !== null)
          this.log("info", pluginLoadLine(loaded.layers, loaded.state));
      },
      () => {
        if (replaced) this.retire(served, "reload", entry);
      },
      ...(replaced || loaded.state !== null ? retry : []).map(
        ([session, failure]) =>
          () =>
            this.reopen(entry, session, failure.requestOf),
      ),
      // A reload can move the entry onto a compile no other entry carries,
      // and charges the views it reopened, once their predecessors are
      // retired.
      () => this.fit(entry),
      () => this.observers.onReload(entry, sessions, cause, loaded.kind),
    ]);
  }

  get size(): number {
    return this.entries.size;
  }

  // [LAW:single-enforcer] One read path for "any session's view" used by
  // the debug protocol's introspection (`debug vars` / `segments` / `config`).
  // Reads existing views — does NOT open one, so debug introspection never
  // has the side effect of creating a fresh cache entry (with its own
  // SourceRegistry timers/watchers) tied to the daemon's own `process.cwd()`.
  // The most recently rendered session's, since `views` is kept in use order.
  // Null while no session's view is open; debug responses are empty in that
  // case by construction.
  latestView(): SessionView<S, F> | null {
    return [...this.views.values()].at(-1) ?? null;
  }

  // [LAW:single-enforcer] Receipt targets live as long as their view and
  // surface do. The owner accepts only an observation from the current one.
  acceptFrame(id: number, candidate: FrameCandidate) {
    const { session, by, target } = candidate;
    if (this.views.get(session)?.presentationTargets[by] !== target)
      return null;
    if (!candidate.transition) return this.presentations.accept(id, candidate);
    return runInAction(() =>
      this.presentations.accept(id, candidate, (drawn, clock) => {
        const store = this.deps.sessionState;
        const current = heldRecord(
          readTransition(store.get(session, SETTINGS_TRANSITION_KEY)),
          this.log,
        );
        // A later click can replace the tracks between draw and receipt. Its
        // anchor also wins in memory, so the next draw and handoff agree.
        if (!current || sameClock(current.clock, clock)) return clock;
        if (!sameTracks(current, drawn)) return current.clock;
        store.set(
          session,
          SETTINGS_TRANSITION_KEY,
          JSON.stringify({ ...current, clock }),
        );
        return clock;
      }),
    );
  }

  // What the diagnostic under `key` copies in the frame renderer `by` last
  // delivered for the session; undefined while that renderer's last frame
  // did not list it. Reads, never opens, like latestView.
  drawnCopy(
    sessionId: SessionId,
    by: Drawing["by"],
    key: string,
  ): string | undefined {
    return this.presentations.copy(sessionId, by, key);
  }

  // Closing a feed retires that surface's presentation and the receipts
  // still on their way to it.
  stopDrawing(sessionId: SessionId, by: Drawing["by"]): void {
    const view = this.views.get(sessionId);
    if (view !== undefined) view.presentationTargets[by] = Symbol();
    this.presentations.stopDrawing(sessionId, by);
  }
}
