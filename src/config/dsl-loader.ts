// [LAW:one-type-per-behavior] Three primitives, three concerns:
//
//   parseDslConfig (text → RawDslConfig)
//     JSON5 syntax + per-record structural validation. Throws ConfigError
//     on syntax / structural problems.
//
//   mergeWithDefault (RawDslConfig + DslConfig → DslConfig)
//     Cascade: shallow merge globals fields, by-name merge variables,
//     by-name then by-FIELD merge of segments and presets (a file's
//     declaration under a bundled name is a delta), by-name merge of root's
//     rows (a whole tree replaces). Pure function.
//
//   validateRenderable (DslConfig → ValidatedConfig)
//     Cross-references + cycle detection on the merged shape. Sole producer
//     of ValidatedConfig. Throws ConfigError on cross-ref / cycle problems.
//
// loadSnapshot (ConfigSnapshot → LoadedChain) wires parse+merge over every
// layer of what discovery found, and validateRenderable finishes the chain.
// [LAW:effects-at-boundaries] The loader opens no file: every text and every
// fact about the disk arrives in the snapshot (config-snapshot.ts).
//
// [LAW:dataflow-not-control-flow] Validation passes accumulate issues into
// a list; consumers see every problem at once (compiler-style).
//
// This file is the pipeline orchestrator + the public barrel. Each validation
// concern lives in its own `loader/` module (split by change-reason); the
// re-exports below keep the import surface stable for every consumer.

import nodePath from "path-browserify";
import {
  addressesOf,
  arrangedBy,
  settingsAt,
  refuseDoubleHolds,
  resolvePlacementSettings,
  validatePlacements,
} from "./loader/placements.js";
import type {
  Layer,
  LoadSource,
  PluginFile,
  Stray,
} from "./config-snapshot.js";
import type { LayerRole } from "./layer-role.js";
import {
  placementId,
  settingsOf,
  walkNodes,
  type DslConfig,
  type InsertCell,
  type LevelPlacements,
  type RawDslConfig,
  type SegmentDecl,
  type SettingValue,
  type ValidatedConfig,
} from "./dsl-types.js";
import { BAR_CELL_DECLARATIONS } from "./door.js";
import { presetNames, presetRoot } from "./presets.js";
import { listResolvablePaletteNames } from "../themes/policy.js";
import { SYNTAX_ENGINE } from "./loader/syntax-engine.js";
import { deriveActionGates } from "./gates/action-gates.js";
import { largestLoadingSet, type Verdict } from "./loader/largest-set.js";
import {
  compileTemplates,
  templateInputOf,
} from "./loader/compile-templates.js";
import {
  ConfigError,
  editabilityNotice,
  findKeyLine,
  keyLocator,
  DroppedFileError,
  type Advisory,
  type ConfigIssue,
  parseJson5Syntax,
} from "./loader/diagnostics.js";
import {
  describeType,
  isPlainObject,
  type Mutable,
  type ValidateCtx,
} from "./loader/validate-core.js";
import { mergeWithDefault } from "./loader/merge.js";
import { validateGlobals, validateThemeDefaults } from "./loader/globals.js";
import { resolveVariableTypes, validateVariables } from "./loader/variables.js";
import {
  inheritableSegmentNames,
  validateSegments,
} from "./loader/segments.js";
import {
  synthesizeGroupDecls,
  validateInsert,
  validateRootFragment,
} from "./loader/layout.js";
import {
  checkMenuDecls,
  synthesizePlacementMenus,
} from "./loader/menu-synth.js";
import { synthesizeEditModeToggle } from "./loader/edit-mode.js";
import { refuseMintedKeys } from "./loader/authored-keys.js";
import { synthesizeEditChrome } from "./edit-chrome.js";
import { synthesizeSettingsMenu } from "./settings-menu.js";
import { resolveActionLayer } from "./action.js";
import {
  pluginScopeCollisions,
  payloadDeclarationNotices,
  reservedNamespaceCollisions,
} from "./loader/reserved-namespace.js";
import { SETTINGS_NS } from "./reserved-names.js";
import {
  actionHomeOf,
  validateActions,
  type ActionHome,
} from "./loader/actions.js";
import { validateStyles } from "./loader/styles.js";
import { validatePresets } from "./loader/presets.js";
import { insertNotice, placeInserts, type AuthoredTrees } from "./presets.js";
import { validateHelpers } from "./loader/helpers.js";
import {
  authoredPlacement,
  settingRelationProblems,
  settingValueProblems,
  unplacedMessage,
  validateCrossReferences,
  validateDeclarations,
} from "./loader/cross-ref.js";
import { declarationsAt, templateScopeOf } from "./loader/refs.js";
import { validateNoCycles } from "./loader/cycles.js";
import { validateNoNesting } from "./loader/nesting.js";
import { refuseSettingKeyOwners } from "./loader/setting-keys.js";
import {
  applyPlugins,
  listedPlugins,
  droppedPluginAdvisory,
  type PluginContext,
  withDroppedPlacements,
  dropsOwning,
  type DroppedPlugin,
  type PluginDefinition,
  type PluginBase,
  type PluginLayer,
  DEFINITION_FILE,
  pluginList,
} from "./loader/plugins.js";
import {
  ownedBy,
  type NamedDefinition,
  type SegmentPresence,
} from "./loader/plugin-scope.js";
import {
  presenceOf,
  reportable,
  absentPlacement,
  withoutUnplaced,
} from "./loader/unplaced.js";

// ─── Public barrel ───────────────────────────────────────────────────────────
// [LAW:locality-or-seam] Consumers import from `dsl-loader`; the internal split
// is invisible to them. Moving a symbol between loader/ modules never touches a
// callsite as long as it stays re-exported here.

export {
  ConfigError,
  editabilityNotice,
  findKeyLine,
} from "./loader/diagnostics.js";
export type {
  Advisory,
  ConfigIssue,
  DroppedFileError,
} from "./loader/diagnostics.js";
export {
  dslConfigCandidatePaths,
  configResolutionNotice,
  homeLayer,
} from "./loader/chain-places.js";
export type { ConfigLayer, ConfigResolution } from "./loader/chain-places.js";
export type { Unchecked } from "../utils/presence.js";
export { mergeWithDefault } from "./loader/merge.js";
export { inheritableSegmentNames } from "./loader/segments.js";
export { templateReads } from "./loader/refs.js";
export { droppedPluginNotice } from "./loader/plugins.js";
export type { DroppedPlugin } from "./loader/plugins.js";

// ─── Three-stage pipeline ────────────────────────────────────────────────────

// No file: the bundled default, under nothing — what an empty chain
// validates, through the same merge every layer takes.
function noFile(dflt: DslConfig): LoadedFile & { config: DslConfig } {
  return { ...NO_FILE, config: mergeWithDefault(NO_FILE.raw, dflt) };
}

