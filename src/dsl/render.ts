import {
  hearClockReads,
  timedAnswer,
  type ClockReads,
} from "../template-engine/engine.js";
import { placementScope } from "../template-engine/scope.js";
import type { LayerIdentities } from "../config/config-snapshot.js";
import {
  withDebugSegments,
  type DebugSamples,
} from "../config/debug-segments.js";
import { commitAgeHelpers } from "../config/commit-age.js";
import {
  sharedHelpers,
  type HelperScope,
} from "../config/loader/template-scope.js";
import {
  compileTemplates,
  ownsPartials,
} from "../config/loader/compile-templates.js";
// [LAW:single-enforcer] registerCompiled + drawDsl are THE two spine
// functions the daemon calls verbatim (through its render cache).
// registerDslConfig is registerCompiled over a fresh compile, for tests and
// one-shot draws. No parallel registration path, no alternate render path.
//
// [LAW:one-source-of-truth] registerDslConfig is the single JSON-shape →
// runtime translation. Every VariableDecl kind maps to exactly one
// SourceRegistry.declare* call here, and template pre-compilation happens
// exactly once (at registration, not per render).
//
// [LAW:dataflow-not-control-flow] Both functions execute unconditionally;
// the input values (kind discriminators, layout length, palette presence)
// govern output, not whether operations run.

import { cellParts, type LaidCell } from "../template-engine/layout.js";
import { type RegionalSettings } from "../utils/region.js";
import { sha256Text } from "../utils/sha256.js";
import { Style, type ColorDepth, type RichText } from "@promptctl/rich-js";
import { type Template } from "@promptctl/go-template-js";
import type { Instant } from "../utils/instant.js";
import {
  type ValidatedConfig,
  type ResolvedVariableDecl,
  type CacheDecl,
  type LayoutNode,
  type ParseDecl,
  type PresetDecl,
  type SegmentNode,
  type SettingValue,
  type SourceDefault,
  type SourcePath,
  parseArm,
  settingSpelling,
  settingBeneath,
  settingsOf,
  stateVarDecls,
} from "../config/dsl-types.js";
import { QUALIFIED_LOOK } from "../config/placement-identity.js";
import type {
  DrawnGlobals,
  DrawSetting,
  inForceInputs,
} from "../config/effective-globals.js";
import type { Checkout } from "../utils/git-root.js";
import { resolveFrom } from "../utils/user-path.js";
import { PRESET_FLOOR, presetNames, presetRoot } from "../config/presets.js";
import { configOptionDomains } from "../config/edit-chrome.js";
import { isEditNamespaced } from "../config/reserved-names.js";
import { advisory, type Advisory } from "../config/loader/diagnostics.js";
import { shellEnvOf } from "../config/shell-env.js";
import type { Derivation, VariableStore } from "../var-system/store.js";
import {
  type SourceRegistry,
  parseDuration,
  type CachePolicy,
} from "../var-system/sources.js";
import type { SourceParse } from "../var-system/parse.js";
import type { JsonValue } from "../var-system/types.js";
import {
  type BuildLineOptions,
  drawPreparedStrip,
  stripChromeCols,
  stripSeamCols,
} from "../render/strip.js";
import { fittedRow, type FittedRow } from "../render/fill.js";
import { frameDeadline } from "../render/frame-deadline.js";
import {
  encodePanelTarget,
  SETTINGS_ANCHOR,
  type PanelTarget,
} from "../config/door.js";
import type { Frame, Row } from "../render/frame.js";
import {
  STILL,
  wornBy,
  type MenuFlash,
  type MotionLeft,
  type MotionSource,
  type RowKind,
} from "../render/effect.js";
import {
  beginRecord,
  recordFrom,
  sameLayoutSource,
  type FrameRecord,
} from "../render/frame-memory.js";
import {
  EXPRESSION_SLOTS,
  type Decided,
  type ExpressionSlot,
  type SlotDomains,
  type SlotValues,
  EFFECT_FLOOR,
  slotDomainsOf,
  transposedPalette,
} from "../themes/index.js";
import { ANIMATION_SPEEDS, FOLLOW_BAR } from "../themes/policy.js";
import type { DrawnMotion } from "../render/drawn-motion.js";
import {
  bindClock,
  CLOCK_FUNCTIONS,
  createCcCandybarEngine,
  evaluateWhen,
  resolveSegmentColors,
  SHOWN,
} from "../template-engine/index.js";
import {
  compileActions,
  actionFuncs,
  bindRender,
  renderBinding,
  type ActionRuntime,
} from "../render/action.js";
import { SESSION_KEY_TO_EFFECTIVE_VAR } from "../config/setting-projections.js";
import {
  placementFold,
  placementRow,
  settingTable,
  type PlacementRow,
} from "../config/setting-table.js";
import {
  type FamilyName,
  type MemberField,
  type ValuedField,
  effectiveName,
} from "../config/globals-fields.js";
import { isPolled } from "../config/lanes.js";
import {
  staleWarnings,
  type StalePick,
  type StaleWarning,
} from "./stale-warnings.js";
import { disclosureCloseFragment } from "../render/disclosure-close.js";
import { pickerFuncs } from "../render/picker.js";
import { carouselFuncs } from "../render/carousel.js";
import { themePreviewFuncs } from "../render/theme-preview.js";
import { swatchFuncs, swatchesFuncs } from "../render/swatches.js";
import {
  LAYOUT_PREVIEW,
  layoutPreviewFuncs,
} from "../render/layout-preview.js";
import { menuFuncs, type MenuRuntime } from "../render/menu.js";
import {
  createActiveSegmentRef,
  inSegment,
  type ActiveSegmentRef,
} from "../render/active-segment.js";
import {
  panelLinesFromFragments,
  panelText,
  type EvaluatedPanel,
} from "../render/panel-viewer.js";
import { readPending } from "../var-system/types.js";
import { webMotionFuncs } from "../render/web-motion.js";
import { fittedRuns } from "../render/fitted-runs.js";
import { segmentColorFuncs } from "../render/segment-color.js";
import { variableScopes, type VarScope } from "./variable-scope.js";
import {
  decoratedStyles,
  evaluateOnce,
  partsOf,
  type CompiledRule,
  type ViewParts,
} from "./parts.js";
import { declaredVariables } from "../config/loader/refs.js";
import {
  authoredRules,
  type AuthoredRule,
  projectionsOf,
  templateInstants,
} from "../config/loader/projections.js";
import { valueReads } from "../config/loader/value-reads.js";
import { SEGMENT_TEMPLATE_FIELDS } from "../config/loader/plugins.js";
import {
  barRoot,
  bandRoot,
  decorationFor,
  descend,
  textOn,
  SHADES,
  variationFor,
  type AddressStep,
  type Decor,
  type Region,
} from "../themes/decor.js";
// [LAW:one-way-deps] The node-type registry sits below this driver: it owns the
// compiled node shapes + each kind's compile/render, dispatched via nodeType().
// render.ts threads the recursion (compileChild/renderChild) in as
// capabilities; it never re-switches on node kind.
import {
  returnedBy,
  heldLine,
  nodeType,
  layoutRows,
  type Compiled,
  type CompiledNode,
  type CompiledSegment,
  type CompiledSegments,
  type CompiledSegmentNode,
  type PlacementSettings,
  type RenderedLine,
  type RenderedLines,
  type NodeCompileCtx,
  type NodeGate,
  type NodeRenderCtx,
  type Visibility,
} from "./node-registry.js";

// ─── Compiled config ───────────────────────────────────────────────────────────

// [LAW:one-source-of-truth] The full compiled artifact registerDslConfig
// produces: every segment's compiled templates AND the compiled layout tree
// (nodes with parsed `when`). drawDsl needs both; bundling them keeps the
// daemon cache holding one value, not two that could fall out of sync. The
// compiled node + segment shapes live in node-registry (the render layer that
// owns node behavior); this driver only assembles + walks them.
// A globals rule compiled once, with every path it was written at — the config's
// own `globals.<slot>` and/or `presets.<name>.globals.<slot>`, since one source
// may be authored in several fragments (save-as-preset copies globals verbatim).
export type { CompiledRule } from "./parts.js";

export interface CompiledConfig {
  readonly segments: CompiledSegments;
  // [LAW:dataflow-not-control-flow] EVERY preset's layout, compiled up front and
  // keyed by preset name — the render selects one by name rather than compiling
  // per session. This is the same move `styles` makes one level down (every
  // style's ColorAdjustment is resolved at load; the render picks one), and it is what
  // lets a per-SESSION preset pick ride a per-ENTRY compilation: one RenderCache
  // entry serves many sessions, so nothing session-shaped may be compiled here.
  // Total over `presetNames` — every selectable name, floor included — so the
  // lookup needs no absent case. A preset declaring no `root` of its own maps
  // to the config's own compiled root: the identity element, not a special
  // case.
  readonly roots: ReadonlyMap<string, CompiledNode>;
  // [LAW:locality-or-seam] The menu runtime the engine's `menu` func closes over.
  readonly menuRuntime: MenuRuntime;
  // [LAW:one-source-of-truth] The compiled template for every RULE the config
  // authored where a name could go — `style` and `palette` — in every globals
  // fragment the config-default rung reads: the config's own `globals` and each
  // preset's (the ACTIVE preset's globals read over the config's). Keyed by the rule's
  // SOURCE, because that is what the `expression` arm a render meets carries: the
  // selection names the template it needs, so no reader re-derives which
  // fragment won [LAW:dataflow-not-control-flow]. A source is present here
  // exactly when `isExpression` said some fragment's slot holds it — the same
  // predicate the loader exempted from membership and the resolution reads. Each
  // entry carries every path that source was written at, so a report about the
  // rule sends the reader to the fragment(s) holding it.
  //
  // Parsed HERE, with every other pre-parsed template, for the two reasons those
  // are: the per-render cost is an evaluation and not a parse, and a malformed
  // template is a LOAD error — the place an author expects to be told — rather
  // than a render error they would hear about once per repaint.
  readonly globalExpressions: ReadonlyMap<
    ExpressionSlot,
    ReadonlyMap<string, CompiledRule>
  >;
  // [LAW:one-source-of-truth] The single "which segment is rendering" record
  // every segment-scoped template function reads — the menu's identity, the
  // `color` func's palette, the `bgOf` func's background. Surfaced here so the
  // walk can publish into it. One instance per compiled config; mutated
  // synchronously within a single drawDsl walk (renders are sequential +
  // synchronous, so no cross-render leak) — the spatial cousin of the hue
  // cursor, one owner. [LAW:no-ambient-temporal-coupling]
  readonly activeSegment: ActiveSegmentRef;
  // [LAW:one-source-of-truth] The templates above that read the instant
  // (projections.ts): a view derives these at every draw and keeps every other
  // template's answer until what it read changes (src/dsl/parts.ts). Whether
  // the layout `{{ layoutPreview }}` lays out reads it, through its gates.
  readonly instant: ReadonlySet<Template<RichText>>;
  readonly layoutReadsInstant: boolean;
  // The domain each slot's rule answer is decided in, and the runtime the
  // compile's template functions read the render through — what a view's
  // slots settle outside a draw by.
  readonly domains: SlotDomains;
  readonly runtime: ActionRuntime;
  // Default PlacementSettings (with implied theme + declared segment settings)
  // for evaluating a segment as an unplaced `view` text panel.
  readonly panelSettings: (segName: string) => PlacementSettings;
  // [LAW:single-enforcer] Each store this compile draws from, with the parts it
  // keeps there. A store is drawn by one compile, and releases its parts with
  // its variables (VariableStore.dispose), so an entry here lives exactly as
  // long as its store.
  readonly views: WeakMap<VariableStore, ViewParts>;
}

