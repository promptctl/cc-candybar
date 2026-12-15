// [LAW:one-source-of-truth] The config FILE is the one durable store
// (candybar-config-dqe). A `persist` click, a `reset`, a `+`/`-` layout edit
// — every durable write lands in the file the session's render actually
// read, at the path its persist key spells (loader/persist-target.ts). There
// is no machine-owned overrides layer beside it: two durable stores for one
// key could disagree, and nothing could say which was lying. What remains is
// config file < session pick, and the session pick never claims to be the
// durable answer.
//
// [LAW:effects-at-boundaries] The renderer prepares edits against the config
// snapshot. The host applies them to the file in src/daemon/effect-interpreter.ts.
// The JSON5 editor preserves the text outside each edited span.
//
// [LAW:dataflow-not-control-flow] A VALUE write is one splice at the path its
// key spells: `globals` merge per field, and so do `segments.<name>` and
// `presets.<name>` (loader/merge.ts), so a first pin under a bundled name
// writes that one field and nothing else, and a reset that empties the
// declaration prunes it (json5-edit's deleteValue) so the name tracks the
// bundled one again. Only a STRUCTURAL edit on a tree the file inherits has
// something to author first — the one row (`root.rows.<name>`, the by-name
// cascade of src/config/root.ts) or the one preset root
// (`presets.<name>.root`) the edit lands in — and that step is the identity
// when the file already authors it.

import { BadVerbArgs } from "../daemon/foundations/verb-error";
import type { LoadedChain } from "../config/dsl-loader.js";
import {
  chainAt,
  contentOfText,
  layerForRole,
  writable,
  type ConfigSnapshot,
  type Layer,
  type LayerContent,
} from "../config/config-snapshot.js";
import { requireLayerText } from "./config-writes.js";
import { layerRank, type LayerRole } from "../config/layer-role.js";
import type { PlacementAddress } from "../config/placement-identity.js";
import {
  wholeBar,
  type ViewLevel,
  type WholeBar,
} from "../config/view-level.js";
import { ConfigError } from "../config/loader/diagnostics.js";
import { loadForWrite, writeRefusal } from "../config/write-rule.js";
import type {
  DslConfig,
  ValidatedConfig,
  Globals,
  LayoutNode,
  PresetDecl,
  RootFragment,
  SettingValue,
} from "../config/dsl-types.js";
import type { ThemeDefaultField } from "../config/globals-fields.js";
import {
  isRowsFragment,
  restages,
  ROW_NAME_RE,
  rootNode,
} from "../config/root.js";
import {
  presetNames,
  presetRoot,
  unreadNeighbourWithholds,
} from "../config/presets.js";
import {
  deleteValue,
  EMPTY_DOCUMENT,
  hasSegmentRef,
  insertSegmentRef,
  json5Text,
  JSON5_DIALECT,
  Json5EditError,
  movableTextOf,
  nodeAt,
  parseDocument,
  removeSegmentRef,
  restagesFragment,
  rowEntriesOf,
  setPlacementSetting,
  clearPlacementSetting,
  setValue,
  textOf,
  type Node,
} from "../config/json5-edit.js";
import {
  mintPlacement,
  type LayoutOp,
  type NewPlacement,
} from "../config/layout-ops.js";
import {
  parsePersistTarget,
  persistPath,
  persistedValueOf,
  presetGlobalsKey,
  type ConfigPath,
  type PersistTarget,
  type ValueTarget,
} from "../config/loader/persist-target.js";

// [LAW:parse-dont-validate] The write gate canonicalizes to a STRING (the
// wire currency); this is the boundary that lifts it into the JSON5 text of
// the typed value the file declares (`persistedValueOf`). An out-of-range/non-numeric
// string for a "number" field is a caller bug (the range validator already
// canonicalized it), so it throws loudly rather than writing a wrongly-typed
// value.
export function persistValueText(key: string, raw: string): string {
  const lifted = persistedValueOf(requireValueTarget(key), raw);
  if ("reason" in lifted) {
    throw new Error(`persistValueText: "${key}" ${lifted.reason}`);
  }
  return JSON.stringify(lifted.value);
}

// ─── The file ────────────────────────────────────────────────────────────────

// [LAW:single-enforcer] A layer as a click edits it: the text the edit starts
// from, the file's or the empty document where the layer has no file, and
// the document the editor reads there. A file the editor refuses (one holding
// no value, a duplicate key) is the click's refusal, naming the file in the
// editor's words, and nothing is written.
interface EditedText {
  readonly text: string;
  readonly doc: Node;
}

function editedText(file: string, before: string | null): EditedText {
  const text = before ?? EMPTY_DOCUMENT;
  try {
    return { text, doc: parseDocument(text) };
  } catch (e) {
    if (!(e instanceof Json5EditError)) throw e;
    throw new BadVerbArgs(
      `refused: ${file}: ${e.reason} — the settings menu cannot edit this file until it is fixed`,
    );
  }
}

function has(doc: Node, p: ConfigPath): boolean {
  return nodeAt(doc, p) !== undefined;
}

// ─── Where a target lives, and what authors it ──────────────────────────────

// [LAW:types-are-the-program] A structural edit's placement in THIS file:
// the path the edited tree is spliced at, and the TREE the file must author
// before that path exists — the bundled row or preset root the edit lands
// in — or null when the file already authors it. There is no "declared
// nowhere" placement: the cascade refuses instead.
interface Placement {
  readonly path: ConfigPath;
  readonly unit: { readonly path: ConfigPath; readonly value: unknown } | null;
}

// [LAW:one-source-of-truth] The A-grammar spelling of a canonical tree, so a
// materialized root reads like a root the user would write (`{ h: [...] }`,
// bare segment names) rather than the loader's lowered form. A node that is
// already authoring grammar (the raw default's group sugar) passes through.
function authoredLayout(node: LayoutNode): unknown {
  if (node.kind === "segment") {
    const { name, id, settings, when } = node;
    return id === undefined && settings === undefined && when === undefined
      ? name
      : { seg: name, id, settings, when };
  }
  if (node.kind === "container") {
    const { kind, direction, children, ...own } = node;
    return {
      [direction === "horizontal" ? "h" : "v"]: children.map(authoredLayout),
      ...own,
    };
  }
  return node;
}