// What one file's load needs from beyond the file: the user's home, the
// definitions its `plugins` list names as discovery read them, and the
// plugins of the layers beneath it — every drop (a name under a plugin scope
// that no plugin owns stands in naming the unnamed ones), and which definition
// renders each plugin name.
export interface LoadContext extends PluginContext {
  // [LAW:one-source-of-truth] Keyed by each entry as the file writes it; each
  // carries the scope discovery found the file under.
  readonly listed: Readonly<Record<string, PluginFile>>;
  readonly beneath: {
    readonly dropped: readonly DroppedPlugin[];
    readonly rendering: ReadonlyMap<string, NamedDefinition>;
  };
}

// A load with nothing beneath the bundled default.
export function noProject(home: string): LoadContext {
  return {
    home,
    listed: {},
    beneath: { dropped: [], rendering: new Map() },
  };
}

/**
 * Parse one file's text and merge it over `dflt`. Returns the effective
 * DslConfig AND the raw source text. `path` names the text in diagnostics and
 * is the base its `run` actions start in; the text is the file as it reads —
 * or as it WOULD read, for a writer that must know its text loads before it
 * lands (config-file-store's commit).
 *
 * [LAW:one-way-deps] `dflt` is a required parameter, not a default pointing at
 * DEFAULT_DSL_CONFIG: this module is generic merge/parse machinery, and
 * DEFAULT_DSL_CONFIG is a specific, higher-level instance built ON TOP of it
 * (default-dsl-config.ts imports parseDslConfig/mergeWithDefault to
 * synthesize itself — see that file). A default param here pointing back at
 * DEFAULT_DSL_CONFIG would make this generic module depend on its own
 * specific consumer — a cycle every caller who wants "the bundled default"
 * resolves explicitly by importing DEFAULT_DSL_CONFIG themselves.
 *
 * [LAW:one-source-of-truth] The source and the parsed raw shape are returned
 * alongside the config, so the whole result is validateRenderable's input —
 * cross-ref diagnostics walk the fragments the file wrote and quote its lines
 * — and the caller can ask the raw shape what the file itself AUTHORS (which
 * preset roots it declares; candybar-config-dqe's `preset.customized`), all
 * from one read rather than a re-read or a re-parse downstream.
 *
 * `warnings` are the advisories the file's own text earns once it is JSON5 —
 * today the editability notice (a duplicate key the render path tolerates but
 * the config-file editor refuses, brandon-config-16g). They ride the same
 * channel as the register pass's `loadWarnings`; when structural validation
 * fails instead, the thrown ConfigError carries them.
 *
 * Throws ConfigError on JSON5 syntax / structural / per-record validation
 * failures. Cross-references and cycles are validateRenderable()'s job.
 */
export function loadConfigSource(
  path: string,
  // The file's place in the chain: which levels draw it.
  role: LayerRole,
  source: string,
  dflt: DslConfig,
  ctx: LoadContext,
  allowedPalettes?: ReadonlySet<string>,
): LoadedFile & { config: DslConfig } {
  // [LAW:one-source-of-truth] The plugins the file lists are one layer of the
  // same merge: bundled < plugins < this file. Each plugin is validated over
  // the layer it joins, so a definition that would not load drops itself
  // rather than the config that lists it. The names the file may author as a
  // delta are the segments of that very layer.
  // A name a dropped plugin owns is a delta too: its stand-in is the base.
  const parsed = parseDslFile(
    path,
    role,
    source,
    allowedPalettes,
    (refs, names) => {
      const layer = layPlugins(
        listedPlugins(refs, path, ctx.listed),
        ctx,
        { config: dflt, rendering: ctx.beneath.rendering },
        path,
        allowedPalettes,
      );
      const owning = dropsOwning(layer, ctx.beneath.dropped);
      return {
        inherited: new Set([
          ...inheritableSegmentNames(layer.config),
          ...names.filter((n) => owning(n).length > 0),
        ]),
        layer: { plugins: layer, owning },
      };
    },
  );
  const { plugins, owning } = parsed.layer;
  const standing = withDroppedPlacements(
    mergeWithDefault(parsed.raw, plugins.config),
    owning,
    (parsed.raw.insert ?? []).map((cell) => cell.seg),
  );
  return {
    source,
    raw: parsed.raw,
    warnings: [
      ...parsed.warnings,
      ...plugins.dropped.map(droppedPluginAdvisory),
    ],
    plugins: {
      loaded: plugins.loaded,
      dropped: plugins.dropped,
      reached: standing.reached,
      rendering: plugins.rendering,
    },
    config: standing.config,
  };
}

// [LAW:single-enforcer] The one way plugins are laid over a base: each is
// validated over the layer it joins, so one that would not load drops alone.
function layPlugins(
  files: readonly PluginFile[],
  ctx: PluginContext,
  base: PluginBase,
  label: string,
  allowedPalettes: ReadonlySet<string> | undefined,
): PluginLayer {
  return applyPlugins(files, ctx, base, (c, plugin, replaces) =>
    checkPlugin(c, plugin, replaces, label, allowedPalettes),
  );
}

// Built by every load that merges over it. A store of these beside the render
// cache's entries outlives the checkouts they serve: an entry's checkout
// changes on a reload without the entry leaving.
function installedLayer(
  files: readonly PluginFile[],
  ctx: PluginContext,
  dflt: DslConfig,
  allowedPalettes: ReadonlySet<string> | undefined,
): PluginLayer {
  return layPlugins(
    files,
    ctx,
    { config: dflt, rendering: new Map() },
    "<installed plugins>",
    allowedPalettes,
  );
}

/**
 * Why each of `definitions` would not load as an installed layer over `dflt`:
 * what `cc-candybar plugin install` refuses before it writes anything.
 */
// [LAW:single-enforcer] The install's verdict is laid exactly as the installed
// layer lays its plugins, so a definition that alone would drop is never
// installed.
export function definitionProblems(
  definitions: readonly PluginFile[],
  dflt: DslConfig,
  home: string,
): readonly DroppedPlugin[] {
  return installedLayer(definitions, { home }, dflt, undefined).dropped;
}

// The drop a loose file in a plugin root is: a plugin is a folder.
function strayDrop({ path: file, scope }: Stray): DroppedPlugin {
  const root = nodePath.dirname(file);
  return {
    path: file,
    scope,
    name: undefined,
    reason: `a plugin is a folder holding its ${DEFINITION_FILE}: move this file to ${nodePath.join(root, "<name>", DEFINITION_FILE)}`,
  };
}