// ─── Where variables are declared ────────────────────────────────────────────

// [LAW:types-are-the-program] The directory a session works in and the
// checkout it sits in: what a declaration takes from the place it is made,
// beside the config. `shell` sources run in `cwd`; a `{ checkout }` source
// path is joined to `checkout`. Null where discovery could not read the
// checkout (its notice is on the bar).
export interface WorkingDirectory {
  readonly cwd: string;
  readonly checkout: Checkout | null;
}

// [LAW:single-enforcer] The one join of an authored source path to a
// checkout: the path it names there, or null where it is checkout-relative and
// there is no checkout root.
export function joinedSourcePath(
  source: SourcePath,
  checkout: Checkout | null,
): string | null {
  if (typeof source === "string") return source;
  return checkout === null ? null : resolveFrom(checkout.root, source.checkout);
}

// The host reads only absolute paths, so a checkout-relative path with no
// checkout root fails its declaration, naming why, and no other file is read
// in its place.
function sourcePathAt(source: SourcePath, at: WorkingDirectory): string {
  const joined = joinedSourcePath(source, at.checkout);
  if (joined === null)
    throw new Error(
      `${JSON.stringify(source)} is read from the session checkout, and ${at.cwd} has no usable checkout root because the checkout could not be read; see the "Checkout could not be read" warning for details`,
    );
  return joined;
}

// ─── CacheDecl → CachePolicy ─────────────────────────────────────────────────

type CacheKind = CacheDecl["kind"];
type CacheOf = { [K in CacheKind]: Extract<CacheDecl, { kind: K }> };

// [LAW:dataflow-not-control-flow] One row per CacheDecl kind, stamped at load;
// the mapped type demands a row for every kind.
const CACHE_POLICY: {
  readonly [K in CacheKind]: (
    cache: CacheOf[K],
    helpers: HelperScope,
    at: WorkingDirectory,
  ) => CachePolicy;
} = {
  ttl: (cache) => ({ kind: "ttl", durationMs: parseDuration(cache.ttl) }),
  watch_file: (cache, _helpers, at) => ({
    kind: "watch_file",
    path: sourcePathAt(cache.watch_file, at),
  }),
  depends_on: (cache) => ({ kind: "depends_on", varNames: cache.depends_on }),
  key: (cache, helpers) => ({ kind: "key", template: cache.key, helpers }),
  never: () => ({ kind: "never" }),
};

// `kind` correlates the declaration with its row.
function lowerCache<K extends CacheKind>(
  kind: K,
  cache: CacheOf[K],
  helpers: HelperScope,
  at: WorkingDirectory,
): CachePolicy {
  return CACHE_POLICY[kind](cache, helpers, at);
}

const toCachePolicy = (
  cache: CacheDecl,
  helpers: HelperScope,
  at: WorkingDirectory,
): CachePolicy => lowerCache(cache.kind, cache, helpers, at);

// [LAW:one-source-of-truth] The authored parse step lowered onto the runtime
// seam — the ONE place "no `parse:`" is read as the text arm. The regex
// compiles here from the source string the loader proved compiles (and has
// its capture group). `default` crosses in the arm's own domain: the loader's
// sourceDefaultSpec is the enforcer of that pairing, so each arm's cast
// restates its stamp rather than re-checking it [LAW:parse-dont-validate];
// the store shapes a json default as it shapes a scan (toDocument).
function toSourceParse(
  parse: ParseDecl | undefined,
  dflt: SourceDefault | undefined,
): SourceParse {
  switch (parseArm(parse)) {
    case "json":
      return { kind: "json", default: dflt as JsonValue | undefined };
    case "regex":
      return {
        kind: "regex",
        pattern: (parse as { regex: string }).regex,
        default: dflt as string | undefined,
      };
    case "text":
      return { kind: "text", default: dflt as string | undefined };
  }
}

// ─── Single variable declaration ──────────────────────────────────────────────

// What declaring one variable needs beside its declaration.
interface Declaring {
  readonly registry: SourceRegistry;
  readonly name: string;
  readonly at: WorkingDirectory;
  readonly derivation: Derivation;
  readonly helpers: HelperScope;
}

type DeclKind = ResolvedVariableDecl["kind"];
type DeclOf = { [K in DeclKind]: Extract<ResolvedVariableDecl, { kind: K }> };

// [LAW:single-enforcer] One table dispatches every VariableDecl kind to its
// SourceRegistry method; the mapped type makes the compiler demand a row per
// kind. No other code path declares variables.
const DECLARE: {
  readonly [K in DeclKind]: (decl: DeclOf[K], d: Declaring) => void;
} = {
  literal: (decl, d) =>
    d.registry.declareLiteral(d.name, decl.value as string | number | boolean),
  dropped: (decl, d) => d.registry.declareFailedDocument(d.name, decl.reason),
  // [LAW:single-enforcer] A plugin source's reading is read by the managed
  // storage owner and carried by the view's payload at the source's name
  // (src/renderer/render-payload.ts); the view derives the document from it.
  source: (_decl, d) => d.registry.declareSourceDocument(d.name),
  input: (decl, d) =>
    d.registry.declareInput(
      d.name,
      decl.path,
      decl.type,
      decl.default,
      d.derivation,
    ),
  env: (decl, d) => d.registry.declareEnv(d.name, decl.name, decl.default),
  file: (decl, d) =>
    d.registry.declareFile(d.name, sourcePathAt(decl.path, d.at), {
      readMode: decl.readMode,
      cache: toCachePolicy(decl.cache, d.helpers, d.at),
      parse: toSourceParse(decl.parse, decl.default),
    }),
  shell: (decl, d) =>
    d.registry.declareShell(d.name, decl.command, {
      cwd: d.at.cwd,
      env: shellEnvOf(decl.env),
      cache: toCachePolicy(decl.cache, d.helpers, d.at),
      parse: toSourceParse(decl.parse, decl.default),
    }),
  template: (decl, d) =>
    d.registry.declareTemplate(d.name, decl.template, {
      helpers: d.helpers,
      type: decl.type,
      varDefault: decl.default,
      derivation: d.derivation,
    }),
  time: (decl, d) =>
    d.registry.declareTime(d.name, {
      format: decl.layout,
      varDefault: decl.default,
    }),
  // An unset state key reads as the declaration's default.
  state: (decl, d) =>
    d.registry.declareState(d.name, {
      key: decl.key,
      read: (raw) => raw ?? decl.default ?? null,
    }),
  // [LAW:one-source-of-truth] A placement's setting reads its fold, the one
  // every reader of its key shares (src/config/setting-table.ts).
  setting: (decl, d) => {
    const row = placementRow(decl.slot);
    d.registry.declareState(d.name, {
      key: decl.slot.key,
      read: (raw) => settingSpelling(placementFold(row, raw).value),
    });
  },
};