// A root fragment as authored: a `{ rows }` map spells each row, a tree
// spells itself. Lossless: the loader reads the spelling back to the same
// canonical fragment, own fields included (pinned in test/dsl-layout-edit).
export function authoredFragment(fragment: RootFragment): unknown {
  if (!isRowsFragment(fragment)) return authoredLayout(fragment);
  const { rows, ...own } = fragment;
  return {
    rows: Object.fromEntries(
      Object.entries(rows).map(([name, row]) => [name, authoredLayout(row)]),
    ),
    ...own,
  };
}

// [LAW:no-silent-failure] A write under a by-name declaration NEITHER the
// file nor what it inherits carries is the stale click: the gate admitted
// a key from a config this file no longer holds (a custom segment or preset
// deleted by hand since the render, another session's file). It refuses,
// never falls through — for a preset, "not declared" once read as "declares
// no root" and redirected the write onto the file's own top-level `root`.
function requireDeclared(
  doc: Node,
  own: ConfigPath,
  inherited: unknown,
  key: string,
): void {
  if (!has(doc, own) && inherited === undefined) {
    throw new BadVerbArgs(
      `cannot edit ${key}: neither the config file nor the layers beneath it declare ${own.join(".")}`,
    );
  }
}

// The path a value write splices at. A globals field is always declared; a
// segment field needs its segment declared somewhere, since the one field
// the file would then hold is a delta over the bundled declaration.
function valuePathOf(
  doc: Node,
  under: DslConfig,
  target: ValueTarget,
): ConfigPath {
  const path = persistPath(target);
  if (target.scope === "segment-palette") {
    requireDeclared(
      doc,
      ["segments", target.segment],
      under.segments[target.segment],
      path.join("."),
    );
  }
  return path;
}

// ─── The root cascade, as the file spells it ────────────────────────────────

// [LAW:one-type-per-behavior] One layer of the root cascade a preset renders
// (the rows the layers beneath hold < file root < the preset's fragment — the
// order mergeRoot folds in src/config/root.ts): its fragment in the AUTHORING
// grammar, the config-file path a structural edit to it lands at, and what
// the file must author first for that path to hold it — null for a layer the
// file already authors. Every layer is spelled the way it would sit in the
// file (an inherited one as the very text `ensureAuthored` would materialize),
// so one grammar reader (json5-edit) answers "does this layer hold the
// segment" for all of them [LAW:one-source-of-truth].
interface RootLayer {
  readonly path: ConfigPath;
  readonly fragment: Node;
  readonly unit: Placement["unit"];
}

function inheritedDoc(value: unknown): Node {
  return parseDocument(json5Text(value));
}

// The root the layers beneath merge to, one layer PER ROW: a first edit on an
// inherited row materializes `root.rows.<name>` alone, the by-name cascade's
// own unit, never the whole tree. A root a tree beneath lowered to positional
// rows has no row a file can name, so it is one layer: the whole tree.
function inheritedRowLayers(under: DslConfig): readonly RootLayer[] {
  if (!Object.keys(under.root.rows).every((name) => ROW_NAME_RE.test(name))) {
    const authored = authoredLayout(rootNode(under.root));
    return [
      {
        path: ["root"],
        fragment: inheritedDoc(authored),
        unit: { path: ["root"], value: authored },
      },
    ];
  }
  return Object.entries(under.root.rows).map(([name, row]) => {
    const authored = authoredLayout(row);
    return {
      path: ["root"],
      fragment: inheritedDoc({ rows: { [name]: authored } }),
      unit: { path: ["root", "rows", name], value: authored },
    };
  });
}

function fileLayer(doc: Node, path: ConfigPath): RootLayer | null {
  const fragment = nodeAt(doc, path);
  return fragment === undefined ? null : { path, fragment, unit: null };
}

// The preset's root as the layers beneath merge it, as a layer at its place
// in the file — a first structural edit materializes `presets.<name>.root`
// alone, the one field the edit lands in — or null for a preset that stages
// no root.
function inheritedRootLayer(
  path: ConfigPath,
  root: RootFragment | undefined,
): RootLayer | null {
  if (root === undefined) return null;
  const authored = authoredFragment(root);
  return {
    path,
    fragment: inheritedDoc(authored),
    unit: { path, value: authored },
  };
}

// [LAW:parse-dont-validate] The preset's fragment, by mergeWithDefault's own
// rule, field by field: the file's `root` under that name wins, else the one
// the layers beneath merge to, else the preset stages no root. A preset
// declared nowhere is the stale click requireDeclared refuses.
// [LAW:one-source-of-truth] A declared fragment that is the merge identity
// stages the config's own root, exactly as presetRoot classifies it
// (root.ts's `restages`), so every path this module names agrees with the
// one the renderer reports.
function presetLayer(
  doc: Node,
  under: DslConfig,
  preset: string,
): RootLayer | null {
  const own: ConfigPath = ["presets", preset];
  const path: ConfigPath = [...own, "root"];
  const inherited: PresetDecl | undefined = under.presets[preset];
  requireDeclared(doc, own, inherited, path.join("."));
  const layer =
    fileLayer(doc, path) ?? inheritedRootLayer(path, inherited?.root);
  return layer !== null && restagesFragment(layer.fragment) ? layer : null;
}

// [LAW:one-source-of-truth] The merged rows with their PROVENANCE, folded by
// the same algebra mergeRoot uses: a `{ rows }` layer spreads over the base
// by name (a replaced row keeps its place, a new one appends), a whole tree
// replaces the base outright. A tree is one block under an unauthorable key
// — its positional rows can never be replaced individually (root.ts's
// ROW_NAME_RE), so they are searched as the contiguous front they always
// form, in the pre-order the bar renders. Each entry carries the exact
// config-file address a structural edit to it lands at — the row's own
// `rows.<name>` member, or the whole tree — stamped here, where the layer's
// shape is known, so the splice edits the row the cascade chose and never
// re-searches the fragment in file order [LAW:parse-dont-validate].
type Cascade = ReadonlyMap<string, Placement & { readonly node: Node }>;
const TREE_BLOCK = "#";

function applyLayer(base: Cascade, layer: RootLayer): Cascade {
  const rows = rowEntriesOf(layer.fragment);
  return rows === null
    ? new Map([
        [
          TREE_BLOCK,
          { path: layer.path, unit: layer.unit, node: layer.fragment },
        ],
      ])
    : new Map([
        ...base,
        ...rows.map(
          (row) =>
            [
              row.key,
              {
                path: [...layer.path, "rows", row.key],
                unit: layer.unit,
                node: row.value,
              },
            ] as const,
        ),
      ]);
}