/**
 * Load a snapshot's chain, lowest precedence first: each layer merges over
 * the config the layers below it built (the bundled default and the installed
 * plugins at the bottom), through the very merge the bundled default takes —
 * so a layer may declare only what differs, a segment the user declared
 * included (brandon-plugins-ktag.8th).
 *
 * A broken file never takes the others down: the load takes the largest set
 * of the chain's files that loads (largest-set.ts), and each file left out
 * is `broken`, with the error that left it out.
 *
 * [LAW:effects-at-boundaries] Every text and every fact about the disk is the
 * snapshot's: the load opens no file, so a writer proves the text it is about
 * to write by handing in a snapshot that holds it. `home` is what a `~` in a
 * plugin's data path expands to. `trace` hears the advisories of the chain
 * taken. The snapshot's own notices are the caller's to show: the load reads
 * none.
 *
 * [LAW:dataflow-not-control-flow] One fold over the sets; an empty chain, and
 * a chain whose every file is broken, load the bundled default through the
 * same no-file load.
 */
export function loadSnapshot(
  snapshot: LoadSource,
  home: string,
  dflt: DslConfig,
  trace: ChainTrace,
  allowedPalettes?: ReadonlySet<string>,
): LoadedChain {
  const files = snapshot.chain.filter((l) => l.content.kind !== "absent");
  // [LAW:no-silent-failure] A ConfigError is a verdict on the files tried,
  // carrying the advisories their texts earned before it; anything else is a
  // defect and propagates.
  const judge = (taken: readonly Layer[]): Judgement => {
    const heard: Advisory[] = [];
    const hears: ChainTrace = { warned: (w) => heard.push(...w) };
    try {
      const { plugins, base, layers } = mergeChain(
        { ...snapshot, chain: taken },
        home,
        dflt,
        hears,
        allowedPalettes,
      );
      const loaded = validateChain(
        plugins,
        base,
        layers,
        hears,
        allowedPalettes,
      );
      return { kind: "loaded", value: { loaded, heard } };
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
      return {
        kind: "refused",
        value: { error: e, heard: [...heard, ...e.warnings] },
      };
    }
  };
  const chosen = largestLoadingSet(files, judge);
  // [LAW:no-silent-failure] The empty set is the bundled default with the
  // installed plugins, each of which drops itself rather than failing it, so
  // its refusal is a defect, thrown as the error it is: file and line.
  if (chosen.kind === "none") throw chosen.refused.error;
  const { loaded, heard } = chosen.loaded;
  // [LAW:no-silent-failure] A file left out still says what its text earned,
  // once, beside its error: the sets judged overlap, so they hear the same
  // advisories.
  const said = new Set(heard.map((a) => JSON.stringify(a)));
  trace.warned([
    ...heard,
    ...chosen.left.flatMap(({ refused }) =>
      refused.heard.filter((a) => {
        const key = JSON.stringify(a);
        if (said.has(key)) return false;
        said.add(key);
        return true;
      }),
    ),
  ]);
  return {
    ...loaded,
    broken: chosen.left.map(({ file, refused }) =>
      about(file.path, refused.error),
    ),
  };
}

// [LAW:one-source-of-truth] The one error of a file that could not be read:
// the load leaves it out in these words, and the bar names a file the host
// cannot read now in them.
export const unreadableFile = (path: string, error: string): ConfigError =>
  new ConfigError(path, [{ path: "", message: `could not be read: ${error}` }]);

type Judgement = Verdict<
  {
    readonly loaded: Omit<LoadedChain, "broken">;
    readonly heard: readonly Advisory[];
  },
  { readonly error: ConfigError; readonly heard: readonly Advisory[] }
>;

// [LAW:one-source-of-truth] A file left out is named by its error alone: one
// whose chain's error names another file says that error as its own.
function about(file: string, error: ConfigError): ConfigError {
  return error.file === file
    ? error
    : new ConfigError(file, [
        {
          path: "",
          message: `the chain does not load with this file — ${error.message}`,
        },
      ]);
}

type MergedLayers = Array<LoadedFile & { path: string; config: DslConfig }>;

function mergeChain(
  snapshot: LoadSource,
  home: string,
  dflt: DslConfig,
  trace: ChainTrace,
  allowedPalettes?: ReadonlySet<string>,
) {
  const ctx: PluginContext = { home };
  // [LAW:one-source-of-truth] Installed plugins are the layer every file
  // merges over: bundled < installed < the chain's files (and what each
  // lists). A file names an installed plugin's segment exactly as it names a
  // bundled one.
  const merged = installedLayer(snapshot.plugins, ctx, dflt, allowedPalettes);
  const plugins = {
    ...merged,
    dropped: [...merged.dropped, ...snapshot.strays.map(strayDrop)],
  };
  const base = plugins.config;
  const layers: MergedLayers = [];
  for (const { path, role, content, listed } of snapshot.chain) {
    // [LAW:dataflow-not-control-flow] A layer not written yet is no layer of
    // the merge; a write creates it.
    if (content.kind === "absent") continue;
    // [LAW:no-silent-failure] A layer that could not be read fails every set
    // holding it, naming it, so the load leaves it out and says why.
    if (content.kind === "unreadable")
      throw unreadableFile(path, content.error);
    const below = layers.at(-1)?.plugins;
    const loaded = loadConfigSource(
      path,
      role,
      content.text,
      layers.at(-1)?.config ?? base,
      {
        ...ctx,
        // [LAW:one-source-of-truth] Each listed definition carries the scope
        // discovery found its layer under — never read off the file's name.
        listed,
        beneath: {
          dropped: [
            ...plugins.dropped,
            ...layers.flatMap((l) => l.plugins.dropped),
          ],
          rendering: below?.rendering ?? plugins.rendering,
        },
      },
      allowedPalettes,
    );
    trace.warned(loaded.warnings);
    layers.push({ ...loaded, path });
  }
  return { plugins, base, layers };
}

function validateChain(
  plugins: ReturnType<typeof mergeChain>["plugins"],
  base: DslConfig,
  layers: MergedLayers,
  trace: ChainTrace,
  allowedPalettes?: ReadonlySet<string>,
): Omit<LoadedChain, "broken"> {
  // [LAW:no-silent-failure] An installed plugin is on only where a config
  // places it, so its drop is the config's problem only where the config
  // reaches it (a stand-in carries it); one nothing reaches is said in the
  // daemon log alone — nobody asked for it.
  const reached = new Set(layers.flatMap((l) => [...l.plugins.reached]));
  const isReached = (d: DroppedPlugin): boolean => reached.has(d.path);
  const surfaced = plugins.dropped.filter(isReached);
  const unreached = plugins.dropped.filter((d) => !isReached(d));
  trace.warned(surfaced.map(droppedPluginAdvisory));
  // [LAW:one-source-of-truth] The namespaces the chain renders, a repository's
  // own included: what a placement is judged against, so a placement under
  // a plugin this session lacks draws nothing and one under a plugin it has
  // is checked against what that plugin declares.
  const rendering = layers.at(-1)?.plugins.rendering ?? plugins.rendering;
  const installed = {
    loaded: plugins.loaded,
    dropped: surfaced,
    unreached,
    reached,
    rendering,
  };
  const top = layers.at(-1);
  // The advisories validation earns over the whole chain (an insert cell no
  // tree could place) join the layers' own once it passes; a refusal carries
  // them on its ConfigError.
  const renderable = ({
    warnings,
    ...rest
  }: Renderable): Omit<Renderable, "warnings"> => {
    trace.warned(warnings);
    return rest;
  };
  if (top === undefined) {
    return {
      layers,
      base,
      installed,
      ...renderable(
        validateRenderable(
          noFile(base),
          rendering,
          "<default>",
          allowedPalettes,
        ),
      ),
    };
  }
  return {
    layers,
    base,
    installed,
    ...renderable(
      validateRenderable(
        top,
        rendering,
        top.path,
        allowedPalettes,
        layers.slice(0, -1).reverse(),
      ),
    ),
  };
}

