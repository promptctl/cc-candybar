// [LAW:one-source-of-truth] The preset RESOLUTION seam: the three questions a
// render asks about presets — which one is active, what layout does it stage,
// what display globals does it carry — answered in one place, from one map.
//
// A preset is to configuration what a style is to a theme, and that is the
// implementation instruction, not an analogy: the selection rides the SAME
// per-config-member seam styles rides (effectiveMemberName in themes/policy.ts),
// the domain is threaded as DATA through the same perConfigDomainsFor the click
// gate and the rendered options both read, and an unknown name collapses to the
// same kind of always-present floor. Nothing here is parallel machinery
// [LAW:one-type-per-behavior].
//
// WHERE THE PRESET LAYER SITS — the five-layer precedence chain, documented in
// full in docs/interaction-authoring.md ("persist / reset"), which is the ONE
// place it is written down:
//
//   bundled default  <  CONFIG FILE  <  ACTIVE PRESET  <  session pick
//                    <  EDIT MODE
//
// The preset's position is forced by its lifetime, not chosen. Everything to
// its left is resolved once per RenderCache entry (an entry serves many
// sessions: the config file is read in buildState — and it is the ONE durable
// store, candybar-config-dqe, so a `persist` click edits that same file);
// everything from the preset rightward is resolved per render, because the pick
// is per session. The chain is therefore monotonic in "how late is this
// decided", which is why a preset overrides the file's default (switching to a
// "compact" arrangement must actually change padding, even for a user who once
// persisted a padding they liked) while a session's own click still wins over
// the preset (a click is later still).
//
// The same rule places the last rung (candybar-settings-ui-aok.5): edit mode's
// `editGlobals` fragment is decided later than ANY session pick — a user picks
// endcaps, and only afterwards enters edit mode — so it is the new rightmost
// layer, and a session pick of "capsule" cannot survive into a mode whose whole
// job is to stop segments reading as one continuous strip. It differs from
// every rung to its left in LIFETIME rather than in kind: nothing writes it to
// SessionState or the config file, so leaving edit mode restores the
// previous style with no save/restore path — the session's own pick was never
// overwritten, only out-ranked [LAW:dataflow-not-control-flow]. The rung itself
// is the `staged` parameter of effectiveGlobal (themes/policy.ts); this comment
// is the ONE place the order is written down.

// [LAW:one-way-deps] Type-only, so nothing is emitted and option-domain.ts (a
// leaf that deliberately never imports dsl-types.ts) can import PRESET_NAMES
// from here without a runtime cycle.
import type {
  ContainerNode,
  DslConfig,
  Globals,
  InsertCell,
  PresetDecl,
} from "./dsl-types.js";
import {
  EMPTY_ROWS,
  insertCells,
  mergeRoot,
  restages,
  rootNode,
  type Unplaced,
  type Unplacing,
} from "./root.js";
import { effectiveMemberName, type Folded } from "../themes/policy.js";
import { advisory, type Advisory } from "./loader/diagnostics.js";

// [LAW:one-source-of-truth] The floor preset's name, spelled once. `styles` has
// `"none"` (the identity adaptation); presets have `"default"` (the identity
// fragment — the empty PresetDecl, i.e. the config's own root and globals
// unchanged). The bundled default declares it and merge-by-name cannot remove
// it, so every merged DslConfig carries it by construction.
export const PRESET_FLOOR = "default";

// [LAW:dataflow-not-control-flow] The floor's fragment is the EMPTY one — no
// alternative root, no globals delta — which is exactly what "no preset chosen"
// already means. It is a value the lookup below starts from rather than a case
// the lookup handles, so the floor resolves whether or not any config declares
// it. The bundled default declares `default: {}` for a different job: to put the
// floor in the DOMAIN, so a `{{ menu }}` lists it and the derived click gate
// admits a click that returns to it. Domain membership and resolvability are two
// guarantees, and this one does not lean on the other.
const FLOOR_FRAGMENT: PresetDecl = {};