function cascadeOf(doc: Node, under: DslConfig, preset: string): Cascade {
  const layers = [
    ...inheritedRowLayers(under),
    fileLayer(doc, ["root"]),
    presetLayer(doc, under, preset),
  ].filter((layer): layer is RootLayer => layer !== null);
  return layers.reduce(applyLayer, new Map());
}

// [LAW:single-enforcer] THE answer to "which row does this click edit": the
// first merged row holding the segment, at the address the cascade stamped.
// [LAW:no-silent-failure] No row holds it ⇒ the bar clicked rendered before
// the row changed under it — loud, never a write somewhere plausible.
function layoutPlacementOf(
  doc: Node,
  under: DslConfig,
  preset: string,
  id: string,
): Placement {
  for (const { node, ...placement } of cascadeOf(doc, under, preset).values()) {
    if (hasSegmentRef(node, id)) return placement;
  }
  throw new BadVerbArgs(
    `${stagedPathOf(doc, under, preset).join(".")} holds no placement "${id}" — the bar you clicked is stale (it reloads on the next render), or the action names a placement the layout never held`,
  );
}

// The path a preset's layout is authored at: the fragment it stages (the
// file's, or the bundled one's place in the file), else the config's own
// `root` — the same fact presetRoot's reported path projects.
function stagedPathOf(doc: Node, under: DslConfig, preset: string): ConfigPath {
  return presetLayer(doc, under, preset)?.path ?? ["root"];
}

function resetPathOf(
  doc: Node,
  under: DslConfig,
  target: PersistTarget,
): ConfigPath {
  return target.scope === "preset-root"
    ? stagedPathOf(doc, under, target.preset)
    : persistPath(target);
}

// [LAW:dataflow-not-control-flow] Always runs; identity when the file already
// authors the unit (the placement resolved it to null).
function ensureAuthored(text: string, { unit }: Placement): string {
  return unit === null
    ? text
    : setValue(text, unit.path, json5Text(unit.value), JSON5_DIALECT);
}

function requireTarget(key: string): PersistTarget {
  const target = parsePersistTarget(key);
  if (target === null) {
    throw new Error(`"${key}" is not a valid persist target`);
  }
  return target;
}

function requireValueTarget(key: string): ValueTarget {
  const target = requireTarget(key);
  if (target.scope === "preset-root") {
    throw new Error(`"${key}" names a layout, not a value`);
  }
  return target;
}

// ─── Tracked edits ───────────────────────────────────────────────────────────

// [LAW:locality-or-seam] Where a tracked write reads its file and reports
// what it wrote: the click's journal (src/renderer/settings-history.ts), which
// turns the click into one undoable step and its write into the change its
// turn returns. A click reads a file as its own writes left it. This module
// writes no file and keeps no history.
export interface EditStore {
  readonly read: (file: string) => LayerContent;
  readonly record: (file: string, before: string | null, after: string) => void;
}

// [LAW:one-source-of-truth] The layer a click writes, as the snapshot the
// host handed in for its session's origin holds it: the chain around it, and
// the plugins, strays and checkout a write is proved over.
export interface WriteLayer extends Layer {
  readonly snapshot: ConfigSnapshot;
  // The user's home, which a `~` in a listed or data path expands to.
  readonly home: string;
}