export interface ChainTrace {
  readonly warned: (warnings: readonly Advisory[]) => void;
}

export interface LoadedChain {
  // Lowest first; each layer's `config` is the merge of it and every layer
  // below — the top one's is the merged tree before synthesis.
  readonly layers: ReadonlyArray<
    LoadedFile & { readonly path: string; readonly config: DslConfig }
  >;
  // What the first file merges over: the bundled default and the installed
  // plugins — the config an absent file reads as.
  readonly base: DslConfig;
  // The installed plugins under every layer: the definitions merged, and
  // those dropped (also `warned`).
  readonly installed: LoadedFile["plugins"] & {
    // Installed drops no layer reaches: logged, never a warning.
    readonly unreached: readonly DroppedPlugin[];
  };
  // The merged config the bar draws, and the placements it dropped
  // (validateRenderable).
  readonly config: ValidatedConfig;
  readonly dropped: readonly DroppedFileError[];
  // The merged config with every layer's insert cells placed
  // (validateRenderable's `placed`).
  readonly placed: DslConfig;
  // [LAW:no-silent-failure] Each file of the chain the load left out, with
  // why, in chain order; empty when every file loads.
  readonly broken: readonly BrokenFile[];
}

// A file of the chain the load left out: the error that left it out, which
// names it (`file`).
export type BrokenFile = ConfigError;

export interface LoadedFile {
  readonly raw: RawDslConfig;
  readonly source: string;
  readonly warnings: readonly Advisory[];
  // The plugin definitions the file listed: those merged, and those dropped
  // with why. The bar surfaces the drop in its warnings.
  readonly plugins: {
    readonly loaded: readonly PluginDefinition[];
    readonly dropped: readonly DroppedPlugin[];
    // The definition path of every drop a stand-in in this file's config
    // stands for.
    readonly reached: ReadonlySet<string>;
    // Each plugin namespace rendering at this layer, and its definition.
    readonly rendering: ReadonlyMap<string, NamedDefinition>;
  };
}

// [LAW:one-source-of-truth] What validation needs from one read: the merged
// config it promotes, and the file it was merged FROM — the raw fragments the
// author wrote and the text they wrote them in — so a diagnostic names the
// author's own path and line. loadConfigSource's result is one.
export interface AuthoredConfig {
  readonly config: DslConfig;
  readonly raw: RawDslConfig;
  readonly source: string;
}

/**
 * A plugin over the layer it joins. A plugin edits no `root` or `presets` and
 * declares only under its own namespace, so when the layer held nothing there
 * its declarations are all a check can find new: every reference they make
 * resolves, and no cycle runs through them. A plugin REPLACING one the layer
 * held is checked whole — the layer's own references and placements into that
 * namespace were checked against the plugin it replaces, and only a full check
 * sees them break, so the replacement drops alone rather than failing the file.
 * The file listing it is validated over the result, so the check is the same
 * tolerant one the bar loads by: a placement of a segment nothing declares
 * drops its cell and is reported by the file's own validation, never blamed
 * on the plugin.
 */
function checkPlugin(
  config: DslConfig,
  ns: string,
  replaces: boolean,
  filePath: string,
  allowedPalettes: ReadonlySet<string> | undefined,
): void {
  if (replaces) {
    // [LAW:single-enforcer] The bar's own judgment of what fails a config.
    validateRenderable(
      unauthored(config),
      new Map(),
      filePath,
      allowedPalettes,
    );
    return;
  }
  const owned = ownedBy(ns);
  const issues: ConfigIssue[] = [];
  // [LAW:one-source-of-truth] The declaration check reads the installed
  // themes (a theme-default action names one), the same set the replacing
  // branch above judges by, so a definition gets one verdict on either.
  const ctx: ValidateCtx = {
    source: "",
    issues,
    allowedPalettes: allowedPalettes ?? new Set(listResolvablePaletteNames()),
    groups: [],
    unplaced: [],
    inherited: [],
  };
  validateDeclarations(ctx, config, templateScopeOf(config), owned);
  validateNoCycles(ctx, config, owned);
  validateNoNesting(ctx, config, { checked: owned, authored: owned });
  if (issues.length > 0) throw new ConfigError(filePath, issues);
}

// A config no file was merged into (the bundled default validated on its own,
// a test's hand-built tree) authored every layout it carries, so its own root
// and presets are what the layout checks walk.
export function unauthored(config: DslConfig): AuthoredConfig {
  return {
    config,
    raw: { root: config.root, presets: config.presets },
    source: "",
  };
}

// "No user file exists": a uniform merge against an empty raw, no text, no
// advisories to earn.
const NO_FILE: LoadedFile = {
  raw: {},
  source: "",
  warnings: [],
  plugins: {
    loaded: [],
    dropped: [],
    reached: new Set(),
    rendering: new Map(),
  },
};

// A config the bar can draw, and the placements it dropped to draw it.
export interface Renderable {
  readonly config: ValidatedConfig;
  // [LAW:no-silent-failure] Each placement of an undeclared segment, as one
  // error per file that wrote one; empty for none.
  readonly dropped: readonly DroppedFileError[];
  // [LAW:one-source-of-truth] The merged config with every layer's insert
  // cells placed, before the load drops or synthesizes anything: the trees
  // the files authored as they render (an insert entry places its segment as
  // surely as a row). The synthesis passes' reads are proved against it, which
  // is what lets a load skip proving them (the exception at those passes).
  readonly placed: DslConfig;
  // The advisories the chain earns as a whole: each insert cell a tree that
  // renders could not place.
  readonly warnings: readonly Advisory[];
}

// A file beneath the one validated, by its path.
export type AuthoredLayer = AuthoredConfig & { readonly path: string };

/**
 * The same validation, except that a placement of an undeclared segment drops
 * only its own cell (loader/unplaced.ts) and is returned as `dropped`, rather
 * than refusing the whole config: the bar draws everything else the author
 * placed. Any other issue, at any stage, still refuses it, reported together
 * with the drops.
 * Sole producer of ValidatedConfig in the codebase — the phantom brand makes
 * "the renderer never receives an unvalidated config" a compile-time
 * invariant, not a runtime convention.
 *
 * [LAW:single-enforcer] One cast site, here, exclusive.
 */