// [LAW:one-source-of-truth] THE preset domain: every arrangement selectable in
// this config — the declared alternatives with the floor always among them. The
// three readers that each need "the preset names" (perConfigDomainsFor, which
// feeds the rendered options AND the derived click gate; registerDslConfig's
// per-preset compile; the `presets` template binding) call this rather than
// spelling `Object.keys(config.presets)` themselves, so the menu you can see,
// the click the wire admits, and the layouts that were compiled are the same
// set by construction — a click returning to the floor cannot be rejected by a
// gate that forgot the floor was selectable.
//
// This is deliberately STRONGER than the styles seam it otherwise mirrors, where
// "none" is in the domain only because the bundled stdlib ships it. The floor's
// membership is a fact about the resolution, not about any config, so it is
// stated here once rather than depending on a merge going right.
export function presetNames(
  presets: Readonly<Record<string, unknown>>,
): readonly string[] {
  return [...new Set([PRESET_FLOOR, ...Object.keys(presets)])];
}

// [LAW:parse-dont-validate] THE parse of a preset pick: a name in the preset
// domain, the floor included, or null. The fold and the setting table both
// read it.
export const presetMember =
  (presets: Readonly<Record<string, unknown>>) =>
  (raw: string): string | null =>
    presetNames(presets).includes(raw) ? raw : null;

// [LAW:one-type-per-behavior] The preset domain's instance of the shared
// per-config-member resolver — the same call shape effectiveStyleName makes, one
// dimension over. A stale or deleted name collapses to PRESET_FLOOR rather than
// throwing, and the caller publishes this RESOLVED name as `preset.effective`
// so the bar's label and the bar's layout can never disagree
// [LAW:no-silent-failure].
export function effectivePresetName(
  sessionPreset: string | null,
  globalsPreset: string | undefined,
  declaredPresets: Readonly<Record<string, PresetDecl>>,
): Folded<string> {
  // [LAW:types-are-the-program] No staged rung, and the absence is enforced
  // rather than assumed: every globals fragment that could stage one — a
  // preset's own `globals`, edit mode's `editGlobals` — has `preset` swapped for
  // a rejection in its schema (loader/globals.ts), so "a fragment selected a
  // preset" is unrepresentable and there is nothing here to resolve against.
  // Which preset is active keeps exactly one authority.
  return effectiveMemberName(
    undefined,
    sessionPreset,
    globalsPreset,
    PRESET_FLOOR,
    presetMember(declaredPresets),
  );
}

// [LAW:single-enforcer] The one place an effective preset NAME becomes the
// fragment a render reads — a declared preset, or the floor's identity fragment
// layered under them so the floor never depends on being declared. By the time
// a name reaches here it must be one of those: effectivePresetName collapses
// unknown names to the floor.
// [LAW:no-defensive-null-guards] the throw is the loud failure for that broken
// invariant (a caller that skipped the resolution and passed a raw session
// string), never a silent empty-fragment fallback that would render one
// arrangement while the bar's label named another — the exact contract
// styleKeyByName holds for styles.
export function presetByName<P extends Pick<PresetDecl, "root">>(
  presets: Readonly<Record<string, P>>,
  name: string,
): P {
  // [LAW:types-are-the-program] exception: the floor is the empty fragment,
  // which every `PresetDecl` field admits, so it is any `P` a caller names.
  const preset = { [PRESET_FLOOR]: FLOOR_FRAGMENT as P, ...presets }[name];
  if (preset === undefined) {
    throw new Error(
      `Preset "${name}" is not declared in this config — effectivePresetName ` +
        `collapses unknown names to "${PRESET_FLOOR}", which always resolves; ` +
        `a miss here means a raw name reached this function without going ` +
        `through that resolution`,
    );
  }
  return preset;
}