// [LAW:no-silent-failure] The layer `role` names in `snapshot`'s chain, or
// the click's refusal naming why it names none: a click never writes
// somewhere else.
export function writeLayerOf(
  snapshot: ConfigSnapshot,
  role: LayerRole,
  isolatedFile: string | null,
  home: string,
): WriteLayer {
  const layer = layerForRole(snapshot.chain, role);
  if (layer === undefined)
    throw new BadVerbArgs(
      `the ${role} layer is not writable: ${
        isolatedFile !== null
          ? `${isolatedFile} is the session's only config layer (--config-only), so there is no ${role} layer to write`
          : `the ${role} layer is the project's, and this session has no approved project`
      }`,
    );
  if (!writable(layer.content))
    throw new BadVerbArgs(
      `the ${role} layer is not writable: ${layer.path} could not be read (${layer.content.error}), and a click does not write over a file it could not read`,
    );
  return { ...layer, snapshot, home };
}

// [LAW:one-source-of-truth] A write as its click sees it: each neighbouring
// layer read through the click, so a file the same click already changed or
// created reads as the click left it, and one it holds no text for is no
// layer. A click writes several files (a `do` across layers, an undo step), and
// each write is proved against the chain the click leaves, never the disk's.
// [LAW:effects-at-boundaries] Each held text keeps the definitions discovery
// read for its layer, so the loader proves a write from what discovery handed
// in, opening no file; a text listing one discovery did not read is refused
// by the loader, naming it.
interface Seen extends WriteLayer {
  readonly below: readonly HeldLayer[];
  readonly above: readonly HeldLayer[];
  // [LAW:one-source-of-truth] The chain as the click found it, loaded once
  // when first asked: what the written file inherits, and the side of the
  // write rule the click is judged against.
  readonly before: () => LoadedChain;
}
// A neighbour of the written file as it is now, read or not: a file the
// loader cannot read is one it leaves out, and the write rule judges.
type HeldLayer = Layer;

function seenBy(layer: WriteLayer, read: (file: string) => LayerContent): Seen {
  const held = (layers: readonly Layer[]): HeldLayer[] =>
    layers.flatMap((l) => {
      const content = read(l.path);
      return content.kind === "absent" ? [] : [{ ...l, content }];
    });
  const { chain } = layer.snapshot;
  const own = read(layer.path);
  let before: LoadedChain | undefined;
  const seen: Seen = {
    ...layer,
    below: held(chain.filter((l) => layerRank(l.role) < layerRank(layer.role))),
    above: held(chain.filter((l) => layerRank(l.role) > layerRank(layer.role))),
    before: () => (before ??= chainOver(seen, own)),
  };
  return seen;
}

function heldLayer(layer: Layer, content: LayerContent): HeldLayer {
  return {
    role: layer.role,
    path: layer.path,
    content,
    listed: layer.listed,
  };
}

// The snapshot of a chain of layers over the click's origin.
function heldSnapshot(into: Seen, layers: readonly Layer[]): ConfigSnapshot {
  return { ...into.snapshot, chain: layers };
}

// [LAW:one-source-of-truth] Every tracked write lands here, once, as the
// click's record of it.
// [LAW:single-enforcer] THE gate on what a click may write: text the loader
// accepts, proved by the loader itself — over the whole chain the file is
// the bottom of — and what else the click promised, both before the file
// changes. A write that would not load (a copied group declared twice, a
// preset an action still targets, a segment a project layer places removed)
// or would break its promise is refused naming why, and the file — and
// everything the verb does after its write — stays as it was. Returns the bar
// the promise says the click is judged by once it lands.
function commit<Bar>(
  store: EditStore,
  into: Seen,
  before: string | null,
  after: string,
  promise: ClickPromise<Bar>,
): Bar {
  const will = chainOver(into, contentOfText(after));
  // [LAW:one-source-of-truth] Every refusal judges against the one load of
  // the chain before the click.
  const was: Was = into.before;
  refuseBreaking(into, was, will);
  refuseNewDrops(was, will);
  const bar = promise(into, was, will, after);
  store.record(into.path, before, after);
  return bar;
}

// The chain the file before a click loads to, loaded when first asked.
type Was = () => LoadedChain;

// [LAW:one-type-per-behavior] What a click promises beside the file loading,
// as a value its verb hands the one gate: it refuses a write that would break
// the promise, and returns the bar the click is judged by once it lands.
type ClickPromise<Bar> = (
  into: Seen,
  was: Was,
  will: LoadedChain,
  after: string,
) => Bar;

// A value or layout click promises the bar changes: a write a layer above
// hides would change the file and not the bar, so it is refused, naming the
// layer that holds it.
// [LAW:types-are-the-program] The chain a write sees is the session's whole
// one, which no view cuts.
const barChanges: ClickPromise<WholeBar> = (into, was, will) => {
  refuseHidden(into, was, will);
  return wholeBar(will.config);
};

// A reset promises only that the written layer stops holding what it held,
// which no layer above can hide.
const layerLetsGo: ClickPromise<WholeBar> = (_into, _was, will) =>
  wholeBar(will.config);

// A save promises the bar it was drawn on holds the picks once it lands: what
// that bar still draws differently from them (`unsettled`, judged by the save's
// verb) is refused, naming them. Drawn at the level it writes, the bar holds
// every pick whatever a level above sets, since the view leaves that level
// out. Returns the bar drawn, which the save releases the picks by.
const drawnHolds =
  (
    at: ViewLevel,
    unsettled: (bar: DslConfig) => readonly string[],
  ): ClickPromise<DslConfig> =>
  (into, _was, _will, after) => {
    const bar = barOver(into, after, at);
    const left = unsettled(bar);
    if (left.length > 0)
      throw new BadVerbArgs(
        `refused: after saving to the ${into.role} level, the bar drawn at ${levelName(at)} would still differ from your picks on ${left.join(", ")} — choose the ${into.role} level to see what that save draws, or save to the level that sets them`,
      );
    return bar;
  };

function refuseHidden(into: Seen, was: Was, will: LoadedChain): void {
  // [LAW:dataflow-not-control-flow] exception: with no layer above, the bar's
  // top is the written layer's own, so every path the write changes is a path
  // the bar draws and hiddenBy answers empty whatever the prior chain was.
  // The prior file's load is the click's second whole-chain load, so a write
  // to the top layer does not pay it.
  if (into.above.length === 0) return;
  const hidden = hiddenBy(into, was(), will);
  if (hidden.length > 0) {
    throw new BadVerbArgs(
      `refused: ${into.above.map((l) => l.path).join(", ")} sets ${hidden.join(", ")} over ${into.path}, so this click would change nothing on the bar — write it to that layer instead`,
    );
  }
}

// [LAW:no-silent-failure] A structural read finds only what the written layer and the
// layers beneath it declare; what it misses may be a layer above's, which a
// write to that layer edits — the refusal says so rather than calling the bar
// stale.
function writtenOnly<T>(into: Seen, read: () => T): T {
  try {
    return read();
  } catch (e) {
    if (!(e instanceof BadVerbArgs) || into.above.length === 0) throw e;
    throw new BadVerbArgs(
      `${e.message} — or it is declared by ${into.above.map((l) => l.path).join(", ")}, above it: write to that layer instead`,
    );
  }
}

// What the written layer's change would say that the chain above it would not draw.
// [LAW:types-are-the-program] A written layer the bar leaves out now drew
// nothing a click could hide, so a click that repairs it hides nothing.
function hiddenBy(into: Seen, was: LoadedChain, will: LoadedChain): string[] {
  if (leftOut(was, into.path)) return [];
  const drawn = new Set(changedPaths(topConfig(was), topConfig(will)));
  return changedPaths(
    writtenConfig(into, was),
    writtenConfig(into, will),
  ).filter((p) => !drawn.has(p));
}

// What the written file inherits: the merge of the files beneath it that the
// chain before the click takes, which each of its by-name reads looks
// through when the file itself is silent. A file beneath that the bar leaves
// out holds nothing the bar draws, so a read never finds a name in it.
function inheritedOf(into: Seen): DslConfig {
  const before = into.before();
  const beneath = new Set(into.below.map((l) => l.path));
  return (
    before.layers.filter((l) => beneath.has(l.path)).at(-1)?.config ??
    before.base
  );
}

// The chain the written layer's text — or its absence — loads to, between
// the layers the click holds, exactly as discovery orders it: an existing
// file is a layer whatever it holds. The written text keeps the definitions
// discovery read for its layer, so a `plugins` entry discovery did not read
// for it refuses the write, naming the entry, until discovery has read it.
// [LAW:types-are-the-program] The written file as a chain holds it: its text,
// absent, or unreadable, as its neighbours are.
function chainOver(into: Seen, content: LayerContent): LoadedChain {
  return loadLayers(into, layersOver(into, content));
}

function layersOver(into: Seen, content: LayerContent): readonly HeldLayer[] {
  return [...into.below, heldLayer(into, content), ...into.above];
}

// A write's load proves its text; the advisories it would collect are the
// bar's own load's to show, which reads the same files.
function loadLayers(into: Seen, layers: readonly Layer[]): LoadedChain {
  return loadForWrite(heldSnapshot(into, layers), into.home);
}

// The chain merged up to the written layer: each loaded layer is merged over
// the ones under it, and those are the same on both sides of a write, so a
// difference between two of these is the written layer's alone.
function writtenConfig(into: Seen, chain: LoadedChain): DslConfig {
  const upTo = new Set([...into.below.map((l) => l.path), into.path]);
  return (
    chain.layers.filter((l) => upTo.has(l.path)).at(-1)?.config ?? chain.base
  );
}

// An absent written layer reads as the chain's base — installed plugins included —
// never the bare bundled default, or an installed plugin's names would read
// as a change the written layer's write is hidden behind.
function topConfig(chain: LoadedChain): DslConfig {
  return chain.layers.at(-1)?.config ?? chain.base;
}

// [LAW:dataflow-not-control-flow] The dotted paths at which two configs
// differ, down to the first level where one side is not a plain object —
// one walk over the data, total over any pair.
function changedPaths(a: unknown, b: unknown, at = ""): string[] {
  // [LAW:one-source-of-truth] Adding an object introduces its leaves. A
  // higher file that already holds a sibling still exposes those same paths.
  if (a === undefined && isPlainObject(b) && Object.keys(b).length)
    return changedPaths({}, b, at);
  if (b === undefined && isPlainObject(a) && Object.keys(a).length)
    return changedPaths(a, {}, at);
  if (!isPlainObject(a) || !isPlainObject(b)) {
    return JSON.stringify(a) === JSON.stringify(b) ? [] : [at];
  }
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) =>
    changedPaths(a[k], b[k], at === "" ? k : `${at}.${k}`),
  );
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// [LAW:single-enforcer] The gate a text no verb loaded passes before a click
// writes it (a history step's, between the files as the step leaves them):
// the gate every write passes.
export function proveLoads(
  layer: WriteLayer,
  text: string | null,
  read: (file: string) => LayerContent,
): DslConfig {
  const into = seenBy(layer, read);
  const will = chainOver(into, contentOfText(text));
  refuseBreaking(into, into.before, will);
  // [LAW:one-source-of-truth] The bar the chain draws once `text` lands, its
  // edit chrome included: what a pick the click leaves is proved against.
  return will.config;
}

// Whether the load left `file` out.
const leftOut = (chain: LoadedChain, file: string): boolean =>
  chain.broken.some((b) => b.file === file);

// [LAW:single-enforcer] A write the loader says breaks a file is refused by
// the one write rule (write-rule.ts), before the file changes.
function refuseBreaking(into: Seen, was: Was, will: LoadedChain): void {
  const refusal = writeRefusal(was(), will, new Set([into.path]));
  if (refusal !== null) throw new BadVerbArgs(refusal);
}

// [LAW:no-silent-failure] The bar draws past a placement of a segment nothing
// declares, but a click never writes one: a write whose result drops a
// placement the file before it did not is refused with the loader's own
// diagnosis. A drop the file already held is the author's, and refusing every
// click over it would lock the bar's own controls. A file the bar leaves out
// now drew nothing, so its drops after a click that repairs it are its
// author's too.
function refuseNewDrops(was: Was, will: LoadedChain): void {
  const prior = was();
  const issuesOf = (chain: LoadedChain) =>
    chain.dropped.flatMap((e) =>
      e.issues.map((issue) => ({ file: e.file, issue })),
    );
  const held = new Set(
    [
      ...issuesOf(prior),
      ...issuesOf(will).filter(({ file }) => leftOut(prior, file)),
    ].map(({ file, issue }) => `${file}\0${issue.message}`),
  );
  const added = issuesOf(will).filter(
    ({ file, issue }) => !held.has(`${file}\0${issue.message}`),
  );
  if (added.length > 0) {
    throw new BadVerbArgs(
      `refused: this click would leave a placement of a segment nothing declares — ${added.map(({ file, issue }) => new ConfigError(file, [issue]).message).join("\n")}`,
    );
  }
}

/**
 * What the file declares at a value target. A string, a null, a list, an
 * object and a fraction are each declared (`other`, with the text as written),
 * so a reader that steps an integer can tell them from nothing. A string is
 * `text`, the name a ring starts from, and its `source` is as written.
 */
export type Declared =
  | { readonly kind: "none" }
  | { readonly kind: "integer"; readonly value: number }
  | { readonly kind: "text"; readonly value: string; readonly source: string }
  | { readonly kind: "other"; readonly source: string };

export function readDeclared(
  file: string,
  before: string | null,
  key: string,
): Declared {
  const target = requireValueTarget(key);
  const { text, doc } = editedText(file, before);
  const node = nodeAt(doc, persistPath(target));
  if (node === undefined) return { kind: "none" };
  const source = textOf(text, node);
  if (node.kind === "number" && Number.isInteger(node.value))
    return { kind: "integer", value: node.value };
  return node.kind === "string"
    ? { kind: "text", value: node.value, source }
    : { kind: "other", source };
}

/**
 * `persist`'s write: the value each key names, as ONE tracked write, which
 * promises the bar changes.
 */
export function writeValues(
  store: EditStore,
  layer: WriteLayer,
  pairs: ReadonlyArray<readonly [key: string, raw: string]>,
): void {
  writeSettings(store, layer, pairs, [], barChanges);
}

// One placement's setting as a save writes it: the value, the address it is
// held at, and where the bar it was judged on places it — the layout `preset`
// renders, from the node the level `arrangedAt` arranged.
export interface PlacementValue extends PlacementAddress {
  readonly setting: string;
  readonly value: SettingValue;
  // Every preset that places the address with another value, and the level
  // that arranged the node it places it on.
  readonly places: ReadonlyArray<{
    readonly preset: string;
    readonly arrangedAt: LayerRole | null;
  }>;
}

/**
 * `save`'s write: every value key and every placement setting, as ONE tracked
 * write, which promises the bar drawn at `at` holds them. Returns that bar
 * once it does.
 */
export function writeDrafts(
  store: EditStore,
  layer: WriteLayer,
  pairs: ReadonlyArray<readonly [key: string, raw: string]>,
  placements: readonly PlacementValue[],
  at: ViewLevel,
  unsettled: (bar: DslConfig) => readonly string[],
): DslConfig {
  return writeSettings(
    store,
    layer,
    pairs,
    placements,
    drawnHolds(at, unsettled),
  );
}

/**
 * The bar drawn at `at` as the files stand when a click writes `layer`: what
 * a save drawn there judges the session's picks against.
 */
export function barAt(
  store: EditStore,
  layer: WriteLayer,
  at: ViewLevel,
): ValidatedConfig {
  const into = seenBy(layer, (file) => store.read(file));
  return barOver(into, requireLayerText(into.path, store.read(into.path)), at);
}

// [LAW:one-source-of-truth] The chain the click holds, cut at `at` by the
// view's own cut and loaded: the bar the view of that level draws.
function barOver(
  into: Seen,
  text: string | null,
  at: ViewLevel,
): ValidatedConfig {
  return loadLayers(into, chainAt(layersOver(into, contentOfText(text)), at))
    .config;
}

const levelName = (at: ViewLevel): string =>
  at === "every" ? "every level" : `the ${at} level`;

// [LAW:one-type-per-behavior] The one writer of settings: every value and
// placement laid into the written file's text, each where the files up to it
// resolve it, and the splices folded in memory so the file is written once
// and a reload never reads a half-saved file. What the click promises is the
// value its verb hands in.
function writeSettings<Bar>(
  store: EditStore,
  layer: WriteLayer,
  pairs: ReadonlyArray<readonly [key: string, raw: string]>,
  placements: readonly PlacementValue[],
  promise: ClickPromise<Bar>,
): Bar {
  const into = seenBy(layer, (file) => store.read(file));
  const before = requireLayerText(into.path, store.read(into.path));
  const { text } = editedText(into.path, before);
  const under = inheritedOf(into);
  const valued = pairs.reduce(
    (text, [key, raw]) =>
      setValue(
        text,
        valuePathOf(parseDocument(text), under, requireValueTarget(key)),
        persistValueText(key, raw),
        JSON5_DIALECT,
      ),
    text,
  );
  const after = placements.reduce(
    (text, placement) => landed(text, under, into, placement),
    valued,
  );
  return commit(store, into, before, after, promise);
}

// [LAW:one-source-of-truth] One address's value in the written file, in one
// form decided once for the address: on the nodes, when this file arranged
// every node the value must reach, so the layout it wrote carries it; by
// address otherwise, which reaches every preset placing it at this level. The
// other form is cleared, so the file never holds one setting both ways.
function landed(
  text: string,
  under: DslConfig,
  into: Seen,
  placement: PlacementValue,
): string {
  const ours = placement.places.filter((p) => p.arrangedAt === into.role);
  return ours.length === placement.places.length
    ? ours.reduce(
        (text, { preset }) =>
          onNode(text, under, into.path, preset, placement, inPlace),
        deleteValue(text, addressPath(placement)),
      )
    : ours.reduce(
        (text, { preset }) =>
          offNode(text, under, into.path, preset, placement),
        byAddress(text, placement),
      );
}

// A placement setting written by address, which ranks at the file's level
// over every layout placing that address.
function byAddress(text: string, placement: PlacementValue): string {
  return setValue(
    text,
    addressPath(placement),
    json5Text(placement.value),
    JSON5_DIALECT,
  );
}

const addressPath = ({
  id,
  segment,
  setting,
}: Pick<PlacementValue, "id" | "segment" | "setting">): ConfigPath => [
  "placements",
  id,
  segment,
  setting,
];

// A save leaves the row where the file authored it.
const inPlace = (text: string): string => text;

// A placement setting written on its node in the row of `preset`'s layout
// that holds it. `own` runs first and decides which layer that row is in: a
// save leaves it where the file authored it; save-as-preset moves it into
// the new preset (ownRow).
// [LAW:no-silent-failure] A placement no row of the file's own holds is the
// stale click's loud error, never a value written somewhere plausible.
function onNode(
  text: string,
  under: DslConfig,
  file: string,
  preset: string,
  { id, setting, value }: Pick<PlacementValue, "id" | "setting" | "value">,
  own: (text: string, under: DslConfig, preset: string, id: string) => string,
): string {
  const acc = own(text, under, preset, id);
  const placement = layoutPlacementOf(parseDocument(acc), under, preset, id);
  // [LAW:no-silent-failure] Two refusals, each saying its own cause.
  if (placement.unit !== null)
    throw new BadVerbArgs(
      `placement "${id}" in ${file} sits in ${placement.path.join(".")}, a row another file supplies, so a value written there would land in that file's row`,
    );
  const set = setPlacementSetting(
    acc,
    placement.path,
    id,
    setting,
    json5Text(value),
  );
  if (set === null)
    throw new BadVerbArgs(
      `${placement.path.join(".")} in ${file} has no placement "${id}" — the bar you clicked is stale (it reloads on the next render)`,
    );
  return set;
}