export function validateRenderable(
  authoredConfig: AuthoredConfig,
  // Each plugin namespace rendering in the session the config renders for,
  // and the definition that won it: a placement under a namespace missing
  // here draws nothing and is no error (plugin-scope.ts).
  rendering: ReadonlyMap<string, NamedDefinition>,
  filePath = "<config>",
  allowedPalettes: ReadonlySet<string> = new Set(listResolvablePaletteNames()),
  // The files it merges over, nearest first.
  beneath: readonly AuthoredLayer[] = [],
): Renderable {
  const presence = presenceOf(authoredConfig.config.segments, rendering);
  const written = layerInserts(
    { ...authoredConfig, path: filePath },
    beneath,
    presence,
  );
  const addresses = layerAddresses(
    { ...authoredConfig, path: filePath },
    beneath,
    presence,
  );
  // [LAW:single-enforcer] Every layer's `insert` cells are placed here, once,
  // before any check or synthesis walks a tree — so each walk sees the trees
  // that render and none places a cell again.
  const judge = (
    cells: readonly InsertCell[],
    refused: readonly Advisory[],
  ): Renderable => {
    const inserted = placeInserts(
      authoredConfig.config,
      cells,
      written.authored,
    );
    return judgeRenderable(
      authoredConfig,
      filePath,
      allowedPalettes,
      beneath,
      inserted.config,
      presence,
      addresses,
      written.dropped,
      [...inserted.notices, ...refused],
    );
  };
  try {
    return judge(written.cells, []);
  } catch (e) {
    if (!(e instanceof ConfigError) || written.cells.length === 0) throw e;
    // [LAW:no-silent-failure] A layer's guess about the bar beneath it never
    // refuses that bar. The chain is judged again without any cell, so an
    // error that stands there is the files' own and refuses them as written;
    // otherwise the cells are taken in chain order, each judged over those
    // already taken, and a cell that brings an issue is left out and reported
    // against the entry that wrote it, whatever key the issue names.
    const bare = judge([], []);
    const own = new Set(
      bare.dropped.flatMap((d) => d.issues.map((i) => i.message)),
    );
    const { taken, refused } = written.cells.reduce<{
      taken: readonly InsertCell[];
      refused: readonly Advisory[];
    }>(
      (acc, cell) => {
        try {
          judge([...acc.taken, cell], []);
          return { ...acc, taken: [...acc.taken, cell] };
        } catch (err) {
          if (!(err instanceof ConfigError)) throw err;
          const why = err.issues
            .filter((issue) => !own.has(issue.message))
            .map((issue) => issue.message)
            .join("; ");
          return {
            ...acc,
            refused: [
              ...acc.refused,
              insertNotice(cell, [
                { cause: { kind: "refused", why }, tree: null },
              ]),
            ],
          };
        }
      },
      { taken: [], refused: [] },
    );
    return judge(taken, refused);
  }
}

// validateRenderable over one placement of the insert cells: `merged` is the
// config with them placed, `filed` the cells already dropped, and `notices`
// the advisories the placement earned.
function judgeRenderable(
  { raw, source }: AuthoredConfig,
  filePath: string,
  allowedPalettes: ReadonlySet<string>,
  beneath: readonly AuthoredLayer[],
  merged: DslConfig,
  presence: (name: string) => SegmentPresence,
  addresses: LayerAddresses,
  filed: readonly FiledIssue[],
  notices: readonly Advisory[],
): Renderable {
  const issues: ConfigIssue[] = [];
  const ctx: ValidateCtx = {
    source,
    issues,
    allowedPalettes,
    groups: [],
    unplaced: [],
    inherited: [],
  };
  // [LAW:single-enforcer] The one refusal every stage throws through, so the
  // drops ride with whichever issue refuses the config.
  const refuse = (): never => {
    throw new ConfigError(
      filePath,
      [...issues, ...ctx.unplaced, ...ctx.inherited],
      notices,
    );
  };
  const refuseIfIssues = (): void => {
    if (issues.length > 0) refuse();
  };
  validateCrossReferences(ctx, merged, raw, presence);
  validateNoCycles(ctx, merged);
  // A layer's address with a wrong value refuses the chain, as the same
  // value on a layout node would; the chain's blame names the layer.
  issues.push(...addresses.refused.map(({ issue }) => issue));
  refuseIfIssues();
  const dropped = droppedByFile(
    filePath,
    merged.segments,
    ctx,
    presence,
    beneath,
    [...filed, ...addresses.dropped],
  );
  // [LAW:dataflow-not-control-flow] Every undeclared placement leaves the
  // tree, reported or not: a cell whose plugin is absent here is no error, so
  // nothing was dropped, yet it must not reach the renderer. A config with
  // nothing to remove comes back as itself, so its trees keep their identity.
  const config = withoutUnplaced(merged);
  // [LAW:one-source-of-truth] A menu's keys are its PLACEMENT's, so they are
  // minted over the trees that render — which exist only now, merged and
  // cross-referenced — before the settings menu and edit chrome add their own.
  const withMenus = synthesizePlacementMenus(config, issues);
  refuseIfIssues();
  // [LAW:one-source-of-truth] Edit-mode's CHROME half (brandon-layout-edit-
  // 2gc.3), synthesized HERE — not in parseDslConfig alongside the toggle —
  // because it needs the fully merged, preset-resolved tree cross-ref/cycles
  // just proved sound. Its own output (segment refs
  // into freshly-synthesized segments, actions into freshly-synthesized
  // actions) is correct by construction and does not re-enter cross-ref/
  // cycle checking, exactly as group/menu synthesis's output doesn't either.
  // [LAW:dataflow-not-control-flow] candybar-settings-ui-aok.1's global settings
  // menu, spliced BEFORE edit chrome so edit chrome walks the final content tree
  // and treats the menu's reserved `candybar.` names as chrome-exempt — the
  // full ordering argument lives in settings-menu.ts's header, beside the pass
  // it governs.
  // [LAW:no-silent-failure] exception: what these passes mint does not
  // re-enter cross-ref, and a load does not re-prove its reads; a unit test
  // over authored configs names any that nothing declares (test/unit/synthesis-reads.test.ts),
  // and a chain test does the same for what only a loaded chain holds (test/integration/synthesis-reads-chain.test.ts).
  // [LAW:single-enforcer] Every level's per-segment settings resolve here,
  // once: after the settings menu places the bar's own cells, so they resolve
  // as every placement does, and before edit chrome reads each placement's
  // settings as what lies beneath a session's pick (loader/placements.ts).
  const settled = resolvePlacementSettings(
    synthesizeSettingsMenu(withMenus),
    addresses.levels,
  );
  issues.push(...addressedRelationIssues(settled, addresses.levels));
  refuseIfIssues();
  const withChrome = synthesizeEditChrome(settled);
  // [LAW:single-enforcer] Over the names the store is declared from, every
  // synthesized one included (nesting.ts).
  const authored = new Set(
    [
      ...declarationsAt({
        variables: raw.variables ?? {},
        segments: raw.segments ?? {},
      }),
    ].map(([name]) => name),
  );
  validateNoNesting(ctx, withChrome, {
    checked: () => true,
    authored: (name) => authored.has(name),
  });
  refuseSettingKeyOwners(ctx, withChrome);
  refuseIfIssues();
  // [LAW:single-enforcer] Authored and synthesized actions share the same
  // layer checkpoint before any reaches the renderer.
  const actions = Object.fromEntries(
    Object.entries(withChrome.actions).map(([name, action]) => [
      name,
      resolveActionLayer(action),
    ]),
  );
  const resolved = {
    ...withChrome,
    ...resolveVariableTypes(withChrome),
    actions,
  };
  const derived = deriveActionGates(resolved);
  if (derived.kind === "conflict") {
    issues.push(...derived.issues);
    return refuse();
  }
  const validated = { ...resolved, gates: derived.gates } as ValidatedConfig;
  // [LAW:single-enforcer] Whether the config's templates build is the compile
  // stage's judgement, the very one the build runs: no text the loader takes
  // can make the build throw.
  const built = compileTemplates(SYNTAX_ENGINE, templateInputOf(validated));
  if (built.kind === "failed") {
    const lineOf = keyLocator(source);
    issues.push(
      ...built.issues.map(({ at, message }) => ({
        path: at.join("."),
        message,
        line: lineOf(at),
      })),
    );
  }
  refuseIfIssues();
  return {
    config: validated,
    dropped,
    placed: merged,
    warnings: notices,
  };
}