// A preset's layout AND the config path that layout was authored at, as a total
// function of the name: the preset's fragment merged over the config's own root
// (root.ts's mergeRoot — the SAME fold a file's root takes over the bundled
// default's). A preset that restages nothing — no root, or an empty rows map —
// renders the config's own root, which lives at `root` and not under this
// preset's name.
//
// [LAW:one-source-of-truth] Both halves come from ONE decision on purpose. The
// fallback used to be resolved here while the diagnostic path was spelled
// separately at the compile site as `presets.<name>.root`, so the two disagreed
// for exactly the configs that never opted into presets at all: a plain config
// with no `presets:` block reported its own root's template errors under
// `presets.default.root`, naming a node the author never wrote. Returning the
// tree together with where it came from makes that drift unrepresentable rather
// than merely fixed [FRAMING:representation].
export function presetRoot(
  // [LAW:types-are-the-program] A preset's root alone: what a compile reads of
  // a preset, so a read of its `globals` on that path is a type error.
  config: Pick<DslConfig, "root"> & {
    readonly presets: Readonly<Record<string, Pick<PresetDecl, "root">>>;
  },
  name: string,
): { readonly node: ContainerNode; readonly path: string } {
  // [LAW:dataflow-not-control-flow] One merge for every preset — the floor's
  // empty fragment is the identity, not an arm — and the path is a projection
  // of the same fact the merge folds over (does the fragment restage anything?).
  const fragment = presetByName(config.presets, name).root ?? EMPTY_ROWS;
  return {
    node: rootNode(mergeRoot(fragment, config.root)),
    path: restages(fragment) ? `presets.${name}.root` : "root",
  };
}

// [LAW:single-enforcer] THE placement of every layer's `insert` cells, run
// once by the loader before anything walks a tree: into the config's own
// root, and into each preset that restages, over the tree that preset
// renders — so a preset's whole tree decides its own anchors and clashes,
// and a preset that restages nothing renders the config's root, cells and
// all. The result holds no cells to place, so no later pass can place one
// again.
// [LAW:one-source-of-truth] With any cell to place, every preset that
// restages carries the tree it was judged as, whole: a rows map left as
// written would merge again over the root that now holds the cells, and
// render a tree nobody judged. With none, the config is returned as it came.
// [LAW:no-silent-failure] Each cell the trees could not place comes back as
// one warning the bar shows: the file and entry that wrote it, why, and
// every tree it missed.
// [LAW:no-silent-failure] exception: a tree no config file writes — the
// bundled root, a preset only the bundled default declares — is not warned
// for. Its tree is ours, not the user's, so a cell whose anchor it lacks has
// no "beside" there — like a `when` that is false, not a broken state — and
// warning would put a standing ⚠ on every bar a repo adds to.
export function placeInserts(
  config: DslConfig,
  cells: readonly InsertCell[],
  // The trees some config file writes.
  authored: AuthoredTrees,
): { readonly config: DslConfig; readonly notices: readonly Advisory[] } {
  if (cells.length === 0) return { config, notices: [] };
  const own = insertCells(config.root, cells);
  const restaged = Object.entries(config.presets)
    .filter(([, preset]) => restages(preset.root ?? EMPTY_ROWS))
    .map(([name, preset]) => ({
      name,
      preset,
      ...insertCells(mergeRoot(preset.root ?? EMPTY_ROWS, config.root), cells),
    }));
  // Every tree each cell missed, by the kind of why, in the order the trees
  // were placed: a cell and a kind of why are one advisory.
  const missed = new Map<
    InsertCell,
    Map<InsertRefusal["kind"], readonly [Miss, ...Miss[]]>
  >();
  const miss =
    (tree: string) =>
    ({ cell, cause }: Unplaced): void => {
      const kinds =
        missed.get(cell) ??
        new Map<InsertRefusal["kind"], readonly [Miss, ...Miss[]]>();
      const soFar = kinds.get(cause.kind);
      kinds.set(
        cause.kind,
        soFar === undefined ? [{ cause, tree }] : [...soFar, { cause, tree }],
      );
      missed.set(cell, kinds);
    };
  (authored.root ? own.unplaced : []).forEach(miss("the root"));
  for (const { name, unplaced } of restaged.filter(({ name }) =>
    authored.presets.has(name),
  ))
    unplaced.forEach(miss(`preset "${name}"`));
  return {
    config: {
      ...config,
      root: own.root,
      presets: {
        ...config.presets,
        ...Object.fromEntries(
          restaged.map(({ name, preset, root }) => [
            name,
            { ...preset, root: rootNode(root) },
          ]),
        ),
      },
    },
    notices: [...missed].flatMap(([cell, kinds]) =>
      [...kinds.values()].map((misses) => insertNotice(cell, misses)),
    ),
  };
}