// A placement setting cleared from its node in the row of `preset`'s layout,
// where the value now lives by address.
function offNode(
  text: string,
  under: DslConfig,
  file: string,
  preset: string,
  { id, setting }: Pick<PlacementValue, "id" | "setting">,
): string {
  const placement = layoutPlacementOf(parseDocument(text), under, preset, id);
  const cleared =
    placement.unit === null
      ? clearPlacementSetting(text, placement.path, id, setting)
      : null;
  if (cleared === null)
    throw new BadVerbArgs(
      `${placement.path.join(".")} in ${file} has no placement "${id}" of its own — the bar you clicked is stale (it reloads on the next render)`,
    );
  return cleared;
}

// The row holding `id` in `preset`'s layout, copied into the preset's OWN root
// when a layer other presets share supplies it — the file's `root` or an
// inherited row — so a value written into it is this preset's alone. A named
// row lands at `rows.<row>`, the unit the by-name cascade replaces; a whole
// tree replaces the preset's root outright.
// [LAW:no-silent-failure] A tree under a preset that already stages its own
// rows cannot be copied without discarding them: refused, never clobbered.
function ownRow(
  text: string,
  under: DslConfig,
  preset: string,
  id: string,
): string {
  const doc = parseDocument(text);
  const own: ConfigPath = ["presets", preset, "root"];
  for (const [row, { path, unit, node }] of cascadeOf(doc, under, preset)) {
    if (!hasSegmentRef(node, id)) continue;
    if (own.every((key, i) => path[i] === key)) return text;
    const rowText =
      unit === null ? movableTextOf(text, node) : json5Text(unit.value);
    if (row !== TREE_BLOCK) {
      return setValue(text, [...own, "rows", row], rowText, JSON5_DIALECT);
    }
    if (presetLayer(doc, under, preset) !== null) {
      throw new BadVerbArgs(
        `cannot give preset "${preset}" its own copy of ${path.join(".")}: it already stages rows of its own over that tree`,
      );
    }
    return setValue(text, own, rowText, JSON5_DIALECT);
  }
  return text;
}