// An issue, and the file it is reported against.
interface FiledIssue {
  readonly file: string;
  readonly issue: ConfigIssue;
}

// Every layer's `insert` cells, lowest layer first so a later cell may anchor
// on an earlier one, and the trees the files write. A cell naming no declared
// segment draws nothing, like any placement of one: it is left out and
// reported against the file and entry that wrote it, whichever layer that is
// — unless its plugin is absent here, which is no error.
function layerInserts(
  top: AuthoredLayer,
  // The files it merges over, nearest first.
  beneath: readonly AuthoredLayer[],
  presence: (name: string) => SegmentPresence,
): {
  readonly cells: readonly InsertCell[];
  readonly authored: AuthoredTrees;
  readonly dropped: readonly FiledIssue[];
} {
  const layers = [...beneath].reverse().concat(top);
  // [LAW:dataflow-not-control-flow] A cell anchored on a placement whose
  // plugin is absent is absent with it, through any chain of cells: its
  // anchor draws nothing here, so neither does it, and neither is an error
  // (unplaced.ts reportable).
  const standsOnAbsent = absentPlacement(
    top.config,
    layers.flatMap((layer) => layer.raw.insert ?? []),
    presence,
  );
  const anchored = (cell: InsertCell): boolean => !standsOnAbsent(cell.anchor);
  // [LAW:single-enforcer] A cell naming the bar's chrome (the settings menu's
  // anchor among it) never gets here: the parse refuses it (loader/layout.ts).
  const declared = (cell: InsertCell): boolean =>
    presence(cell.seg).kind === "declared";
  const broken = (cell: InsertCell): boolean => reportable(presence(cell.seg));
  const own = (layer: AuthoredLayer): readonly InsertCell[] =>
    (layer.raw.insert ?? []).filter(anchored);
  return {
    cells: layers.flatMap((layer) => own(layer).filter(declared)),
    authored: {
      root: layers.some((layer) => layer.raw.root !== undefined),
      presets: new Set(
        layers.flatMap((layer) => Object.keys(layer.raw.presets ?? {})),
      ),
    },
    // One locator per layer, so its source is parsed at most once.
    dropped: layers.flatMap((layer) => {
      const lineOf = keyLocator(layer.source);
      // A cell's own segment is judged whatever it stands on: a typo under a
      // present plugin is broken in every session, not only where its anchor
      // draws.
      return (layer.raw.insert ?? []).filter(broken).map((cell) => ({
        file: layer.path,
        issue: {
          path: cell.by.entry,
          message: unplacedMessage(
            cell.by.entry,
            cell.seg,
            top.config.segments,
            presence(cell.seg),
          ),
          line: lineOf(cell.by.entry.split(".")),
        },
      }));
    }),
  };
}

// Every layer's addresses, lowest layer first, as the resolver ranks them,
// less each it cannot apply. An address of a segment no config declares
// draws nothing, like a placement of one: it is left out and reported
// against the file that wrote it, unless its plugin is absent here, which is
// no error. One whose values its segment does not take refuses the chain, as
// the same values on a layout node do.
interface LayerAddresses {
  readonly levels: readonly LevelPlacements[];
  readonly dropped: readonly FiledIssue[];
  readonly refused: readonly FiledIssue[];
}

function layerAddresses(
  top: AuthoredLayer,
  // The files it merges over, nearest first.
  beneath: readonly AuthoredLayer[],
  presence: (name: string) => SegmentPresence,
): LayerAddresses {
  const { segments, styles } = top.config;
  const layers = [...beneath]
    .reverse()
    .concat(top)
    .flatMap((layer) =>
      layer.raw.placements === undefined
        ? []
        : [{ layer, placements: layer.raw.placements }],
    );
  const judged = layers.map(({ layer, placements }) => {
    const lineOf = keyLocator(layer.source);
    const filed = (
      id: string,
      segment: string,
      message: string,
    ): FiledIssue => ({
      file: layer.path,
      issue: {
        path: `placements.${id}.${segment}`,
        message,
        line: lineOf(["placements", id, segment]),
      },
    });
    const entries = addressesOf(placements.byId).map((at) => {
      const { id, segment, settings } = at;
      const decl = declarationOf(segments, segment);
      const declared =
        decl === undefined ? undefined : settingsOf(decl, styles);
      const here = presence(segment);
      return {
        at,
        declared,
        dropped:
          decl === undefined && reportable(here)
            ? [
                filed(
                  id,
                  segment,
                  unplacedMessage(
                    `placements.${id}.${segment}`,
                    segment,
                    segments,
                    here,
                  ),
                ),
              ]
            : [],
        refused: (declared === undefined
          ? []
          : settingValueProblems(declared, segment, settings)
        ).map((problem) =>
          filed(
            id,
            segment,
            `placements.${id}.${segment}: placement "${id}" of segment "${segment}" ${problem}`,
          ),
        ),
      };
    });
    const byId: Record<
      string,
      Record<string, Readonly<Record<string, SettingValue>>>
    > = Object.create(null);
    for (const { at, declared } of entries)
      if (declared !== undefined)
        (byId[at.id] ??= Object.create(null))[at.segment] = at.settings;
    return {
      level: { level: placements.level, byId },
      dropped: entries.flatMap(({ dropped }) => dropped),
      refused: entries.flatMap(({ refused }) => refused),
    };
  });
  return {
    levels: judged.map(({ level }) => level),
    dropped: judged.flatMap(({ dropped }) => dropped),
    refused: judged.flatMap(({ refused }) => refused),
  };
}