// Which trees a config file writes: its root, and the presets it declares.
export interface AuthoredTrees {
  readonly root: boolean;
  readonly presets: ReadonlySet<string>;
}

// What befell an insert cell: a tree could not place it, or the bar refused
// it with the issues placing it brought (`why`, words that move).
export type InsertRefusal =
  | Unplacing
  | { readonly kind: "refused"; readonly why: string };

// One place that could not take an insert cell: the tree that missed it (none
// where the bar refused the cell as a whole), and why.
export interface Miss {
  readonly cause: InsertRefusal;
  readonly tree: string | null;
}

// [LAW:one-source-of-truth] THE spelling of an advisory about one insert
// cell, over everything that befell it by one kind of why: the file and entry
// that wrote it, the segment, and a sentence for each distinct cause, naming
// the trees it came from. It is about the cell's own fields and that kind,
// never its position in the file's list (deleting an earlier cell must not
// move it) nor the words of a cause (the segment holding its id, the trees it
// missed), which move while the cell stays refused. All of `misses` share one
// kind; the first names it.
export function insertNotice(
  cell: InsertCell,
  misses: readonly [Miss, ...Miss[]],
): Advisory {
  const place = `${cell.relation} "${cell.anchor}"`;
  const id = cell.id ?? cell.seg;
  const wordsOf = (cause: InsertRefusal): string => {
    switch (cause.kind) {
      case "id-held":
        return `as "${id}", but placement "${id}" is already segment "${cause.held}" — give the cell its own id`;
      case "no-anchor":
        return `${place}, but there is no placement "${cell.anchor}"`;
      case "refused":
        return `${place}, but the bar refuses it there: ${cause.why}`;
    }
  };
  const trees = new Map<string, string[]>();
  for (const { cause, tree } of misses) {
    const words = wordsOf(cause);
    trees.set(words, [
      ...(trees.get(words) ?? []),
      ...(tree === null ? [] : [tree]),
    ]);
  }
  const sentences = [...trees].map(
    ([words, from]) =>
      `${cell.by.file}: ${cell.by.entry} places "${cell.seg}" ${words}${from.length === 0 ? "" : ` (in ${from.join(", ")})`}`,
  );
  return advisory(
    [
      "insert",
      cell.by.file,
      cell.seg,
      cell.id ?? null,
      cell.relation,
      cell.anchor,
      misses[0].cause.kind,
    ],
    sentences.join("\n"),
  );
}

// [LAW:dataflow-not-control-flow] A preset's display globals, as a total
// function of the name: the config's globals with the preset's shallow-merged
// over them, per field — the SAME per-field cascade mergeWithDefault applies to
// `globals` everywhere else in the loader, so a preset naming `padding` says
// nothing about `endcaps`. The empty fragment yields the config's globals
// unchanged, so again no floor-shaped branch.
export function presetGlobals(config: DslConfig, name: string): Globals {
  return { ...config.globals, ...presetByName(config.presets, name).globals };
}