// [LAW:one-source-of-truth] A preset this file authored is declared by its
// name alone — `presets.mine: {}` still offers `mine` — so a reset that empties
// it keeps the name; under a name the file inherits the entry is a delta, and
// an empty one prunes so the name tracks the inherited preset again.
function deleteAtPath(
  text: string,
  under: DslConfig,
  path: ConfigPath,
): string {
  const ownPreset =
    path[0] === "presets" &&
    path.length > 2 &&
    under.presets[path[1]!] === undefined;
  return deleteValue(text, path, ownPreset ? 2 : 0);
}

/**
 * `reset`'s write: delete the path each key names, as ONE tracked write, so
 * the next reload falls back to the bundled default (or, for a preset root,
 * the config's own root). Paths the file never authored change nothing, and a
 * reset that changes nothing records nothing.
 */
export function deleteValues(
  store: EditStore,
  layer: WriteLayer,
  keys: readonly string[],
): void {
  const into = seenBy(layer, (file) => store.read(file));
  const targets = keys.map(requireTarget);
  const before = requireLayerText(into.path, store.read(into.path));
  const { text } = editedText(into.path, before);
  const under = inheritedOf(into);
  const after = targets.reduce(
    (text, target) =>
      deleteAtPath(
        text,
        under,
        resetPathOf(parseDocument(text), under, target),
      ),
    text,
  );
  if (after === text) return;
  commit(store, into, before, after, layerLetsGo);
}