// [LAW:one-source-of-truth] The declaration a placed segment's settings are
// judged by, from one table: the config's segments beside the bar's own cells
// (`BAR_CELL_DECLARATIONS`). Undefined for a segment neither declares.
function declarationOf(
  segments: DslConfig["segments"],
  name: string,
): Partial<SegmentDecl> | undefined {
  const declared: Readonly<Record<string, Partial<SegmentDecl>>> = {
    ...BAR_CELL_DECLARATIONS,
    ...segments,
  };
  return Object.hasOwn(declared, name) ? declared[name] : undefined;
}

// [LAW:no-silent-failure] The relations a placement's settings break once
// every level's addresses are laid over its layout: each level's values may
// be legal alone and break a relation together, which only the resolved
// placement shows. Reported against the addresses that reach it.
function addressedRelationIssues(
  config: DslConfig,
  levels: readonly LevelPlacements[],
): readonly ConfigIssue[] {
  const addressed = (id: string, seg: string): boolean =>
    levels.some(({ byId }) => settingsAt(byId, id, seg) !== undefined);
  const messages = new Set(
    presetNames(config.presets).flatMap((preset) =>
      [...walkNodes(presetRoot(config, preset).node)].flatMap((node) => {
        if (node.kind !== "segment") return [];
        const id = placementId(node);
        const decl = declarationOf(config.segments, node.name);
        if (decl === undefined || !addressed(id, node.name)) return [];
        return settingRelationProblems(
          settingsOf(decl, config.styles),
          node,
        ).map(
          (problem) =>
            `placements.${id}.${node.name}: placement "${id}" of segment "${node.name}", with every level's settings laid over it: ${problem}`,
        );
      }),
    ),
  );
  return [...messages].map((message) => ({
    path: "placements",
    message,
  }));
}

// [LAW:no-silent-failure] Each dropped placement reported against the file
// that wrote it: this file's own, and each one inherited against the nearest
// file beneath whose own layout places it, at its path and line there. One no
// file wrote (an installed plugin's layout) stays under the tree that renders
// it.
function droppedByFile(
  filePath: string,
  // The segments the merged config declares.
  segments: DslConfig["segments"],
  ctx: ValidateCtx,
  presence: (name: string) => SegmentPresence,
  beneath: readonly AuthoredLayer[],
  // Insert cells already filed against the file that wrote them.
  filed: readonly FiledIssue[],
): DroppedFileError[] {
  const byFile = new Map<string, ConfigIssue[]>();
  const add = (file: string, issue: ConfigIssue): void => {
    byFile.set(file, [...(byFile.get(file) ?? []), issue]);
  };
  for (const { file, issue } of filed) add(file, issue);
  for (const issue of ctx.unplaced) add(filePath, issue);
  for (const { name, ...issue } of ctx.inherited) {
    const author = beneath.flatMap((layer) => {
      const at = authoredPlacement(layer.raw, name);
      return at === undefined ? [] : [{ layer, ...at }];
    })[0];
    if (author === undefined) add(filePath, issue);
    else
      add(author.layer.path, {
        path: author.path,
        message: unplacedMessage(
          author.layoutKey,
          name,
          segments,
          presence(name),
        ),
        line: findKeyLine(author.layer.source, author.path.split(".")),
      });
  }
  return [...byFile].map(
    ([file, issues]) => new DroppedFileError(file, issues),
  );
}

/**
 * Parse a JSON5 DSL config source into a RawDslConfig. JSON5 syntax + per-
 * record structural validation. Cross-references and cycles are NOT checked
 * here — they belong to validateRenderable, which runs on the merged shape.
 *
 * Returned shape preserves absence: top-level keys are optional in RawDslConfig.
 *
 * `allowedPalettes` is the set of palette names a `palette:` field may name.
 * It defaults to every name that resolves to a concrete Palette, so production
 * always validates loudly against the real registry. Tests inject a custom set
 * to exercise validation without depending on registry contents.
 *
 * `inheritedSegments` is the set of segment names the source may declare as a
 * DELTA (template omitted): the segments of the default it will be merged
 * over. It defaults to the empty set — a source parsed on its own (the bundled
 * default itself) must carry every template.
 */
export function parseDslConfig(
  filePath: string,
  source: string,
  allowedPalettes: ReadonlySet<string> = new Set(listResolvablePaletteNames()),
  inheritedSegments: ReadonlySet<string> = NO_INHERITED_SEGMENTS,
): RawDslConfig {
  return parseDslFile(filePath, null, source, allowedPalettes, () => ({
    inherited: inheritedSegments,
    layer: null,
  })).raw;
}

// The same parse, keeping the advisories the source earns between its two
// stages: the editability notice is computed once the text is JSON5 (so a
// syntax error is reported once, by stage 1, never again by the scanner on
// the same defect) and BEFORE structural validation, whose ConfigError
// carries it — a duplicate key beside an unknown top-level key is named
// beside that error, not after it is fixed.
function parseDslFile<L>(
  filePath: string,
  // The file's level, or null for one beneath every level (the bundled
  // default, a file judged alone).
  level: LayerRole | null,
  source: string,
  allowedPalettes: ReadonlySet<string> | undefined,
  // The layer the file merges over, built from the plugins it lists, and the
  // segment names that layer lets the file author as a delta.
  under: (
    plugins: readonly string[],
    segmentNames: readonly string[],
  ) => {
    readonly inherited: ReadonlySet<string>;
    readonly layer: L;
  },
): { raw: RawDslConfig; warnings: readonly Advisory[]; layer: L } {
  // ── Stage 1: JSON5 syntax. A parse error here is single, immediate, and
  // carries line/col from the json5 package — no point continuing to other
  // passes that need a parsed structure to inspect.
  const syntax = parseJson5Syntax(source);
  if (syntax.kind === "invalid")
    throw new ConfigError(filePath, [syntax.issue]);
  const json = syntax.value;
  const notice = editabilityNotice(filePath, source);
  // Named before structural validation, so a refusal carries them too.
  const warnings = [
    ...(notice === null ? [] : [notice]),
    ...payloadDeclarationNotices(
      filePath,
      source,
      isPlainObject(json) && isPlainObject(json.variables)
        ? Object.keys(json.variables)
        : [],
    ),
  ];

  const issues: ConfigIssue[] = [];
  const ctx: ValidateCtx = {
    source,
    issues,
    allowedPalettes: allowedPalettes ?? new Set(listResolvablePaletteNames()),
    groups: [],
    unplaced: [],
    inherited: [],
  };

  // ── Stage 2: top-level shape + per-record shape. Absence survives as
  // `undefined` in the returned RawDslConfig.
  if (!isPlainObject(json)) {
    throw new ConfigError(
      filePath,
      [
        {
          path: "",
          message: `Config root must be an object, got ${describeType(json)}`,
        },
      ],
      warnings,
    );
  }

  // The plugin list is read ahead of the rest: the layer it builds decides
  // which segment names the file may author as a delta. Its own issues are
  // reported once, by validateTopLevel.
  const { inherited, layer } = under(
    json.plugins === undefined
      ? []
      : (validatePluginRefs({ ...ctx, issues: [] }, json.plugins) ?? []),
    isPlainObject(json.segments) ? Object.keys(json.segments) : [],
  );
  const raw = validateTopLevel(
    ctx,
    json,
    inherited,
    actionHomeOf(filePath),
    filePath,
    level,
  );

  const advised = [...warnings];
  if (issues.length > 0) {
    throw new ConfigError(filePath, issues, advised);
  }

  return { raw, warnings: advised, layer };
}