// `kind` correlates the declaration with its row.
function declareOne<K extends DeclKind>(
  kind: K,
  decl: DeclOf[K],
  d: Declaring,
): void {
  DECLARE[kind](decl, d);
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

// ─── registerDslConfig ────────────────────────────────────────────────────────

/**
 * Translate a validated DslConfig into the live VariableStore + SourceRegistry
 * and pre-parse all segment templates.
 *
 * Walks config.variables (global vars) and each segment's vars sub-block
 * (namespaced as segName.varName) and calls the matching SourceRegistry
 * declare* method for each VariableDecl. Also pre-parses every segment's
 * when/template/bg/fg strings once — drawDsl only evaluates.
 *
 * A fixture with one registry registers every scope here. The daemon calls
 * registerCompiled with a shared compile and gives each session its own view.
 *
 * HOT-RELOAD: pass a fresh VariableStore + SourceRegistry on each call.
 * defineBox/defineComputed throws if a variable name is already declared in
 * the same store — there is no reset or un-declare path. Callers must call
 * registry.dispose() on the old registry (to stop timers, watchers, and git
 * subscriptions) and then construct new store/registry instances before calling
 * again. Dropping the old registry without dispose() leaks resources and may
 * keep the process alive.
 *
 * [LAW:one-source-of-truth] THE JSON-shape→runtime translation. No other
 * module re-derives this mapping.
 * [LAW:dataflow-not-control-flow] The kind discriminator in declareOne selects
 * the declare* call; no special-casing beyond the closed source-kind set.
 *
 * [LAW:one-source-of-truth] Segment-local vars: stored under the namespaced
 * key segName.varName, referenced from templates ONLY via that namespaced
 * form. The scope proxy resolves keys literally present in the store, and the
 * loader's cross-ref validator enforces the identical rule at load time (a
 * bare own-segment ref is a load diagnostic naming the namespaced form).
 * Validator and runtime share one definition of what a template may
 * reference; bare-name aliasing is deliberately NOT a thing — it would make a
 * ref's meaning depend on which segment is rendering instead of on the ref
 * string alone.
 */
export function registerDslConfig(
  config: ValidatedConfig,
  registry: SourceRegistry,
  // [LAW:no-silent-failure] Required: `cwd` is the directory `shell` sources
  // run in, and the daemon's own process.cwd() is whichever shell spawned it,
  // so a default here would be that wrong answer; the checkout is the
  // directory's, which only discovery can read.
  at: WorkingDirectory,
): RegisteredConfig {
  const { compiled, loadWarnings } = registerCompiled(
    compileIdentityOf(config, registry.region),
    registry,
    at,
    compileAlone,
    EVERY_SCOPE,
  );
  return { ...compiled, loadWarnings };
}

/** The compile for a config's compile key and input. */
export type CompileProvider = (
  key: string,
  input: CompileInput,
) => CompiledConfig;

/** A compile of its own, for a caller with no other entry to share one with. */
export const compileAlone: CompileProvider = (_key, input) =>
  compileDslConfig(input);

/** A config composed into a registry: its compile, and its store's declarations. */
export interface Registration {
  readonly compiled: CompiledConfig;
  readonly loadWarnings: readonly Advisory[];
}

// [LAW:types-are-the-program] A config with what it compiles from and that
// input's identity, derived together, so nothing pairs a config with another's
// identity. A fact of the config and the region alone, so a render cache
// derives it once per load and every directory drawn under that load
// registers with it.
export interface CompileIdentity {
  readonly config: ValidatedConfig;
  readonly key: string;
  readonly input: CompileInput;
}

export function compileIdentityOf(
  config: ValidatedConfig,
  region: RegionalSettings,
  samples: DebugSamples = "off",
): CompileIdentity {
  const input = compileInputOf(config, region, samples);
  return { config, key: compileKey(input), input };
}

// [LAW:single-enforcer] The one composition of a config into a registry, which
// uses the compile `compile` hands back for the config's identity — a render
// cache's shared one, or one of its own — then the variables of `scopes`
// declared into the registry at `at`: both for a one-shot render, the
// directory's alone for a render cache entry, whose sessions each declare a
// view.
export function registerCompiled(
  identity: CompileIdentity,
  registry: SourceRegistry,
  at: WorkingDirectory,
  compile: CompileProvider,
  scopes: ReadonlySet<VarScope> = EVERY_SCOPE,
): Registration {
  return {
    compiled: compile(identity.key, identity.input),
    loadWarnings: declareDslVariables(identity.config, registry, at, scopes),
  };
}

// A compile and the declaration failures of the store it was registered into.
export interface RegisteredConfig extends CompiledConfig {
  // [LAW:types-are-the-program] Variable declaration failures that did NOT
  // prevent the config from loading (type mismatches, bad defaults). The
  // affected variables are absent from the store; segments that reference them
  // render as error cells. Non-empty means "partial load" — the config is
  // usable but degraded. The store's, not the compile's: one compile serves
  // every store its config is declared into.
  readonly loadWarnings: readonly Advisory[];
}

// [LAW:decomposition] What a compile reads — the declarations its templates
// are made of, the authored rules of the globals, and the one fact it derives
// from the variables: which variable reads back each session key. A
// variable's SOURCE is the store's business (declareDslVariables): its paths
// and directory are joined where it is declared, and a compile captures
// nothing that differs per directory. Plain JSON data by type — `stateReads` is entries sorted by key,
// never a Map, which JSON.stringify writes as `{}` — so its serialization is
// the identity of every compile it can produce.
export interface CompileInput {
  readonly region: RegionalSettings;
  // [LAW:one-source-of-truth] Only the fields a compile reads, so a field it
  // does not read cannot move its identity: an edit to the globals, or to a
  // preset's own, that writes no rule (the colour depth, a padding) leaves
  // every template as it was, and each click that makes one would otherwise
  // recompile them all. The globals enter as `rules` alone, the authored
  // expressions of the config's and of every preset's. A read of any other
  // field of the config, or of a preset's globals, is a type error here.
  readonly config: Pick<
    ValidatedConfig,
    "actions" | "helpers" | "root" | "segments" | "styles"
  > & {
    readonly presets: Readonly<Record<string, Pick<PresetDecl, "root">>>;
  };
  readonly rules: readonly AuthoredRule[];
  readonly stateReads: ReadonlyArray<readonly [key: string, variable: string]>;
  // [LAW:one-source-of-truth] What the compile tells its own templates' reads
  // of the instant by (projections.ts): the projections, with why — the one
  // other fact of the variables a compile reads, sorted so it is part of the
  // compile's identity. No declared name nests under another, so a read lands
  // on a projection against these names exactly as against them all.
  readonly projections: ReadonlyArray<readonly [variable: string, why: string]>;
}

export function compileInputOf(
  config: ValidatedConfig,
  region: RegionalSettings,
  samples: DebugSamples = "off",
): CompileInput {
  const { variables } = config;
  // [LAW:types-are-the-program] Only the compiler consumes the extra
  // declarations and placements. They can never become a validated load.
  const { segments, presets } = withDebugSegments(config, samples);
  // [LAW:one-source-of-truth] Each SessionState key → the variable a `set` on
  // it reads back, so an option picker marks its selection by the SAME value
  // the templates read. Entries run lowest precedence first, so a later entry
  // replaces an earlier one: `state` variables (the first yielded, a global,
  // wins), then a resolved setting's `.effective` read-back (the value the bar
  // wears, even when the session never picked one, as the settings menu reads
  // it), then a placement's setting, which reads back through its fold.
  const stateKeyToVar = new Map<string, string>([
    ...[...stateVarDecls(config)]
      .reverse()
      .map(([name, decl]) => [decl.key, name] as const),
    ...[...SESSION_KEY_TO_EFFECTIVE_VAR].filter(
      ([, name]) => name in variables,
    ),
    ...Object.entries(variables).flatMap(([name, decl]) =>
      decl.kind === "setting" ? [[decl.slot.key, name] as const] : [],
    ),
  ]);
  return {
    region,
    config: {
      actions: config.actions,
      helpers: commitAgeHelpers(config),
      root: config.root,
      segments,
      styles: config.styles,
      presets: Object.fromEntries(
        Object.entries(presets).map(([name, { root }]) => [name, { root }]),
      ),
    },
    rules: authoredRules(config),
    stateReads: [...stateKeyToVar].sort(([a], [b]) => (a < b ? -1 : 1)),
    projections: [...projectionsOf(config)].sort(([a], [b]) =>
      a < b ? -1 : 1,
    ),
  };
}

// [LAW:one-source-of-truth] THE compile identity: two inputs with one key
// compile alike, so the render cache shares one compile between them.
export function compileKey(input: CompileInput): string {
  return sha256Text(JSON.stringify(input));
}

// Declare every variable of the given scopes into the registry — a directory's
// sources into its home, a session's values into its view (variable-scope.ts),
// or both into one registry for a one-shot render. Returns the declaration
// failures: the rest are declared (see RegisteredConfig.loadWarnings).
export function declareDslVariables(
  config: ValidatedConfig,
  registry: SourceRegistry,
  at: WorkingDirectory,
  scopes: ReadonlySet<VarScope>,
): readonly Advisory[] {
  const scopeOf = variableScopes(config);
  const projections = projectionsOf(config);
  const helpers = sharedHelpers(commitAgeHelpers(config));
  // [LAW:dataflow-not-control-flow] One variable failing to declare does not
  // abort the rest. Errors are data (accumulated in loadWarnings); the store
  // simply lacks the broken variable. Segments that reference it get a
  // MissingFieldError at render time and show an error cell. Segments that
  // don't render normally.
  const loadWarnings: Advisory[] = [];
  for (const [name, decl] of declaredVariables(config)) {
    if (!scopes.has(scopeOf.get(name)!)) continue;
    try {
      declareOne(decl.kind, decl, {
        registry,
        name,
        at,
        derivation: projections.has(name) ? "projection" : "computed",
        helpers,
      });
    } catch (err) {
      loadWarnings.push(
        advisory(
          ["variable-declaration", name],
          `Variable "${name}": ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    }
  }
  return loadWarnings;
}

// Both scopes: a registry that is its own directory and its own one view.
export const EVERY_SCOPE: ReadonlySet<VarScope> = new Set([
  "directory",
  "view",
]);

// Pre-parse every template the config holds against one engine whose
// template functions read the store and clocks of the render in progress
// (ActionRuntime.bound), so the compile holds no store of its own.
export function compileDslConfig({
  region,
  config,
  rules,
  stateReads,
  projections,
}: CompileInput): CompiledConfig {
  // [LAW:locality-or-seam] One engine per config load, carrying THIS config's
  // action runtime. Engine creation amortizes across all of this config's segment
  // templates (parse-once); per-config (not per-render) is the right granularity
  // because the action set is config-scoped. The runtime holder is populated below
  // — the `action`/`picker` funcs reference the engine, and the compiled actions
  // reference the engine, so the holder breaks that cycle.
  // [LAW:one-source-of-truth] The action runtime reads through the SAME store the
  // render reads back — the one drawDsl binds for its walk, never one captured
  // here, since one compile serves every store its config is declared into.
  const actionRuntime: ActionRuntime = {
    bound: undefined,
    compiled: new Map(),
  };
  // [LAW:one-way-deps] Inject action + picker feature funcs as data — the engine
  // stays generic. The picker shares the ACTION runtime (it resolves its
  // apply/page actions from the same compiled table), so they read one source.
  // [LAW:one-source-of-truth] ONE record for "which segment is rendering", read
  // by every segment-scoped template function: `{{ menu }}` takes its identity
  // from the name, `{{ color }}` its palette, `{{ bgOf }}` its background. A
  // per-feature pointer would let two features disagree about which segment is
  // current. Built before the engine so the funcs can close over it; `current`
  // stays null until a render walk publishes one.
  // [LAW:one-source-of-truth] This engine's `readableOn` floors at the depth
  // its variables' does — the registry the render bound. Its clock is the
  // engine's own, the draw in progress, as theirs is.
  const drawnAt = (): ColorDepth =>
    renderBinding(actionRuntime, "drawnAt").registry.drawnAt();
  const activeSegment = createActiveSegmentRef(drawnAt);
  // [LAW:locality-or-seam] The menu runtime shares the action runtime (a menu's
  // glyph + body resolve from the same compiled table + store) and reads the
  // active segment through the shared record above.
  const menuRuntime: MenuRuntime = {
    action: actionRuntime,
    activeSegment,
  };
  // [LAW:one-source-of-truth] The config's style names — the one PER-CONFIG
  // option domain. Fed to every consumer (the `styles()` binding below, and —
  // via configOptionDomains, the SAME map cross-ref.ts and both gates
  // use — the compiled set-option domains), so the
  // rendered options, a hand-authored `range styles`, and the derived click
  // gate (which reads the same config in deriveActionValidators) trace to
  // one source.
  const styleNames = Object.keys(config.styles);
  const presetOptions = presetNames(config.presets);
  const perConfigDomains = configOptionDomains(config);
  const engine = createCcCandybarEngine({
    region,
    extraFuncs: {
      ...actionFuncs(actionRuntime),
      ...swatchFuncs(actionRuntime),
      ...swatchesFuncs(actionRuntime, activeSegment),
      ...pickerFuncs(actionRuntime, activeSegment),
      ...carouselFuncs(actionRuntime),
      ...themePreviewFuncs(actionRuntime, activeSegment),
      ...layoutPreviewFuncs(actionRuntime, activeSegment),
      ...menuFuncs(menuRuntime),
      // [LAW:one-source-of-truth] `{{ color }}` reads the palette of the
      // segment currently rendering — the same palette its `bg:`/`fg:` resolve
      // from, published by the walk. Binding it to a palette captured HERE
      // (registration runs once per config load, renders happen per tick) was
      // the two-clocks bug this seam exists to close: a session theme click or
      // a style moved a segment's background while every in-body color stayed
      // where it was, so one segment painted from two palettes at once. Reading
      // live costs nothing structurally — FuncMap bodies run at evaluate time,
      // so parse-once/evaluate-many is untouched.
      // `{{ bgOf }}` rides the same record. [LAW:one-source-of-truth]
      ...segmentColorFuncs(activeSegment),
      ...webMotionFuncs(activeSegment),
      // [LAW:one-type-per-behavior] The per-config sibling of the static
      // themes()/styles() bindings (template-engine/funcs.ts): zero-arg
      // projection of the "styles" option domain. Injected here — not in the
      // static FuncMap — because the domain is this config's styles block.
      styles: { fn: () => styleNames, argTypes: [], arity: { kind: "exact" } },
      // The presets domain's twin of the binding above — same per-config
      // reason, same shape. A hand-authored `range presets` and a
      // `{{ menu "applyPreset" }}` therefore enumerate the same names the
      // derived click gate admits.
      presets: {
        fn: () => presetOptions,
        argTypes: [],
        arity: { kind: "exact" },
      },
    },
    drawnAt,
  });
  // [LAW:single-enforcer] Every template this config holds is parsed by the
  // compile stage the loader judged it with, run here with this engine; the
  // build looks each one up and has no parser of its own. The loader refused
  // any config whose templates fail, so a failure here is a defect.
  const built = compileTemplates(engine, { config, rules });
  if (built.kind === "failed")
    throw new Error(
      `a validated config failed the compile stage: ${built.issues.map((i) => i.message).join("; ")}`,
    );
  const { table } = built;
  const sources = table.sources;
  const parseShared = table.shared;
  const stateKeyToVar = new Map(stateReads);
  // [LAW:one-source-of-truth] Actions resolve their set key → the reading
  // variable through the stateKeyToVar map, so an apply action and the picker
  // that references it read one value.
  actionRuntime.compiled = compileActions(
    parseShared,
    config.actions,
    stateKeyToVar,
    perConfigDomains,
    settingTable(config).rows,
  );

  // Pre-parse all segment templates once.
  // drawDsl calls evaluate() only — parse() never runs in the hot render
  // path.
  // [LAW:no-defensive-null-guards] Object.create(null) — segment names come from
  // user config; a null-prototype object prevents __proto__/constructor/prototype
  // from being treated as segment data.
  const compiled: Record<string, CompiledSegment> = Object.create(
    null,
  ) as Record<string, CompiledSegment>;
  for (const [segName, seg] of Object.entries(config.segments)) {
    const read = (src: string | undefined) =>
      src === undefined ? undefined : table.segment(segName, src);
    compiled[segName] = {
      when: read(seg.when),
      template: table.segment(segName, seg.template),
      bg: read(seg.bg),
      fg: read(seg.fg),
    };
  }

  // [LAW:one-source-of-truth] Compile the layout tree once here, alongside the
  // segment templates — drawDsl never parses. This driver owns the cross-cutting
  // `when` parse (one site, walk-uniform) and threads the recursion + per-config
  // resolution (palette names, state-key→var) into each node type's compile as
  // capabilities; the kind-specific assembly lives in node-registry.
  // [LAW:single-enforcer] The compiled tree mirrors config.root 1:1, so a node's
  // predicate and its children travel together.
  // [LAW:parse-dont-validate] A placement's settings, resolved once against
  // its segment's declaration: the loader proved every value it sets is
  // declared and in its domain, so resolution is a fill of the defaults.
  // [LAW:one-source-of-truth] A setting configure mode can change reads
  // through its draft variable (SegmentNode.drafts), which holds the
  // setting's fold — so the render shows a session's unsaved pick the moment
  // it lands, and the value beneath it while there is none or the pick is
  // stale. The variable spells a member of the domain, so it folds to itself.
  // The synthesized menu and list cells all use the implied settings. Their
  // defaults differ only when their segment pins a palette.
  const implied = new Map<string | undefined, PlacementSettings>();
  const resolvePlacement = (node: SegmentNode) => {
    const segment = config.segments[node.name];
    // [LAW:no-silent-failure] A synthesis pass that places an undeclared
    // segment broke the loader's guarantee. Name it before reading settings.
    if (segment === undefined)
      throw new Error(`Layout segment "${node.name}" has no matching segment`);
    const onlyImplied = !node.drafts && !node.settings && !segment.settings;
    if (onlyImplied) {
      const existing = implied.get(segment.palette);
      if (existing)
        return {
          declaration: segment,
          settings: existing,
          shownSettings: existing,
        };
    }
    const settings = Object.create(null) as Record<string, SettingValue>;
    // Only editable placements need a live view of the passing options. Static
    // menu cells share their immutable values between display and editing.
    const shown = node.drafts
      ? (Object.create(null) as Record<string, SettingValue>)
      : settings;
    for (const [name, decl] of Object.entries(
      settingsOf(segment, config.styles),
    )) {
      const draft = node.drafts?.[name];
      if (!draft) {
        settings[name] = shown[name] = settingBeneath(node, name, decl);
        continue;
      }
      const row = placementRow(draft);
      const effective = () =>
        placementFold(
          row,
          String(renderBinding(actionRuntime, name).store.read(draft.variable)),
        ).value;
      Object.defineProperty(settings, name, {
        enumerable: true,
        get: effective,
      });
      Object.defineProperty(shown, name, {
        enumerable: true,
        get: () => {
          const value = renderBinding(actionRuntime, name).shownSettings?.get(
            row.key,
          );
          return value === undefined
            ? effective()
            : placementFold(row, value).value;
        },
      });
    }
    // [LAW:one-source-of-truth] A look has one value. Its qualified render
    // address reads the ordinary getter wherever the short name was free.
    for (const [short, qualified] of Object.entries(QUALIFIED_LOOK)) {
      if (Object.hasOwn(settings, qualified)) continue;
      Object.defineProperty(settings, qualified, {
        get: () => settings[short],
      });
      if (shown !== settings)
        Object.defineProperty(shown, qualified, { get: () => shown[short] });
    }
    if (onlyImplied)
      implied.set(segment.palette, settings as PlacementSettings);
    return {
      declaration: segment,
      settings: Object.freeze(settings) as PlacementSettings,
      shownSettings: Object.freeze(shown) as PlacementSettings,
    };
  };
  // [LAW:one-source-of-truth] A tree is compiled for the preset that renders
  // it, so every placement in it carries that preset: state filed under a
  // placement is its preset's, never a sibling preset's that reuses its id.
  const compilerFor = (preset: string) => {
    const compileNode = <N extends LayoutNode>(
      node: N,
      path: string,
      at: AddressStep | undefined,
    ): Compiled<N> => {
      const cctx: NodeCompileCtx = {
        path,
        at,
        preset,
        when: node.when === undefined ? undefined : parseShared(node.when),
        parse: parseShared,
        compileChild: compileNode,
        resolvePlacement,
      };
      // [LAW:types-are-the-program] The registry pairs each kind with the
      // compile that returns that kind's own compiled arm (nodeType's
      // documented cast); this restates the pairing at the call site so a
      // container hands back a compiled container, not the union.
      return nodeType(node.kind).compile(node, cctx) as Compiled<N>;
    };
    return compileNode;
  };

  // [LAW:one-source-of-truth] One compiled tree per declared preset, built
  // through the SAME compileNode the config's own root goes through —
  // `presetRoot` resolves the fragment's `root` or falls back to the config's,
  // so the floor preset (the empty fragment) needs no arm and no absent case
  // downstream.
  // Keyed by the SAME domain the menu renders and the click gate admits, so
  // every selectable name has a compiled tree [LAW:one-source-of-truth].
  const roots = new Map<string, CompiledNode>();
  for (const name of presetOptions) {
    // The path travels WITH the tree, so a preset that stages the config's own
    // root diagnoses under `root` — the place its author actually wrote it.
    const { node, path } = presetRoot(config, name);
    roots.set(name, compilerFor(name)(node, path, undefined));
  }

  // [LAW:no-silent-failure] Parsed eagerly so a malformed rule is a load error
  // naming the path it was written at, not a per-render throw. Membership is
  // decided by SHAPE (`isExpression`), the same way a template is told from a
  // literal everywhere else here, so an entry exists iff the resolution can hand
  // the view an `expression` arm carrying that source — one predicate, every
  // reader. [LAW:dataflow-not-control-flow] One fold over every fragment × every
  // slot: adding a slot or a preset never adds a branch here.
  // Keyed by slot, then source: one text written in both slots is two rules, and
  // a report about the palette's must not send the reader to the style.
  const globalExpressions = new Map(
    EXPRESSION_SLOTS.map((slot) => [slot, new Map<string, CompiledRule>()]),
  );
  for (const { at, slot, rule: authored } of rules) {
    const where = at.join(".");
    const slotRules = globalExpressions.get(slot)!;
    const seen = slotRules.get(authored);
    slotRules.set(
      authored,
      seen === undefined
        ? { where, template: parseShared(authored) }
        : { where: `${seen.where}, ${where}`, template: seen.template },
    );
  }

  // [LAW:single-enforcer] Which of these templates read the instant
  // (projections.ts), so a view keeps every other as a derived value of its
  // store (src/dsl/parts.ts). A `{{ layoutPreview }}` lays out the active
  // preset under its gates, so it reads the instant when one of them does:
  // the gates are told first, by the engine's clock functions alone — a gate
  // is drawn outside any segment, where no layout can be asked for.
  const instantNames = new Set(projections.map(([name]) => name));
  const basis = {
    reads: valueReads({
      names: instantNames,
      helpers: config.helpers,
      actions: config.actions,
    }),
    projections: new Map(projections),
    clock: CLOCK_FUNCTIONS,
  };
  const gateReadsInstant = templateInstants(basis);
  const gates = [...roots.values()].flatMap(layoutGates(compiled));
  const layoutReadsInstant = gates.some((gate) =>
    gateReadsInstant(sources.get(gate)!),
  );
  const finalClock = layoutReadsInstant
    ? new Set([...basis.clock, LAYOUT_PREVIEW])
    : basis.clock;
  const readsInstant = templateInstants({ ...basis, clock: finalClock });
  const instant = new Set(
    [...sources].flatMap(([template, source]) =>
      readsInstant(source) ? [template] : [],
    ),
  );
  // [LAW:one-source-of-truth] `readsInstant` above walks every source against
  // `config.helpers` alone, so a segment's `{{ template "name" ctx }}` that
  // dispatches to one of ITS OWN `partials` is walked no further than the
  // dispatch — the partial's own clock/projection reads are invisible to it,
  // the same gap b72c93e5 closed in cross-ref.ts for reachability checks.
  // A template this misses
  // throws at its first draw (template-engine/engine.ts, drawInProgress), so
  // this ADDS to `instant` (merging partials into helpers only grows what a
  // dispatch can reach, never shrinks it — a collision with a helper name is
  // already a load-time error) rather than replacing the generic answer.
  for (const [segName, seg] of Object.entries(config.segments)) {
    if (!ownsPartials(seg)) continue;
    const segReadsInstant = templateInstants({
      reads: valueReads({
        names: instantNames,
        helpers: { ...config.helpers, ...seg.partials },
        actions: config.actions,
      }),
      projections: basis.projections,
      clock: finalClock,
    });
    for (const field of SEGMENT_TEMPLATE_FIELDS) {
      const parsed = compiled[segName]![field];
      if (parsed === undefined) continue;
      if (segReadsInstant(sources.get(parsed)!)) instant.add(parsed);
    }
  }

  const unplacedSettings = new Map<string, PlacementSettings>();
  const panelSettings = (segName: string): PlacementSettings => {
    const cached = unplacedSettings.get(segName);
    if (cached !== undefined) return cached;
    const resolved = resolvePlacement({
      kind: "segment",
      name: segName,
    }).settings;
    unplacedSettings.set(segName, resolved);
    return resolved;
  };

  return {
    segments: compiled,
    roots,
    activeSegment,
    menuRuntime,
    globalExpressions,
    instant,
    layoutReadsInstant,
    domains: slotDomainsOf(config.styles),
    runtime: actionRuntime,
    panelSettings,
    views: new WeakMap(),
  };
}

// The segments a compile's draws evaluate at every frame: those any of whose
// templates read the instant, in declaration order.
export function instantSegments(compiled: CompiledConfig): string[] {
  return Object.entries(compiled.segments).flatMap(([name, segment]) =>
    [segment.when, segment.bg, segment.fg, segment.template].some(
      (template) => template !== undefined && compiled.instant.has(template),
    )
      ? [name]
      : [],
  );
}

// [LAW:one-source-of-truth] The gates a layout's `{{ layoutPreview }}` reads:
// the own `when` of every node `layoutRows` asks about, all of them shown, and
// each segment's among them — so no gate it never asks makes it a projection.
const layoutGates =
  (segments: CompiledSegments) =>
  (root: CompiledNode): Array<Template<RichText>> => {
    const asked: CompiledNode[] = [];
    layoutRows(root, (node) => {
      asked.push(node);
      return true;
    });
    return asked.flatMap((node) => [
      ...(node.when === undefined ? [] : [node.when]),
      ...(node.kind === "segment" && segments[node.name]!.when !== undefined
        ? [segments[node.name]!.when!]
        : []),
    ]);
  };

// The ids of the placements a layout node holds, its open bodies' included:
// what names a container to its author. Its compiled `when` is edit chrome's
// wrapping of the one they wrote and its path is a position in the synthesized
// tree, while a placement keeps its id through every synthesis. Edit chrome's
// own cells are not the author's.
function placementsUnder(node: CompiledNode): string[] {
  return segmentsUnder(node)
    .filter((segment) => !isEditNamespaced(segment.name))
    .map((segment) => segment.placement.id);
}

// Every segment node a layout node holds, its open bodies' included, in order.
export function segmentsUnder(node: CompiledNode): CompiledSegmentNode[] {
  if (node.kind === "container") return node.children.flatMap(segmentsUnder);
  return [
    node,
    ...(node.opens === undefined ? [] : segmentsUnder(node.opens.body)),
  ];
}

// ─── drawDsl ───────────────────────────────────────────────────────────────

type LayoutRecord = FrameRecord<RenderedLine> & {
  readonly strip: BuildLineOptions;
  readonly fitted: ReadonlyMap<string, FittedRow>;
  readonly sizes: ReadonlyMap<LaidCell, RichText>;
  readonly wrapped: ReadonlyMap<LaidCell, readonly number[]>;
};

/**
 * Draw the bound view to a Frame, the rows a terminal's bytes and every lane
 * derive from.
 *
 * Pipeline:
 *   1. Build the scope proxy — once per render.
 *   2. Walk the compiled layout tree (renderNode) in pre-order, producing a list
 *      of LINES OF CELLS (not yet serialized). A `container` composes its
 *      children's blocks by its `direction` (vertical stacks, horizontal zips
 *      cells per row); a `segment` leaf evaluates into cell lines. A node whose
 *      `when` (or an ancestor's) is false contributes no line; its ADDRESS — the
 *      position its colours derive from — is unchanged by being hidden, so
 *      visible siblings keep their colours.
 *   3. Draw each composed line through the ONE strip joiner into Rows.
 *
 * [LAW:single-enforcer] The daemon calls this verbatim — no alternate render
 * path. ONE walk renders every layout, flat or nested. The test and the daemon
 * share it.
 * [LAW:dataflow-not-control-flow] Node visibility, node count, and per-leaf
 * segment count are all data; a deeper tree is more recursion, not more code.
 * The projection (how a container maps children onto the plane) is the
 * `direction` VALUE, not a branch in the walk.
 */
// [LAW:types-are-the-program] A draw: the frame it drew, the memory it made,
// and what the walk that drew it reports of itself.
// A local color sample borrows an immutable fitted layout. Template deadlines
// and transitioning placements send the next display back through the full draw.
export type PaintSample = Pick<Frame, "rows" | "nextChange">;
export type SceneSample = (at: Instant) => PaintSample | undefined;
export interface DrawnFrame {
  readonly sample?: SceneSample;
  readonly frame: Frame;
  // [LAW:effects-at-boundaries] What the frame leaves, which the draw writes
  // nowhere: the surface's record of it (handed to its next draw as
  // `DrawSelection.record`) and what it leaves the session's motion, which the
  // renderer keeps with the frames its clients were delivered
  // (src/renderer/presented-frames.ts). A caller drawing one frame keeps
  // neither.
  readonly memory: {
    readonly record: LayoutRecord;
    readonly motion: MotionLeft;
  };
  // [LAW:no-silent-failure] What the render had to settle for itself and
  // could not honour (`RenderWarning`). The render goes on — a throw would
  // take the whole statusline away — but nothing else on the bar says why it
  // looks as it does, so its caller records them (the renderer, for the bar's
  // diagnostics after presentation).
  readonly warnings: readonly RenderWarning[];
  // Each rendered segment's cells (post-layout, pre-serialization), by
  // placement id, for the `debug segments` projection: kept as cells so the
  // draw pays no serializer cost, and absent for a segment hidden by its
  // `when`. A segment's standalone serialization is not byte-identical to its
  // slice of the joined line (powerline joiners sit between segments), which
  // is the natural shape for debug visibility.
  readonly segments: ReadonlyMap<string, readonly RichText[]>;
  // How many of the view's parts this frame evaluated (src/dsl/parts.ts):
  // between data changes, only those that read the instant.
  readonly evaluated: number;
  // How many strip items dividing cells too wide for a line added.
  readonly cellBreaks: number;
  // How each slot whose selection is a rule settled: `kept`, settled in the
  // turn what it reads moved (outside any draw), or `per-draw`, a rule that
  // reads the instant, evaluated by this frame. A decided slot is absent.
  readonly rules: ReadonlyMap<ExpressionSlot, "kept" | "per-draw">;
  // Which `view` segment this frame evaluated (undefined when closed), even if
  // its `when` was false or output was empty, so feed scene caching does not
  // miss every tick while an open panel is hidden.
  readonly viewingPanel?: string;
  // Evaluated content of the open `view` segment text panel, when one is open
  // and visible (`when` true, non-empty output).
  readonly panel?: EvaluatedPanel;
}

// [LAW:types-are-the-program] What a render could not honour, by what failed:
// the kind is what a consumer that treats them differently reads, never the
// prose.
export type RenderWarning =
  // A globals RULE the render could not honour, so `slot` wears its floor: its
  // template threw, or its result named nothing in the slot's domain. A
  // globals slot has no cell of its own to show a ⚠ in the way a failing
  // segment does.
  | {
      readonly kind: "rule";
      readonly slot: ExpressionSlot;
      readonly message: string;
    }
  // A placement that could not draw, so it draws its ⚠ cell in its place: its
  // template, its `when` or an affix threw. The cell folds the message to one
  // line and the layout may truncate it, so the whole message is here.
  | {
      readonly kind: "segment";
      readonly placement: string;
      readonly message: string;
    }
  // A container's own `when` whose template threw, so what it gates is
  // hidden (brandon-unfiled-3248.ryf). A container has no cell to show a ⚠ in;
  // a placement's gate failing draws its ⚠ instead, a `segment` warning.
  // `where` names it as a placement's ⚠ is named, `error` says why.
  | {
      readonly kind: "when";
      readonly where: string;
      readonly error: string;
      readonly message: string;
    }
  // A variable whose cache policy cannot fire — its key template throws, or
  // the OS refused its watch — so the bar draws its last value with no cell of
  // its own to say it has stopped refreshing.
  | {
      readonly kind: "refresh";
      readonly variable: string;
      readonly error: string;
      readonly message: string;
    }
  // A placement's webTrace whose target names no webSignal in the frame, so
  // the window has nowhere to draw the trace to.
  | {
      readonly kind: "trace";
      readonly placement: string;
      readonly target: string;
      readonly message: string;
    }
  // A session's pick its setting cannot hold, which decided what the frame
  // wears, so the bar wears what lies beneath it (src/dsl/stale-warnings.ts).
  | StaleWarning;

// [LAW:locality-or-seam] Only a display sharing the renderer's heap can
// read fitted identities. An inspector can attach authoring data as well.
export interface LocalDisplay {
  readonly traceRuns?: (
    config: ValidatedConfig,
    nodes: readonly CompiledSegmentNode[],
  ) => (id: string) => Readonly<Record<symbol, unknown>> | undefined;
}

// [LAW:locality-or-seam] The per-render RESOLUTION the caller performs and hands
// down — the values that are neither config (compiled once) nor payload (input
// data), but the session's live choices resolved against the config: which
// preset, variation and shade, and whether placements fade. Bundled as ONE
// named bag, so a caller states what it passes by name. The theme, style and
// effect are not among them: the view's slots settle those from what it draws
// from (`ViewSource.selections`), so a label reading `.style.effective` and
// the palette the bar wears are one node.
// [LAW:one-source-of-truth] Pick the resolved fields and their provenance
// together so a stale warning can name what the frame actually wears.
// [LAW:types-are-the-program] The walk can only use the renderer's own
// values and only the stale picks that decided this draw.
export type DrawSelection = Pick<
  DrawnGlobals,
  | Exclude<ValuedField, MemberField>
  | FamilyName
  | "drawingRenderer"
  | "preset"
  | "stalePicks"
> & {
  readonly display?: LocalDisplay;
  readonly settingsAnimation?: boolean;
  readonly settingsHold?: ClockReads;
  readonly frameClock?: ReturnType<MotionSource<RenderedLine>["clockAt"]>;
  readonly retainScene?: boolean;
  readonly layerIds?: LayerIdentities;
  // What the render draws its motion from: the session's effect memory, which
  // says when its effect came into force (the effect's own t = 0) and the
  // effects already made for its rows, or that memory run without effects.
  // The daemon hands each session its own.
  readonly effects: MotionSource<RenderedLine>;
  // The record of the last frame the drawing surface kept of the view: what
  // each placement drew and the transitions in flight. An omitting caller
  // draws a first frame, so nothing in it fades in or dissolves out and no
  // loading cell holds a last drawing.
  readonly record?: LayoutRecord;
  // When the session's idle period began — its last click, or the draw that
  // first showed a menu (src/renderer/menu-idle.ts) — which the flash its open
  // menus wear before they close counts from. A caller with no such clock
  // never flashes.
  readonly idleSince?: Instant;
  // Segment and optional triggering placement open in the text panel
  // (`PANEL_VIEWING`), if any.
  readonly viewingPanel?: PanelTarget;
};

export function drawDsl(
  config: ValidatedConfig,
  compiled: CompiledConfig,
  store: VariableStore,
  registry: SourceRegistry,
  // [LAW:one-source-of-truth] The draw's own facts: the payload fields its
  // instant answers (DRAW_PROJECTIONS — who it is for, the frames its lanes
  // were sent, the day it is at). Everything else its inputs read is the
  // view's (`bindView`): a draw writes no input.
  projected: ReturnType<typeof inForceInputs> &
    Readonly<Record<string, unknown>>,
  // [LAW:effects-at-boundaries] The instant this render is drawn at, sampled by
  // the caller: nothing rendered reads a clock of its own.
  at: Instant,
  opts: BuildLineOptions,
  selection: DrawSelection,
): DrawnFrame {
  const warnings: RenderWarning[] = [];
  const warn = (warning: RenderWarning): void => void warnings.push(warning);
  // The settings of each placement the walk draws.
  const drawnSlots: PlacementRow[] = [];
  const segmentCells = new Map<string, readonly LaidCell[]>();
  const inlineSegments = new Map<
    string,
    { readonly lines: RenderedLines; readonly kind: "bar" | "menu" }
  >();
  // [LAW:one-source-of-truth] The session's animation clock, read once at the
  // render's instant: its templates' `frames` run through this timeline, and
  // the effects below through the same one, at the speed of the renderer
  // drawing the session.
  const { effects } = selection;
  const clock =
    selection.frameClock ??
    effects.clockAt(at, ANIMATION_SPEEDS[selection.animationSpeed]);
  // [LAW:one-source-of-truth] The instant this render draws at, bound to the
  // engines' one clock for the walk and unbound on every exit: every time read
  // below — a template's `now`, a `time` variable — reads the one instant,
  // and every hold an animation function tells the frame is heard here.
  using drawClock = bindClock(at, clock.timeline);
  if (selection.settingsHold) hearClockReads(selection.settingsHold);
  const parts = partsOf(compiled, store);
  // [LAW:one-source-of-truth] The depth the bytes are written at is the
  // view's — the one every contrast floor below is measured on.
  const drawOpts: BuildLineOptions = {
    ...opts,
    colorCompatibility: parts.colorCompatibility(),
  };
  // [LAW:one-source-of-truth] The view's parts: every template below is read
  // through them, kept until what it read changes unless it reads the instant
  // (src/dsl/parts.ts). The draw's own facts first, so no part reads the last
  // draw's.
  parts.draw(
    {
      width: drawOpts.width,
      chromeCols: stripChromeCols(drawOpts),
      padding: drawOpts.padding,
      seamCols: stripSeamCols(drawOpts),
      preset: selection.preset,
      settingsAnimation: selection.settingsAnimation,
      layerIds: selection.layerIds,
    },
    projected,
    at,
    clock.timeline,
  );
  const evaluatedBefore = parts.evaluated;
  // [LAW:no-ambient-temporal-coupling] The compile may serve many stores (one
  // per render-cache entry its config compiles alike in): every template it
  // evaluates below reads THIS view's binding, bound for the walk and dropped
  // on every exit, a throw included, so the compile keeps nothing of it.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- held for its disposal
  using _bound = bindRender(compiled.menuRuntime.action, parts.binding);
  const { preset, transitions } = selection;
  const { harmonySpread, harmonyCount, harmonyRun } = selection;
  const knobs = { harmonySpread, harmonyCount, harmonyRun };
  const readKnobs = () => knobs;
  const decor: Decor = {
    variation: variationFor(selection.variation, readKnobs),
    shade: SHADES[selection.shade],
  };
  // The record of this frame, read once its rows serialize, and the sources
  // whose values it drew as not answered yet. The session's state revision is
  // read through the session the view draws for. What the walk draws on is
  // the surface's last record, if it was drawn from this same source.
  const source = {
    config,
    preset,
    revision: registry.stateRevision(),
    width: drawOpts.width,
  };
  const returned = (id: string, lines: readonly RenderedLine[]) =>
    returnedBy(id, lines, selection.drawingRenderer);
  const record = beginRecord(source, returned);
  const previous = selection.record;
  const last = recordFrom(previous ?? null, source);
  const wrapped = new Map<LaidCell, readonly number[]>();
  const fitted = new Map<string, FittedRow>();
  const sizes = new Map<LaidCell, RichText>();
  // Only fitted geometry can survive a state write. Hidden placements and
  // transitions still follow the revision that produced them.
  const priorLayout =
    previous &&
    sameLayoutSource(previous.source, source) &&
    previous.strip.wrap === drawOpts.wrap &&
    previous.strip.padding === drawOpts.padding &&
    previous.strip.endcaps === drawOpts.endcaps &&
    previous.strip.separator === drawOpts.separator
      ? previous
      : undefined;
  const pendingReads = new Set<string>();
  // [LAW:one-source-of-truth] What each slot wears is its view part's: a
  // decided selection with its value, a kept rule as it settled, or a
  // per-draw rule settled here, at this draw's instant. Its warning and the
  // variable it reads as pending are reported for every draw that wears it.
  const rules = new Map<ExpressionSlot, "kept" | "per-draw">();
  const wear = <S extends ExpressionSlot>(slot: S): Decided<SlotValues[S]> => {
    const state = parts.slot(slot);
    if (state.kind !== "decided") rules.set(slot, state.kind);
    const settled =
      state.kind === "per-draw"
        ? parts.drawSlot(slot, state.rule)
        : state.settled;
    if (settled.warning !== null)
      warn({ kind: "rule", slot, message: settled.warning });
    if (settled.pending !== null) pendingReads.add(settled.pending.variable);
    return settled.decided;
  };
  const theme = wear("palette");
  const style = wear("style");
  const effectiveEffect = wear("effect");
  const effect = parts.displayed("effect", effectiveEffect);
  // [LAW:one-source-of-truth] The render's BASE palette: a picker over a
  // colour-valued domain paints each option in the palette picking it would put
  // in force, and a style's answer is this base transposed by that style's key —
  // the base, never the styled palette below, because a style applies to the
  // base by definition.
  const basePalette = parts.displayed("palette", theme).value;
  // [LAW:one-source-of-truth] The render's palette: the base theme under the
  // session's style. Placements inheriting both theme and style share this palette.
  const palette = transposedPalette(
    basePalette,
    parts.displayed("style", style).value,
  );
  // The look the walk below draws in, published before it evaluates a template
  // that reads it (`renderLook`).
  parts.publishLook(
    { basePalette, palette, decor },
    knobs,
    rules.has("palette") ? theme.name : undefined,
    rules.has("style") ? style.name : undefined,
    rules.has("effect") ? effectiveEffect.name : undefined,
  );
  // The motion of each row this render draws: the session's effect memory
  // records the settled effect coming into force, so its clock starts there,
  // and what each placement this frame draws, so one the last frame — drawn
  // from this config, preset and session state — did not draw fades in, and
  // one it drew that this frame does not dissolves out as it was drawn there.
  // [LAW:one-source-of-truth] The flash counts down to the instant the
  // daemon's timer closes the menus (src/config/menu-timeout.ts), across the
  // whole idle period, lit in the theme's `warning` — something is about to
  // happen — under the text chosen for it.
  const drawnDepth = registry.drawnAt();
  const flashFill = palette.get("warning");
  const flash: MenuFlash =
    selection.idleSince === undefined
      ? null
      : {
          idleSince: selection.idleSince,
          timeoutS: selection.menuTimeout,
          fill: flashFill,
          text: textOn(palette, flashFill, drawnDepth),
        };
  const motion = effects.motion(
    effect.value,
    clock,
    {
      transitions,
      source,
      last,
      returned,
      hold: (line) => heldLine(line, previous?.sizes),
    },
    flash,
  );

  // [LAW:dataflow-not-control-flow] ONE walk renders any node to LINES OF CELLS
  // (serialization deferred to the root). The driver owns the cross-cutting
  // `when`: a node under a parent not shown is hidden, and any other is gated
  // by its own predicate — shown, hidden, or failed, never collapsed to a
  // boolean, since what a failure costs is the node type's to say. It then
  // dispatches to the node type's render via nodeType() — no kind switch here.
  // The node count, nesting depth, and per-leaf segment count are all data; a
  // deeper tree is more recursion, not more code.
  const renderNode = (
    node: CompiledNode,
    parent: Visibility,
    placed: Region,
  ): RenderedLines => {
    const region = nodeType(node.kind).region(node, placed, readKnobs);
    const evaluated = parts.gate(node, parent);
    const gate: NodeGate =
      evaluated.kind === "failed"
        ? {
            ...evaluated,
            report: () => {
              const where = `when over ${placementsUnder(node).join(", ") || "no placement"}`;
              warn({
                kind: "when",
                where,
                error: evaluated.message,
                message: `${where}: ${evaluated.message} — what it gates is hidden`,
              });
            },
          }
        : evaluated;
    const ctx: NodeRenderCtx = {
      drawnAt: drawnDepth,
      scope: parts.scope,
      palette,
      paletteForPlacement: (settings) => parts.paletteForPlacement(settings),
      gate,
      padding: drawOpts.padding,
      region,
      segments: segmentCells,
      inlineSegments,
      brokenPlacement: (placement, message) =>
        warn({
          kind: "segment",
          placement,
          message: `segment "${placement}": ${message}`,
        }),
      placement: (node) => parts.placement(node),
      evaluateOnce: (node, scope, palette, body) =>
        evaluateOnce(
          compiled.activeSegment,
          node,
          palette,
          region,
          drawnDepth,
          body,
          scope,
        ),
      renderChild: (child, held, step: AddressStep) =>
        renderNode(child, held, descend(region, step)),
      // A disclosure body starts a NEW region: the root of the band its
      // trigger opens. Depth is a fact of that band — counted up by
      // `decorationFor` each time a band item opens the next — so a nested
      // `{{ menu }}` inside door → ⚙ lands at depth 2 with no walk state.
      renderBody: (body, held, band) => renderNode(body, held, bandRoot(band)),
      // [LAW:one-source-of-truth] The row ✕ names the session every other
      // affordance's URL does.
      closeDisclosure: (key) =>
        disclosureCloseFragment(registry.session(), key),
      placed: (node, lines) => {
        if (lines.length > 0) drawnSlots.push(...node.slots);
        const { id } = node.placement;
        return record.placed(id, motion.placed(id, lines));
      },
      lastDrawn: (id) => {
        if (last) return last.placements.get(id);
        if (!priorLayout) return undefined;
        const prior = priorLayout.placements.get(id);
        return prior?.kind === "drew" &&
          prior.drawing.own.some((line) =>
            line.cells.some((cell) => priorLayout.wrapped.has(cell)),
          )
          ? prior
          : undefined;
      },
      wrappedWidths: (cell) => priorLayout?.wrapped.get(cell),
      fittedText: (cell) => priorLayout?.sizes.get(cell) ?? cell.text,
      pendingRead: ({ variable }) => {
        pendingReads.add(variable);
      },
      decorations: (node, palette) =>
        decoratedStyles(
          compiled.activeSegment,
          node,
          palette,
          region,
          drawnDepth,
        ),
    };
    return nodeType(node.kind).render(node, ctx);
  };

  // [LAW:single-enforcer] The ONE draw pass: each composed line of cells runs
  // through the strip joiner exactly once, here. drawPlacedCells may itself
  // return several lines (FlexStrip width-overflow wrap); each is a Row of the
  // kind its composed line is, the one place that kind is known.
  // [LAW:no-defensive-null-guards] The active preset's compiled tree. By the
  // time a name reaches here it must be a member: effectivePresetName collapses
  // unknown names to the floor, and every merged config declares the floor — so
  // the throw is the loud failure for a broken invariant (a hand-built config
  // missing the bundled presets block), never a silent fall back to some other
  // arrangement than the one the bar's own label claims is active.
  const root = compiled.roots.get(preset);
  if (root === undefined) {
    throw new Error(
      `Preset "${preset}" has no compiled layout — the config compiler builds ` +
        `one per declared preset and effectivePresetName collapses unknown ` +
        `names to "${PRESET_FLOOR}"; a miss here is merge/policy drift ` +
        `(have: ${[...compiled.roots.keys()].join(", ")})`,
    );
  }
  const lines = renderNode(root, SHOWN, barRoot(decor));
  // [LAW:one-type-per-behavior] Evaluate an open `view` segment in this draw's
  // palette, placement settings scope, and clock BEFORE reading
  // `drawClock.heard()` so clock reads inside the panel bound `templateUntil`,
  // `nextChange`, and `standIn`'s own deadline + pending set.
  const evaluatedPanel = (():
    | Omit<EvaluatedPanel, "headerRows" | "headerNextChange">
    | undefined => {
    const segName = selection.viewingPanel?.segment;
    if (
      segName === undefined ||
      !Object.hasOwn(config.segments, segName) ||
      !Object.hasOwn(compiled.segments, segName)
    )
      return undefined;
    const seg = compiled.segments[segName]!;
    const settings = compiled.panelSettings(segName);
    const panelPalette = parts.paletteForPlacement(settings);
    const panelScope = placementScope(parts.scope, settings, settings);
    const surface = panelPalette.get("surface");
    const defaultFg = textOn(panelPalette, surface, drawnDepth);
    const defaultStyle = new Style({
      bgcolor: surface.hex,
      color: defaultFg.hex,
    });
    const loading = () => ({
      segment: segName,
      content: [panelText(defaultStyle, "Loading…")],
      style: defaultStyle,
      copyText: "Loading…",
      validUntil: Infinity,
    });
    const panelPending = new Set<string>();
    const { value, reads } = timedAnswer(() => {
      if (seg.when !== undefined) {
        try {
          if (!evaluateWhen(seg.when, panelScope)) return undefined;
        } catch (err) {
          const pending = readPending(err);
          if (pending) {
            panelPending.add(pending.variable);
            return loading();
          }
          warn({
            kind: "segment",
            placement: segName,
            message: `segment "${segName}": ${err instanceof Error ? err.message : String(err)}`,
          });
          return undefined;
        }
      }
      const dealt = decorationFor(panelPalette, barRoot(decor), drawnDepth);
      const place = {
        placement: { id: segName, preset, segment: segName },
        palette: panelPalette,
        disclosure: dealt.disclosure,
        tint: surface,
        text: defaultFg,
        // [LAW:one-source-of-truth] Keep the real bar trigger (or null when
        // detached) so a `view` link rendered inside an open panel never mints
        // an unplaced `segName` that the wire gate rejects.
        panelTrigger: selection.viewingPanel?.trigger ?? null,
      };
      try {
        const { style, fragments } = inSegment(
          compiled.activeSegment,
          place,
          (active) => {
            const resolved = resolveSegmentColors(
              active,
              drawnDepth,
              seg.bg,
              seg.fg,
              panelScope,
            );
            return {
              style: resolved,
              fragments: seg.template.evaluate(panelScope),
            };
          },
        );
        const built = panelLinesFromFragments(fragments, style);
        if (built === null) return undefined;
        return {
          segment: segName,
          content: built.content,
          style,
          copyText: built.copyText,
          validUntil: built.validUntil,
        };
      } catch (err) {
        const pending = readPending(err);
        if (pending) {
          panelPending.add(pending.variable);
          return loading();
        }
        warn({
          kind: "segment",
          placement: segName,
          message: `segment "${segName}": ${err instanceof Error ? err.message : String(err)}`,
        });
        return undefined;
      }
    });
    if (value !== undefined)
      reads.validUntil = frameDeadline(reads.validUntil, value.validUntil);
    hearClockReads(reads);
    for (const variable of panelPending) pendingReads.add(variable);
    if (value === undefined) return undefined;
    return {
      segment: value.segment,
      content: value.content,
      style: value.style,
      palette: panelPalette,
      copyText: value.copyText,
      nextChange: frameDeadline(reads.instant ?? reads.validUntil),
      pending: [...panelPending].sort(),
    };
  })();
  const { display } = selection;
  const trace = display?.traceRuns?.(config, segmentsUnder(root));
  // [LAW:one-source-of-truth] Pushed and local displays animate the
  // placements and joins identified by the strip that fitted the bar.
  const fittedPaint =
    display !== undefined || !isPolled(selection.drawingRenderer);
  const templateUntil = drawClock.heard();
  const retain = selection.retainScene === true && templateUntil > at;
  // [LAW:no-silent-failure] A trace can address a signal on a later row.
  // Resolve after fitting all rows, once per placement even across wraps.
  const signals = new Set<string>();
  const traces = new Map<string, string>();
  const rendered = lines
    // A row fits its width here and nowhere else: this is the one place a
    // composed row and that width are both in hand.
    // [LAW:one-source-of-truth] A row's motion follows the row, not its line
    // number, so a menu opening over it does not move it onto another's.
    // Its items are what the strip stamps their cells with, each beside the
    // effect its cell demands.
    .map((line) => {
      const row = fittedRow(
        line.cells,
        drawOpts,
        priorLayout?.fitted.get(line.row),
      );
      fitted.set(line.row, row);
      row.cells.forEach((cell, i) => {
        const { id, motion } = line.cells[i]!.placement;
        if (motion?.signal) signals.add(motion.signal.name);
        if (motion?.trace) traces.set(id, motion.trace.target);
        const size = row.sized.get(cell);
        if (size) sizes.set(line.cells[i]!, size);
        const widths = row.wrapped.get(cell);
        if (widths) wrapped.set(line.cells[i]!, widths);
      });
      const items = row.owners.map((owner, i) => ({
        owner,
        placement: line.cells[row.origins[i]!]!.placement,
      }));
      // At the root, a `deeper` line is one an open menu added.
      const kind: RowKind = line.band === "deeper" ? "menu" : "bar";
      const drawn = drawPreparedStrip(
        row.strip,
        drawOpts,
        motion.row(line.row, kind, items),
        retain,
        at,
        fittedRuns(
          items,
          fittedPaint
            ? {
                clock,
                transitions,
                trace,
                menuRow: kind === "menu" ? line.row : undefined,
              }
            : undefined,
        ),
      );
      return {
        ...drawn,
        kind,
        rows: drawn.lines.map((runs) => ({ kind, runs })),
        cellBreaks: items.length - line.cells.length,
      };
    });
  for (const [placement, target] of traces) {
    if (!signals.has(target))
      warn({
        kind: "trace",
        placement,
        target,
        message: `webTrace "${placement}": missing webSignal ${JSON.stringify(target)}`,
      });
  }
  const left = motion.memory();
  // [LAW:one-type-per-behavior] Both header modes (triggering segment's live
  // inline rows, or the live cells of the bar row containing the candybar
  // button) render through one STILL + fittedRuns strip path, excluding
  // dissolving ghosts, dropped menu grids, and disclosure leads, and never
  // dragging bar-effect animation cadences into `sampleFeedScene`.
  const drawHeaderLines = (
    headerLines: ReadonlyArray<{
      readonly cells: readonly LaidCell[];
      readonly kind: RowKind;
    }>,
  ): { readonly rows: readonly Row[]; readonly nextChange: number } => {
    const drawnHeader = headerLines.map(({ cells, kind }) => {
      const row = fittedRow(cells, drawOpts);
      const items = row.owners.map((owner, i) => ({
        owner,
        placement: cells[row.origins[i]!]!.placement,
      }));
      const drawn = drawPreparedStrip(
        row.strip,
        drawOpts,
        STILL,
        false,
        at,
        fittedRuns(
          items,
          fittedPaint ? { clock, transitions, trace } : undefined,
        ),
      );
      return {
        rows: drawn.lines.map((runs) => ({ kind, runs })),
        nextChange: drawn.nextChange,
      };
    });
    return {
      rows: drawnHeader.flatMap((row) => row.rows),
      nextChange: frameDeadline(...drawnHeader.map((row) => row.nextChange)),
    };
  };
  const panelHeader = ((): {
    readonly rows: readonly Row[];
    readonly nextChange: number;
  } => {
    if (evaluatedPanel === undefined) return { rows: [], nextChange: Infinity };
    const trigger = selection.viewingPanel?.trigger ?? null;
    const triggered =
      trigger !== null ? inlineSegments.get(trigger) : undefined;
    if (triggered !== undefined) {
      return drawHeaderLines(
        triggered.lines.map((line) => ({
          // Clear sibling-constrained pendingWidths so an isolated header
          // segment fits to the full header width.
          cells: line.cells.map((cell) =>
            cell.pendingWidths === undefined
              ? cell
              : { ...cell, pendingWidths: undefined },
          ),
          kind: triggered.kind,
        })),
      );
    }
    const doorLine = lines.find((line) =>
      line.cells.some(
        (cell) =>
          cell.placement.segment === SETTINGS_ANCHOR &&
          left.passages?.get(cell.placement.id)?.name !== "dissolve",
      ),
    );
    if (doorLine !== undefined) {
      const liveCells = doorLine.cells.filter(
        (cell) => left.passages?.get(cell.placement.id)?.name !== "dissolve",
      );
      if (liveCells.length > 0) {
        return drawHeaderLines([
          {
            cells: liveCells,
            kind: doorLine.band === "deeper" ? "menu" : "bar",
          },
        ]);
      }
    }
    return { rows: [], nextChange: Infinity };
  })();
  const panel: EvaluatedPanel | undefined =
    evaluatedPanel === undefined
      ? undefined
      : {
          ...evaluatedPanel,
          headerRows: panelHeader.rows,
          headerNextChange: panelHeader.nextChange,
        };
  // [LAW:no-ambient-temporal-coupling] An effect may outlive the text
  // it was placed on. Re-enter the template walk when that text expires.
  const until =
    retain && !left.passages?.size && rendered.some((row) => row.resample)
      ? Math.min(
          templateUntil,
          panelHeader.rows.length > 0 ? panelHeader.nextChange : Infinity,
          ...rendered.map((row) => row.layoutUntil?.() ?? row.nextChange),
        )
      : at;
  // One held paint per fitted row. A rewind can still reuse the initial
  // paint or ask the original sampler for the earlier interval.
  const heldRows =
    until > at
      ? rendered.map((row) => ({
          from: at,
          rows: row.rows,
          nextChange: row.nextChange,
        }))
      : [];
  const sample: SceneSample | undefined =
    until > at
      ? (instant) => {
          if (instant < at || instant >= until || !drawClock.validAt(instant))
            return undefined;
          const sampled = rendered.map((row, index) => {
            // [LAW:one-source-of-truth] The row's own hold covers its glyphs,
            // colours and links, including each wrapped physical line.
            if (!row.resample || instant < row.nextChange) return row;
            const held = heldRows[index]!;
            if (instant >= held.from && instant < held.nextChange) return held;
            const drawn = row.resample(instant);
            return (heldRows[index] = {
              from: instant,
              rows: drawn.lines.map((runs) => ({ kind: row.kind, runs })),
              nextChange: drawn.nextChange,
            });
          });
          return {
            rows: sampled.flatMap((row) => row.rows),
            nextChange: frameDeadline(
              until,
              ...sampled.map((row) => row.nextChange),
            ),
          };
        }
      : undefined;
  const memory = {
    record: {
      ...record.record(left.passages),
      strip: drawOpts,
      wrapped,
      fitted,
      sizes,
    },
    motion: left.motion,
  };
  // What the frame arms under the settings in force, drawn or not: a menu this
  // frame is the first to draw, whose idle period — and the flash before it
  // closes on its own — begins with it, an effect rule, fades, or a placement
  // of this preset — hidden by its `when` or a closed body right now —
  // wearing an effect of its own, or the bar's effect, when the frame wore
  // another: one drawn without running it shows it next time it runs. Asked
  // only of a frame nothing on which will change.
  const armed = (): boolean =>
    wornBy(left.motion).effect !== effect.value ||
    rendered.some((row) => row.kind === "menu") ||
    parts.selections().effect.kind === "expression" ||
    transitions ||
    segmentsUnder(root).some(
      ({ shownSettings }) =>
        shownSettings.effect !== FOLLOW_BAR &&
        shownSettings.effect !== EFFECT_FLOOR,
    );
  // [LAW:one-source-of-truth] A frame next changes when the soonest of its
  // rows does, or of the holds its templates told the draw without a cell to
  // stamp (`bindClock`): rich-js's hold of a frame is both. Its motion is that
  // one value read as a word, so the two cannot disagree.
  const nextChange = frameDeadline(
    drawClock.heard(),
    ...rendered.map((row) => row.nextChange),
  );
  const frameMotion: DrawnMotion = Number.isFinite(nextChange)
    ? "moves"
    : armed()
      ? "can-move"
      : "still";
  // [LAW:one-source-of-truth] Only the picks that decided this frame
  // reach the walk. Each warning names the fallback the bar actually wears.
  const worn = (name: DrawSetting): string => {
    switch (name) {
      case "theme":
        return theme.name;
      case "style":
        return style.name;
      case "effect":
        return effect.name;
      case "preset":
        return preset;
      default:
        return settingSpelling(selection[effectiveName(name)]);
    }
  };
  const stale: StalePick[] = [
    ...selection.stalePicks.map(({ row, raw, name }) => ({
      row,
      raw,
      wears: worn(name),
    })),
    ...drawnSlots.flatMap((row) => {
      const folded = placementFold(row, registry.held(row.key));
      return folded.decidedBy.kind === "stale"
        ? [
            {
              row,
              raw: folded.decidedBy.raw,
              wears: settingSpelling(folded.value),
            },
          ]
        : [];
    }),
  ];
  for (const warning of staleWarnings(stale, () => configOptionDomains(config)))
    warn(warning);
  // Read after the walk: the payload this render pushed is what a key reads.
  for (const [variable, fault] of registry.cachePolicyFaults())
    warn({
      kind: "refresh",
      variable,
      error: fault.message,
      message: `variable "${variable}" cannot refresh: ${fault.message}`,
    });
  // [LAW:one-source-of-truth] The one list of what the frame drew as not
  // answered yet: the frame names them.
  const pendingNames = [...pendingReads].sort();
  return {
    sample,
    frame: {
      depth: drawOpts.colorCompatibility,
      rows: rendered.flatMap((row) => row.rows),
      nextChange,
      motion: frameMotion,
      pending: pendingNames,
    },
    memory,
    warnings,
    segments: new Map(
      Array.from(segmentCells, ([id, cells]) => [
        id,
        cells.flatMap((cell) =>
          cellParts({ ...cell, text: sizes.get(cell) ?? cell.text }),
        ),
      ]),
    ),
    evaluated: parts.evaluated - evaluatedBefore,
    cellBreaks: rendered.reduce((sum, row) => sum + row.cellBreaks, 0),
    rules,
    viewingPanel:
      selection.viewingPanel === undefined
        ? undefined
        : encodePanelTarget(
            selection.viewingPanel.segment,
            selection.viewingPanel.trigger,
          ),
    panel,
  };
}