const SAVED_PRESET_PREFIX = "custom-";
const MINTED_NAME = new RegExp(`${SAVED_PRESET_PREFIX}\\d+`, "g");

function presetKeys(doc: Node): string[] {
  const declared = nodeAt(doc, ["presets"]);
  return declared?.kind === "object" ? declared.entries.map((e) => e.key) : [];
}

// [LAW:single-enforcer] The name a saved preset takes: the first `custom-N`
// no preset the chain will declare already holds — every one the file
// inherits, the file's own read from the very text the write lands in, and
// every layer's above it (a name another layer holds would merge the copy
// into its preset).
function freePresetName(doc: Node, under: DslConfig, into: Seen): string {
  const taken = new Set([
    ...Object.keys(under.presets),
    ...presetKeys(doc),
    // [LAW:single-enforcer] Every name a neighbour could declare, read off
    // its text whether or not it loads: a minted name is never one a file
    // holds, so fixing a broken file never merges two presets.
    ...[...into.below, ...into.above].flatMap((l) => {
      if (l.content.kind !== "text")
        throw new BadVerbArgs(`refused: ${unreadNeighbourWithholds(l.path)}`);
      return [...l.content.text.matchAll(MINTED_NAME)].map(([name]) => name);
    }),
  ]);
  // One more candidate than there are names, so one is always free.
  return Array.from(
    { length: taken.size + 1 },
    (_, i) => `${SAVED_PRESET_PREFIX}${i + 1}`,
  ).find((candidate) => !taken.has(candidate))!;
}

// Preserve the authored spelling of a copied fragment. A readable layer may
// have duplicate keys outside it that the span editor refuses to address.
function authoredRootText(
  source: string,
  name: string,
  root: RootFragment,
): string {
  try {
    return movableTextOf(
      source,
      nodeAt(parseDocument(source), ["presets", name, "root"])!,
    );
  } catch (error) {
    if (!(error instanceof Json5EditError)) throw error;
    return json5Text(authoredFragment(root));
  }
}

// [LAW:one-source-of-truth] Copy the source fragment when it renders the
// same tree at the destination. If it inherits rows a higher layer supplies,
// capture its complete layout through the same projection the renderer uses.
function copiedRoot(
  chain: LoadedChain,
  into: Seen,
  name: string,
): string | undefined {
  const visible = topConfig(chain);
  const root = visible.presets[name]?.root;
  if (into.above.length && (root === undefined || isRowsFragment(root))) {
    const shown = presetRoot(visible, name).node;
    const copied = presetRoot(
      { root: writtenConfig(into, chain).root, presets: visible.presets },
      name,
    ).node;
    // Compared as authored: which level arranged a node is no part of the
    // tree it renders.
    const spelled = json5Text(authoredLayout(shown));
    if (spelled !== json5Text(authoredLayout(copied))) return spelled;
  }
  if (root === undefined || !restages(root)) return undefined;
  const layer = chain.layers.findLast(
    (file) => file.raw.presets?.[name]?.root !== undefined,
  );
  return layer === undefined
    ? json5Text(authoredFragment(root))
    : authoredRootText(layer.source, name, root);
}

/**
 * Save as preset: declare `presets.<name>` as ONE tracked write and return the
 * name and the config the written file loads as. The new preset carries the
 * source layout and fixed looks visible across the config chain, with session
 * picks over its globals and each placement draft in its own row. It can
 * continue to inherit a shared root that renders the same tree at the target.
 */