// ─── Internals ───────────────────────────────────────────────────────────────

const NO_INHERITED_SEGMENTS: ReadonlySet<string> = new Set();

// [LAW:types-are-the-program] Returns RawDslConfig — absence of a top-level
// key survives the parse as `undefined`, distinct from explicit empty. The
// merge step downstream decides what "absent" means policy-wise (currently:
// inherit from default).
function validateTopLevel(
  ctx: ValidateCtx,
  raw: Record<string, unknown>,
  inheritedSegments: ReadonlySet<string>,
  // Where the file's actions are declared: a `run` runs in its directory.
  home: ActionHome,
  // The file being parsed: stamped on each `insert` cell it writes.
  file: string,
  level: LayerRole | null,
): RawDslConfig {
  for (const key of Object.keys(raw)) {
    if (!TOP_LEVEL_KEYS.has(key)) {
      ctx.issues.push({
        path: key,
        message: `Unknown top-level key "${key}". Expected one of: ${[...TOP_LEVEL_KEYS].join(", ")}`,
        line: findKeyLine(ctx.source, [key]),
      });
    }
  }

  const out: Mutable<RawDslConfig> = {};
  if (raw.globals !== undefined)
    out.globals = validateGlobals(ctx, "globals", raw.globals);
  if (raw.variables !== undefined)
    out.variables = validateVariables(ctx, "variables", raw.variables);
  if (raw.segments !== undefined)
    out.segments = validateSegments(ctx, raw.segments, inheritedSegments);
  if (raw.root !== undefined)
    out.root = validateRootFragment(ctx, "root", raw.root);
  if (raw.insert !== undefined)
    out.insert = validateInsert(ctx, raw.insert, file);
  if (raw.placements !== undefined)
    out.placements = {
      level,
      byId: validatePlacements(ctx, raw.placements),
    };
  if (raw.actions !== undefined)
    out.actions = validateActions(ctx, raw.actions, home);
  if (raw.styles !== undefined) out.styles = validateStyles(ctx, raw.styles);
  if (raw.themeDefaults !== undefined)
    out.themeDefaults = validateThemeDefaults(ctx, raw.themeDefaults);
  // [LAW:one-source-of-truth] Parsed BEFORE the synthesis passes below, because
  // a preset's `root` runs through the same validateRootFragment and therefore collects
  // its group sugar into the same `ctx.groups` the top-level root does — the
  // synthesized artifacts must see every group the config declares, wherever it
  // was staged from.
  if (raw.presets !== undefined)
    out.presets = validatePresets(ctx, raw.presets);
  if (raw.helpers !== undefined)
    out.helpers = validateHelpers(ctx, raw.helpers);
  if (raw.plugins !== undefined)
    out.plugins = validatePluginRefs(ctx, raw.plugins);
  // [LAW:one-source-of-truth] Group sugar synthesis runs AFTER every section
  // parsed: each group collected during the root walk emits its state var +
  // cycle action + toggle segment into the raw sections (so they merge over the
  // default and cross-ref like any user declaration), and user names under the
  // reserved namespace are rejected against the fully-parsed sections.
  // [LAW:one-source-of-truth] The `menus.` reservation and every `{{ menu }}`
  // call's shape, checked where the author wrote them; the keys each placement
  // derives are minted after merge (validateRenderable). Then the authored
  // keys.
  // [LAW:no-ambient-temporal-coupling] This order is load-bearing: the check
  // reads the sections before `synthesizeGroupDecls` writes its minted
  // `groups.` keys into them, or it refuses the loader's own keys as authored.
  refuseMintedKeys(ctx, out, checkMenuDecls(ctx, out));
  synthesizeGroupDecls(ctx, out, level);
  // [LAW:one-source-of-truth] Edit-mode's TOGGLE half (brandon-layout-edit-
  // 2gc.3) — unconditional, like the reservation above, so `edit.mode`/
  // `edit.toggle` exist in EVERY parsed file and a hand-authored trigger
  // segment cross-ref-checks normally. The CHROME half (the per-position +/-
  // affordances) runs later, in validateRenderable, once the merged/preset-
  // resolved tree exists to derive it from.
  synthesizeEditModeToggle(ctx, out);
  // [LAW:one-source-of-truth] The global settings menu reserves its namespace
  // here and synthesizes NOTHING here: the tree it must be present in only
  // exists after merge (a user `root` replaces the default's), so the artifacts
  // are minted in validateRenderable. The reservation is unconditional all the same,
  // mirroring every other namespace above — "you never author candybar.*" is a
  // stable contract, not a rule that switches on when the pass happens to fire.
  reservedNamespaceCollisions(
    ctx,
    out,
    SETTINGS_NS,
    "the global settings menu",
  );
  pluginScopeCollisions(ctx, out, inheritedSegments);
  refuseDoubleHolds(ctx, out);
  // [LAW:no-ambient-temporal-coupling] The level stamp is what the parse
  // returns, so no pass above can add a node it misses.
  return arrangedBy(out, level);
}

const TOP_LEVEL_KEYS = new Set([
  "globals",
  "variables",
  "segments",
  "root",
  "insert",
  "placements",
  "actions",
  "styles",
  "themeDefaults",
  "presets",
  "helpers",
  "plugins",
]);

// `plugins:` is a list of definition paths. Loading them is applyPlugins'
// job, after the parse: a definition that fails drops itself, never the file.
function validatePluginRefs(
  ctx: ValidateCtx,
  raw: unknown,
): readonly string[] | undefined {
  const list = pluginList(raw);
  if (list !== undefined) return list;
  ctx.issues.push({
    path: "plugins",
    message: `"plugins" must be a list of plugin definition paths, got ${describeType(raw)}`,
    line: findKeyLine(ctx.source, ["plugins"]),
  });
  return undefined;
}