export function writePreset(
  store: EditStore,
  layer: WriteLayer,
  from: string,
  globals: Globals,
  picks: ReadonlyArray<readonly [field: keyof Globals, raw: string]>,
  placements: ReadonlyArray<Pick<PlacementValue, "id" | "setting" | "value">>,
): { readonly name: string; readonly config: WholeBar } {
  const into = seenBy(layer, (file) => store.read(file));
  const before = requireLayerText(into.path, store.read(into.path));
  const { text, doc } = editedText(into.path, before);
  const under = inheritedOf(into);
  const name = freePresetName(doc, under, into);
  const own: ConfigPath = ["presets", name];
  // [LAW:one-source-of-truth] A copy reads its layout and permanent cells
  // from the same visible chain. The write target decides only their address.
  const source = chainOver(into, contentOfText(before));
  const visible = topConfig(source);
  const preset = visible.presets[from];
  requireDeclared(doc, ["presets", from], preset, `presets.${from}.root`);
  const rootText = copiedRoot(source, into, from);
  const copied: ReadonlyArray<readonly [ConfigPath, string]> = [
    ...(rootText === undefined ? [] : [[[...own, "root"], rootText] as const]),
    ...(Object.keys(globals).length === 0
      ? []
      : [[[...own, "globals"], json5Text(globals)] as const]),
  ];
  const pinned = picks.map(([field, raw]) => {
    const key = presetGlobalsKey(name, field);
    return [
      valuePathOf(doc, under, requireValueTarget(key)),
      persistValueText(key, raw),
    ] as const;
  });
  const after = [...copied, ...pinned].reduce(
    (text, [at, value]) => setValue(text, at, value, JSON5_DIALECT),
    setValue(text, own, "{}", JSON5_DIALECT),
  );
  // The placements the session configured, each in a row the new preset
  // owns — never in a layer the preset it was copied from renders too.
  const placed = writtenOnly(into, () =>
    placements.reduce(
      (text, placement) =>
        onNode(text, under, into.path, name, placement, ownRow),
      after,
    ),
  );
  return { name, config: commit(store, into, before, placed, barChanges) };
}

/**
 * A theme's default look, as ONE tracked write: `themeDefaults.<theme>` set
 * whole to `look`, so the entry says exactly the look the click saw. Every
 * field is written, a field equal to the floor included: the entry is the
 * default someone chose for that theme, and a floor that moves later must not
 * move it. The values are names as the session spells them; the commit's
 * load is what proves they are a theme default the loader accepts.
 */
export function writeThemeDefault(
  store: EditStore,
  layer: WriteLayer,
  theme: string,
  look: Readonly<Record<ThemeDefaultField, string>>,
): WholeBar {
  const into = seenBy(layer, (file) => store.read(file));
  const before = requireLayerText(into.path, store.read(into.path));
  const after = setValue(
    editedText(into.path, before).text,
    ["themeDefaults", theme],
    json5Text(look),
    JSON5_DIALECT,
  );
  return commit(store, into, before, after, barChanges);
}

/**
 * Delete a preset the file authors, as ONE tracked write — and the file's
 * `globals.preset` with it when that names it, since a default naming no
 * declared preset fails the load. Never a preset the file inherits: its
 * entry there is a delta the inherited preset survives, which `reset` owns.
 * Never a name the file does not declare: the stale click. What else the file
 * says about the preset (an action targeting it) is commit's to refuse.
 */
export function deletePreset(
  store: EditStore,
  layer: WriteLayer,
  name: string,
): void {
  const into = seenBy(layer, (file) => store.read(file));
  const under = inheritedOf(into);
  if (under.presets[name] !== undefined) {
    throw new BadVerbArgs(
      `cannot delete preset "${name}": a layer beneath ${into.path} declares it — reset its settings instead`,
    );
  }
  const own: ConfigPath = ["presets", name];
  const before = requireLayerText(into.path, store.read(into.path));
  const { text, doc } = editedText(into.path, before);
  if (nodeAt(doc, own) === undefined) {
    throw new BadVerbArgs(
      `cannot delete preset "${name}": ${into.path} declares no ${own.join(".")} — the bar you clicked is stale; it reloads on the next render`,
    );
  }
  const selected = nodeAt(doc, ["globals", "preset"]);
  const paths: readonly ConfigPath[] = [
    own,
    ...(selected?.kind === "string" && selected.value === name
      ? [["globals", "preset"] satisfies ConfigPath]
      : []),
  ];
  commit(
    store,
    into,
    before,
    paths.reduce((text, at) => deleteAtPath(text, under, at), text),
    layerLetsGo,
  );
}

/**
 * A structural edit to the layout a preset-root key names, applied to the ROW
 * of the cascade that holds the segment (the op's target, or the anchor it
 * inserts beside), in the authored (A-grammar) text so its comments survive.
 * [LAW:no-silent-failure] A target/anchor no row holds is a loud error — the
 * click came from a bar rendered before the row changed.
 */
export function applyLayoutOp(
  store: EditStore,
  layer: WriteLayer,
  key: string,
  op: LayoutOp,
  suffix: () => string,
): NewPlacement | null {
  const into = seenBy(layer, (file) => store.read(file));
  const target = requireTarget(key);
  if (target.scope !== "preset-root") {
    throw new Error(`"${key}" is not a "presets.<name>.root" target`);
  }
  const before = requireLayerText(into.path, store.read(into.path));
  const { text, doc } = editedText(into.path, before);
  const subject = op.op === "remove" ? op.target : op.anchor;
  const under = inheritedOf(into);
  const placement = writtenOnly(into, () =>
    layoutPlacementOf(doc, under, target.preset, subject),
  );
  const authored = ensureAuthored(text, placement);
  const { after, placed } = spliceOp(
    authored,
    placement.path,
    op,
    suffix,
    () => {
      // [LAW:no-ambient-temporal-coupling] Minted over the text this click
      // splices, never a cached render of it: a hand edit, or a click an
      // instant earlier, is in the text before any watcher reloads it.
      const config = chainOver(into, contentOfText(authored)).config;
      return presetNames(config.presets).map(
        (preset) => presetRoot(config, preset).node,
      );
    },
  );
  if (after === null) {
    throw new BadVerbArgs(
      `${placement.path.join(".")} in ${into.path} has no placement "${subject}" — the bar you clicked is stale (it reloads on the next render), or the action names a placement the layout never held`,
    );
  }
  commit(store, into, before, after, barChanges);
  return placed;
}

// [LAW:dataflow-not-control-flow] One splice per op arm, total over LayoutOp:
// a removal places nothing; an insertion places the segment under the fresh
// id `mintPlacement` mints, free in every tree it reaches.
function spliceOp(
  text: string,
  path: ConfigPath,
  op: LayoutOp,
  suffix: () => string,
  rendered: () => readonly LayoutNode[],
): { readonly after: string | null; readonly placed: NewPlacement | null } {
  switch (op.op) {
    case "remove":
      return { after: removeSegmentRef(text, path, op.target), placed: null };
    case "insert": {
      const placed = mintPlacement(op.segment, op.anchor, rendered(), suffix);
      return {
        after: insertSegmentRef(text, path, placed, op.anchor, op.relation),
        placed,
      };
    }
  }
}
