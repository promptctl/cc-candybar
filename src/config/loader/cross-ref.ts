import { layoutComponent } from "../../click/wire-value.js";
// [LAW:single-enforcer] All cross-reference resolution on the MERGED config:
// layout nodes name declared segments, every template-bearing field references
// only existing variables/actions, and depends_on points at declared variables.
// Runs after merge so a user surface can reference default-provided
// segments/actions. This file changes when the visibility/scoping rules between
// config parts change.

import {
  describeSettingDomain,
  hasCacheField,
  variableTemplates,
  inSettingDomain,
  rangeOf,
  settingOrderProblems,
  settingBeneath,
  settingsOf,
  type SettingOrderProblem,
  type SettingValue,
  type SettingDecl,
  placementId,
  placementIds,
  walkNodes,
  AXIS_OF,
  bodyPath,
  childPath,
  walkNodePaths,
  type DslConfig,
  type LayoutNode,
  type RawDslConfig,
  type RootFragment,
  type SegmentDecl,
  type SegmentNode,
  type VariableDecl,
} from "../dsl-types.js";
import {
  actionBindsTemplateValue,
  bindsTemplateValue,
  type ActionDecl,
} from "../action.js";
import {
  knownOptionDomainNames,
  perConfigDomainsFor,
  unknownOptionDomain,
  resolveOptionDomain,
  type ResolvedDomain,
} from "../option-domain.js";
import { configOptionDomains } from "../edit-chrome.js";
import { listGlobalsFieldNames, removedGlobalPointer } from "./globals.js";
import { optionDomainOf } from "../globals-fields.js";
import { CONFIG_ONLY_KEYS, SETTINGS } from "../setting-projections.js";
import { describeControlDomain } from "../setting-control.js";
import {
  memberDomainOf,
  settingTable,
  type SettingRow,
} from "../setting-table.js";
import {
  EXPRESSION_SLOTS,
  isExpression,
  isStyleEraEndcaps,
  retiredThemeNote,
  oneOf,
} from "../../themes/policy.js";
import { SLOT_PATHS, slotAt } from "../payload-inputs.js";
import { endcapsNameMessage } from "./styles.js";
import {
  holdsInteger,
  parsePersistTarget,
  persistedValueIssue,
  persistPath,
} from "./persist-target.js";
import { presetNames, presetRoot } from "../presets.js";
import {
  fragmentNode,
  fragmentNodePaths,
  isRowsFragment,
  rootNode,
} from "../root.js";
import {
  anchorUnderGate,
  countAnchors,
  isSettingsAnchor,
  SETTINGS_ANCHOR,
} from "../settings-menu.js";
import { findKeyLine } from "./diagnostics.js";
import { RENAMED_SEGMENTS, renamedHint } from "./renamed-segments.js";
import {
  otherScopeHint,
  ownedBy,
  pluginNs,
  type SegmentPresence,
} from "./plugin-scope.js";
import {
  retiredReadHint,
  retiredVariableMessage,
} from "./retired-variables.js";
import { SYNTAX_ENGINE } from "./syntax-engine.js";
import { reportable } from "./unplaced.js";
import { type ValidateCtx } from "./validate-core.js";
import { authoredRules, instantReadOf, projectionsOf } from "./projections.js";
import {
  declaredVariables,
  templateActionRefs,
  templateReads,
  refResolves,
  templateScopeOf,
  type TemplateScope,
} from "./refs.js";
import { payloadPathOf, valueReadsOf, type ValueRead } from "./value-reads.js";
import { SEGMENT_TEMPLATE_FIELDS } from "./plugins.js";

// Where a distribution nothing reads sits: on a container nested inside a
// row, on a bar vertical container whose rows stack further in, or on a body's
// vertical container.
type UnreadDistribution = "nested" | "bar" | "band";
// What each distribution nothing reads says, at the node it was found on.
const UNREAD_DISTRIBUTION: Record<
  UnreadDistribution,
  (nodePath: string) => string
> = {
  nested: (nodePath) =>
    `${nodePath} sets "distribution" on a container inside a row — the row's own container places every cell along it, through any { h } or { v } nested in it, so this one would place nothing. Set it on the row (the outermost horizontal container), or, on the bar, on the root, which places the rows.`,
  bar: (nodePath) =>
    `${nodePath} sets "distribution" on a vertical container none of whose children is a segment or a horizontal container — a bar row's hue is placed by the innermost vertical container it stacks through, so it would place nothing. Set it on that container, or on the row whose children are the cells (the horizontal container).`,
  band: (nodePath) =>
    `${nodePath} sets "distribution" on a vertical container in a disclosure body — a body's items are placed along their rows, never by which row they sit on, so it would place nothing. Set it on the row whose children are the items (the horizontal container), or give a group \`direction: 'horizontal'\`.`,
};

// Where a file's own layout places `name`: the layout key (`root`, or a
// preset's) and the node's path under it; none when it places no such entry.
export function authoredPlacement(
  raw: RawDslConfig,
  name: string,
): { readonly layoutKey: string; readonly path: string } | undefined {
  const layouts: Array<readonly [string, RootFragment | undefined]> = [
    ["root", raw.root],
    ...Object.entries(raw.presets ?? {}).map(
      ([preset, p]) => [`presets.${preset}.root`, p.root] as const,
    ),
  ];
  for (const [layoutKey, fragment] of layouts) {
    if (fragment === undefined) continue;
    for (const [node, path] of fragmentNodePaths(fragment, layoutKey)) {
      if (node.kind === "segment" && node.name === name)
        return { layoutKey, path };
    }
  }
  return undefined;
}

// The message a placement of an undeclared segment is reported with, at the
// layout key that places it. One under a plugin that renders here names the
// file that won and what it declares, so the fix is in reach of the error.
export const unplacedMessage = (
  layoutKey: string,
  name: string,
  segments: DslConfig["segments"],
  presence: SegmentPresence,
): string =>
  presence.kind === "plugin"
    ? `${layoutKey} entry "${name}" does not match any segment plugin "${pluginNs(presence.definition)}" declares — the plugin loaded from ${presence.definition.path} declares: ${pluginDeclares(pluginNs(presence.definition), segments)}${missingSegmentHint(name, segments)}`
    : `${layoutKey} entry "${name}" does not match any declared segment${missingSegmentHint(name, segments)}`;

// Each segment a plugin's namespace declares, sorted, with the settings a
// placement may set on it (the theme and effect every placement has go
// unsaid).
function pluginDeclares(ns: string, segments: DslConfig["segments"]): string {
  const owned = Object.keys(segments).filter(ownedBy(ns)).sort();
  if (owned.length === 0) return "no segments";
  return owned
    .map((seg) => {
      const settings = Object.keys(segments[seg]!.settings ?? {});
      return `${seg} (${settings.length === 0 ? "no settings" : `settings: ${settings.join(", ")}`})`;
    })
    .join(", ");
}

// Why a placed name is missing, when the config can say: a built-in segment
// renamed, or a plugin segment declared under the other plugin scope.
function missingSegmentHint(
  name: string,
  segments: Readonly<Record<string, unknown>>,
): string {
  return (
    renamedHint(name) +
    otherScopeHint(name, (other) => Object.hasOwn(segments, other))
  );
}

export function validateCrossReferences(
  ctx: ValidateCtx,
  cfg: DslConfig,
  authored: RawDslConfig,
  // [LAW:single-enforcer] What a placed name is in the session the config
  // renders for (unplaced.ts presenceOf).
  presence: (name: string) => SegmentPresence,
): void {
  // [LAW:locality-or-seam] A globals field whose row draws its values from a
  // per-config block (style from `styles:`, preset from `presets:`) names a
  // member of the MERGED block (a user's default may be a bundled style — same
  // reason every cross-ref runs post-merge). Same existence-check shape as
  // layout→segments; an unknown name is a load error, never a silent identity
  // fallback. A typo'd DEFAULT is a load error even though a stale SESSION pick
  // collapses silently to the floor: the config file is authored and
  // re-readable, so naming a style or preset that does not exist is a mistake
  // we can point at; a session pick is a click made against a config that has
  // since changed, which is not [LAW:no-silent-failure].
  //
  // An EXPRESSION in that slot is exempt (brandon-looks-pe6): it names no
  // member, it names the RULE for choosing one per render, so there is nothing
  // here to check membership of. Its result gets the same forgiveness a stale
  // session pick does (`decideStyleName` collapses a non-member to the floor),
  // and its own well-formedness is checked where every other template's is —
  // parsed eagerly by registerDslConfig, so a malformed one is still a load
  // error. `isExpression` is the ONE predicate every reader uses, so this
  // exemption cannot be wider or narrower than what the render will actually
  // evaluate.
  //
  // [LAW:one-type-per-behavior] Every globals fragment a name can come from is
  // checked the same way — the config's own, each preset's, editGlobals, and
  // each theme's default — because each is a rung the resolution reads, and a
  // name no rung can decide falls through to the next in silence
  // (brandon-themes-owl).
  const memberDomains = perConfigDomainsFor(cfg);
  const fragments: ReadonlyArray<readonly [readonly string[], object]> = [
    [["globals"], cfg.globals],
    [["editGlobals"], cfg.editGlobals],
    ...Object.entries(cfg.presets).map(
      ([name, preset]) =>
        [["presets", name, "globals"], preset.globals ?? {}] as const,
    ),
    ...Object.entries(cfg.themeDefaults).map(
      ([theme, fragment]) => [["themeDefaults", theme], fragment] as const,
    ),
  ];
  for (const [at, fragment] of fragments) {
    for (const [field, value] of Object.entries(fragment)) {
      if (typeof value !== "string") continue;
      const message = undeclaredMemberMessage(memberDomains, at, field, value);
      if (message === null) continue;
      ctx.issues.push({
        path: `${at.join(".")}.${field}`,
        message,
        line: findKeyLine(ctx.source, [...at, field]),
      });
    }
  }
  // [LAW:one-source-of-truth] THE set of resolvable variable names — a
  // faithful mirror of the runtime store's key set (declareOne in
  // src/dsl/render.ts registers globals under their bare names and segment
  // locals under segName.varName, nothing else). The runtime scope proxy
  // (src/template-engine/scope.ts) resolves only keys literally present in
  // the store, and the depends_on reaction (src/var-system/sources.ts) calls
  // store.read with each listed name verbatim — so exactly the names in this
  // set exist at runtime. One set for every reference surface, template refs
  // and depends_on lists alike: a name's meaning is a pure function of the
  // name string, never of which segment declares or renders it.
  const templateScope = templateScopeOf(cfg);
  // [LAW:one-source-of-truth] `.settings` in a segment's templates is its
  // placement's settings, so no variable may be stored under that name — it
  // would be a second thing `.settings.x` could mean. Asked of the store's own
  // key set, which holds segment locals too (`<segment>.<var>`).
  for (const name of templateScope.names) {
    if (name !== "settings" && !name.startsWith(SETTINGS_SCOPE_PREFIX))
      continue;
    ctx.issues.push({
      path: "variables",
      message: `variable "${name}" is named under "settings", which a segment's templates read as its placement's own settings (.settings.<name>) — rename it`,
      line: findKeyLine(ctx.source, ["variables", name]),
    });
  }

  // [LAW:single-enforcer] ONE pre-order walk owns every layout cross-ref:
  // each segment a layout names must resolve to a declared segment — in the
  // MERGED config, so a file can place a bundled segment without re-declaring
  // it — and any node's `when` predicate (a template like any other) must
  // reference only existing variables. The walk covers the fragments the FILE
  // wrote (checkLayoutTree), so its paths and lines are the author's own.
  //
  // [LAW:one-type-per-behavior] A PRESET's `root` is a root: it gets this exact
  // walk, not a reduced copy. The only thing that varies between the config's
  // own tree and a preset's is the diagnostic key + line — data threaded in,
  // never a second traversal that could learn a different idea of what a valid
  // layout is. This catches a preset staging a
  // segment nobody declared.

  // [LAW:one-source-of-truth] The global settings menu's anchor is a POSITION
  // an author may place and the walk below must therefore accept, even though
  // no config declares a segment by that name — synthesizeSettingsMenu provides
  // it in every config, immediately after these checks pass. Two placements is
  // the real error: one state key holds one open state, so a second anchor
  // would be a second toggle writing one disclosure, with two bodies claiming
  // to be it. Counted over the SAME census the synthesis reads, so "placed"
  // means one thing [LAW:single-enforcer] — and over the tree that RENDERS
  // (the preset's fragment merged over the config's root, presetRoot), because
  // a `{ rows }` fragment and a row it inherits can each place one.
  //
  // [LAW:types-are-the-program] Every placement's identity is its id
  // (`placementId`), and one id names one placement: a menu's open state,
  // edit mode's `✖`, and the config-file editor all address a placement by
  // it, so two placements sharing one would share all three. Counted over the
  // same rendered tree, for the same reason.
  const checkPlacementCounts = (
    tree: LayoutNode,
    layoutKey: string,
    layoutLine: number | undefined,
  ): void => {
    if (countAnchors(tree) > 1) {
      ctx.issues.push({
        path: layoutKey,
        message: `${layoutKey} places the global settings menu anchor "${SETTINGS_ANCHOR}" ${countAnchors(tree)} times — it may appear at most once per layout (it is one disclosure, and one state key holds one open state). Remove all but the placement you want; removing every placement puts the menu at its default position.`,
        line: layoutLine,
      });
    }
    if (anchorUnderGate(tree)) {
      ctx.issues.push({
        path: layoutKey,
        message: `${layoutKey} places the global settings menu anchor "${SETTINGS_ANCHOR}" under a \`when\` or inside a disclosure body — the menu is visible under every condition, so its placement may not be gated. Move it to an ungated position, or remove it to put the menu at its default position.`,
        line: layoutLine,
      });
    }
    // The root's own field places the merged root's rows, inherited ones
    // included, so it is judged here; every node beneath is judged where the
    // author wrote it (checkLayoutTree).
    const rootUnread = unreadAt(tree, "bar");
    if (rootUnread !== undefined) {
      ctx.issues.push({
        path: layoutKey,
        message: UNREAD_DISTRIBUTION[rootUnread](layoutKey),
        line: layoutLine,
      });
    }
    // A placement of an undeclared segment is dropped, not drawn, so it owns
    // no id: one bad name costs its own cell and is reported as a drop.
    const byId = new Map<string, SegmentNode[]>();
    for (const node of walkNodes(tree)) {
      if (node.kind !== "segment" || presence(node.name).kind !== "declared")
        continue;
      const id = placementId(node);
      byId.set(id, [...(byId.get(id) ?? []), node]);
    }
    for (const [id, nodes] of byId) {
      if (nodes.length < 2) continue;
      ctx.issues.push({
        path: layoutKey,
        message: `${layoutKey} has ${nodes.length} placements with the id "${id}" — an id names one placement (its settings, its menus' open state, and edit mode all address it), so give each placement a distinct id. A placement without an "id" takes its segment's name.`,
        line: layoutLine,
      });
    }
  };
  // [LAW:no-silent-failure] A `distribution` is honoured only where something
  // reads the steps it places. The bar reads two steps of an address — the
  // innermost row, and the cell's place on that row's line — and a band one,
  // the cell (rowAndCell, both). A row places every leaf along its line by its
  // own distribution, through whatever it nests (placeChildren), so nothing
  // reads one on a container inside a row, on the bar or in a body, nor one on
  // a vertical container whose rows pick nothing: on the bar, one whose every
  // row is itself a vertical container; in a body, any. Each would be
  // accepted and ignored; each is refused at its node.
  function unreadAt(
    node: LayoutNode,
    where: UnreadDistribution,
  ): UnreadDistribution | undefined {
    if (node.kind === "segment" || node.distribution === undefined)
      return undefined;
    if (where === "nested") return "nested";
    const placesRows =
      where === "bar" &&
      node.children.some(
        (child) =>
          child.kind === "segment" || AXIS_OF[child.direction] === "cell",
      );
    return AXIS_OF[node.direction] === "row" && !placesRows ? where : undefined;
  }
  // Where a node's children sit: a segment's body is a band, and everything
  // under a horizontal container is inside its row.
  const whereBelow = (
    node: LayoutNode,
    where: UnreadDistribution,
  ): UnreadDistribution =>
    node.kind === "segment"
      ? "band"
      : AXIS_OF[node.direction] === "cell"
        ? "nested"
        : where;
  // A node's children with their diagnostic paths (walkNodePaths' spelling).
  const childPaths = (
    node: LayoutNode,
    path: string,
  ): ReadonlyArray<readonly [LayoutNode, string]> =>
    node.kind === "container"
      ? node.children.map((child, i) => [child, childPath(path, i)] as const)
      : node.opens === undefined
        ? []
        : [[node.opens.body, bodyPath(path)]];
  function* unreadBelow(
    children: ReadonlyArray<readonly [LayoutNode, string]>,
    where: UnreadDistribution,
  ): IterableIterator<readonly [UnreadDistribution, string]> {
    for (const [child, path] of children) {
      const own = unreadAt(child, where);
      if (own !== undefined) yield [own, path];
      yield* unreadBelow(childPaths(child, path), whereBelow(child, where));
    }
  }
  // [LAW:one-source-of-truth] Walks what the author WROTE — the file's own
  // fragment at this key, never the merged root — so a node is reported at
  // the path, and on the line, the author would look for it. The tree that
  // renders is checked below: placement counts, and a placement a lower layer
  // wrote that names no declared segment. The undeclared names reported, so
  // each is told once.
  const reported = new Set<string>();
  const checkLayoutTree = (root: RootFragment, layoutKey: string): void => {
    const top = fragmentNode(root);
    const rows = isRowsFragment(root)
      ? Object.entries(root.rows).map(
          ([name, row]) => [row, `${layoutKey}.rows.${name}`] as const,
        )
      : childPaths(top, layoutKey);
    for (const [where, path] of unreadBelow(rows, whereBelow(top, "bar"))) {
      ctx.issues.push({
        path,
        message: UNREAD_DISTRIBUTION[where](path),
        line: findKeyLine(ctx.source, path.split(".")),
      });
    }
    for (const [node, path] of fragmentNodePaths(root, layoutKey)) {
      const line = findKeyLine(ctx.source, path.split("."));
      // [LAW:locality-or-seam] A node's `when` reads the global scope (bare
      // globals + namespaced segment vars) — the same existence-check shape as a
      // segment template, surfaced at load time.
      if (node.when !== undefined) {
        checkTemplateRefs(ctx, `${path}.when`, node.when, templateScope, {
          line,
        });
        checkWhenParses(ctx, `${path}.when`, node.when, line);
        checkActionRefs(ctx, cfg, `${path}.when`, node.when, line);
      }
      if (node.kind !== "segment") continue;
      // [LAW:one-source-of-truth] The anchor is a position, not a declared
      // segment: synthesizeSettingsMenu lowers it in every config, right after
      // these checks pass. The menu it lowers to is chrome, not a placement:
      // an `id` or `settings` on it would configure nothing.
      // [LAW:no-silent-failure]
      if (isSettingsAnchor(node.name)) {
        if (node.id !== undefined || node.settings !== undefined) {
          ctx.issues.push({
            path,
            message: `${layoutKey} gives the global settings menu anchor "${SETTINGS_ANCHOR}" an id or settings — the anchor only marks where the menu goes, so place it as the bare name "${SETTINGS_ANCHOR}"`,
            line,
          });
        }
        continue;
      }
      const placed = presence(node.name);
      if (reportable(placed)) {
        reported.add(node.name);
        ctx.unplaced.push({
          path,
          message: unplacedMessage(layoutKey, node.name, cfg.segments, placed),
          line,
        });
      }
      checkPlacementSettings(ctx, cfg, node, path, line);
    }
  };
  if (authored.root !== undefined) checkLayoutTree(authored.root, "root");
  for (const [name, preset] of Object.entries(authored.presets ?? {})) {
    if (preset.root !== undefined) {
      checkLayoutTree(preset.root, `presets.${name}.root`);
    }
  }
  // [LAW:one-source-of-truth] Placement counts run over the tree each preset
  // RENDERS, keyed by the path presetRoot reports it authored at — so a
  // fragment that is the merge identity collapses onto `root` by data and is
  // neither re-walked nor reported under a path nothing edits.
  const rendered = new Map<string, LayoutNode>([["root", rootNode(cfg.root)]]);
  for (const name of presetNames(cfg.presets)) {
    const { node, path } = presetRoot(cfg, name);
    rendered.set(path, node);
  }
  for (const [key, tree] of rendered) {
    checkPlacementCounts(tree, key, findKeyLine(ctx.source, key.split(".")));
  }
  // [LAW:no-silent-failure] Every placement the bar drops (loader/unplaced.ts)
  // is reported: one this file wrote above, at its own line; one a layer below
  // wrote, here, for the loader to report against the file that wrote it
  // (validateRenderable) — a home config's typo is still the user's to fix
  // when a repo config sits above it. Its issue under the tree that renders it
  // stands when no file wrote it.
  for (const [key, tree] of rendered) {
    for (const [node] of walkNodePaths(tree, key)) {
      if (node.kind !== "segment" || reported.has(node.name)) continue;
      const placed = presence(node.name);
      if (!reportable(placed)) continue;
      reported.add(node.name);
      ctx.inherited.push({
        name: node.name,
        path: key,
        message: unplacedMessage(
          `${key} inherits from a config layer below whose`,
          node.name,
          cfg.segments,
          placed,
        ),
        line: findKeyLine(ctx.source, key.split(".")),
      });
    }
  }

  validateDeclarations(ctx, cfg, templateScope, () => true);
}

// [LAW:no-silent-failure] brandon-layout-edit-2gc.1's structural-edit target
// check, one arm of the persist/reset key cross-ref above. Three things must
// hold at load time, same spirit as the segment-palette check just above it:
// the preset name must be real (mirrors globals.preset's check earlier in
// this function), the arm pairing must make sense for this scope (only
// removeSegment/insertSegment address a tree — a `to`/`from`/cycle/bounded
// literal has no meaning as "a tree"), and a segment an insertion names must
// be declared. The placements an op addresses by id are the click's to check.
const TREE_OP_ARMS = [
  "removeSegment",
  "insertSegment",
  "insertSegmentFrom",
] as const;

function checkPresetRootTarget(
  ctx: ValidateCtx,
  cfg: DslConfig,
  name: string,
  discriminator: "persist" | "reset",
  key: string,
  presetName: string,
  a: ActionDecl,
): void {
  const at = `actions.${name}.${discriminator}`;
  const line = findKeyLine(ctx.source, ["actions", name, discriminator]);
  if (!presetNames(cfg.presets).includes(presetName)) {
    ctx.issues.push({
      path: at,
      message: `actions.${name}: "${key}" names preset "${presetName}" which is not declared (have: ${presetNames(cfg.presets).join(", ")})`,
      line,
    });
    return;
  }
  // [LAW:one-source-of-truth] `reset` has no value-source arm to check — its
  // shape is a bare `{ reset: key }` — so the arm-pairing/segment checks
  // below are `persist`-only, exactly as the "reset" action's clean-slate
  // undo is meant to be: it deletes the whole authored root regardless of
  // what wrote it.
  if (discriminator === "reset") return;
  const hasRemove = "removeSegment" in a;
  const hasInsert = "insertSegment" in a;
  // [LAW:one-source-of-truth] brandon-layout-edit-2gc.3's domain-sourced
  // sibling — the segment name is picked at render, so only `anchor` (still
  // literal at author time) needs the declared-segment check below.
  const hasInsertFrom = "insertSegmentFrom" in a;
  if (!hasRemove && !hasInsert && !hasInsertFrom) {
    ctx.issues.push({
      path: at,
      message: `actions.${name}: "${key}" is a "presets.<name>.root" target and can only be paired with "removeSegment", "insertSegment", or "insertSegmentFrom" (not "to"/"from"/"cycle"/bounded — those have no meaning as a tree op)`,
      line,
    });
    return;
  }
  // [LAW:single-enforcer] One spelling for every tree-op segment reference.
  const checkDeclared = (role: string, segName: string): void => {
    if (Object.prototype.hasOwnProperty.call(cfg.segments, segName)) return;
    ctx.issues.push({
      path: at,
      message: `actions.${name}: ${role} "${segName}" is not a declared segment (have: ${Object.keys(cfg.segments).join(", ")})${renamedHint(segName)}`,
      line,
    });
  };
  // [LAW:single-enforcer] A removal's target and an insertion's anchor are
  // PLACEMENT ids, which name positions in a tree the op itself rewrites — an
  // authored `removeSegment` names a placement that is gone once it has run,
  // so a load-time check would refuse the very config its own click wrote.
  // The one enforcer is the click: the file store refuses an id the tree no
  // longer holds, loudly, and leaves the file untouched. The load still
  // points a RETIRED segment name at its successor (renamed-segments.ts) —
  // a name nothing declares and no placement holds, so no click of this
  // config's can have removed it.
  const placed = new Set(placementIds(presetRoot(cfg, presetName).node));
  const checkRetired = (role: string, id: string): void => {
    if (
      !RENAMED_SEGMENTS.has(id) ||
      placed.has(id) ||
      Object.prototype.hasOwnProperty.call(cfg.segments, id)
    ) {
      return;
    }
    ctx.issues.push({
      path: at,
      message: `actions.${name}: ${role} "${id}" names no placement${renamedHint(id)}`,
      line,
    });
  };
  if ("removeSegment" in a) checkRetired("removeSegment", a.removeSegment);
  if ("insertSegment" in a) checkDeclared("insertSegment", a.insertSegment);
  if ("insertSegment" in a || "insertSegmentFrom" in a) {
    checkRetired("anchor", a.anchor);
  }
}

// `.settings.` — a read under it is one of the placement's settings.
const SETTINGS_SCOPE_PREFIX = "settings.";

// [LAW:one-source-of-truth] The scope a segment's own templates check
// against: everything any template may read, plus `settings.<name>` for each
// setting the segment declares — the same keys the render's placement scope
// adds (src/template-engine/scope.ts), and no others.
function withSettingsScope(
  scope: TemplateScope,
  settings: Readonly<Record<string, SettingDecl>>,
): TemplateScope {
  return {
    ...scope,
    names: new Set([
      ...scope.names,
      ...Object.keys(settings).map((n) => SETTINGS_SCOPE_PREFIX + n),
    ]),
  };
}

// [LAW:no-silent-failure] A declaration's `atLeast` relations, over the MERGED
// settings (a file may redeclare one setting of a bundled segment, and the
// setting it names may be the bundled one): each names another range setting
// of the segment, no chain of them closes a cycle (every setting on one could
// only ever equal the rest, so no stepper click could move any of them), and
// the defaults stand together under every relation.
function checkSettingOrder(
  ctx: ValidateCtx,
  segName: string,
  settings: Readonly<Record<string, SettingDecl>>,
): void {
  const at = (name: string): string => `segments.${segName}.settings.${name}`;
  const push = (name: string, message: string): void => {
    ctx.issues.push({
      path: at(name),
      message: `${at(name)}: ${message}`,
      line: findKeyLine(ctx.source, ["segments", segName, "settings", name]),
    });
  };
  const broken = floorProblems(settings);
  for (const { setting, message } of broken) push(setting, message);
  if (broken.length > 0) return;
  for (const { setting, message } of settingOrderProblems(
    settings,
    defaultsOf(settings),
  )) {
    push(setting, `the defaults do not stand together: ${message}`);
  }
}

// Whether the declaration's relations were already reported by
// checkSettingOrder — then no placement repeats them.
function relationsReported(
  settings: Readonly<Record<string, SettingDecl>>,
): boolean {
  return (
    floorProblems(settings).length > 0 ||
    settingOrderProblems(settings, defaultsOf(settings)).length > 0
  );
}

function defaultsOf(
  settings: Readonly<Record<string, SettingDecl>>,
): Record<string, SettingValue> {
  return Object.fromEntries(
    Object.entries(settings).map(([n, d]) => [n, d.default]),
  );
}

// Each `atLeast` that names no OTHER range setting of the segment, and each
// cycle of them (reported once, at its first member by name). The relations
// are asked of values only when this is empty.
function floorProblems(
  settings: Readonly<Record<string, SettingDecl>>,
): readonly SettingOrderProblem[] {
  const floorOf = (name: string): string | undefined =>
    rangeOf(own(settings, name))?.atLeast;
  return Object.keys(settings).flatMap((name): SettingOrderProblem[] => {
    const floor = floorOf(name);
    if (floor === undefined) return [];
    if (floor === name || rangeOf(own(settings, floor)) === undefined) {
      return [
        {
          setting: name,
          message: `atLeast "${floor}" must name another range setting of this segment (its range settings: ${rangeSettingNames(settings, name).join(", ") || "none"})`,
        },
      ];
    }
    const chain = [name];
    for (
      let next: string | undefined = floor;
      next !== undefined;
      next = floorOf(next)
    ) {
      if (next === name) {
        return chain.every((member) => name <= member)
          ? [
              {
                setting: name,
                message: `atLeast closes a cycle (${[...chain, name].join(" ≥ ")}) — every setting on it could only ever equal the rest`,
              },
            ]
          : [];
      }
      if (chain.includes(next)) return [];
      chain.push(next);
    }
    return [];
  });
}

function own(
  settings: Readonly<Record<string, SettingDecl>>,
  name: string,
): SettingDecl | undefined {
  return Object.prototype.hasOwnProperty.call(settings, name)
    ? settings[name]
    : undefined;
}

function rangeSettingNames(
  settings: Readonly<Record<string, SettingDecl>>,
  except: string,
): string[] {
  return Object.entries(settings)
    .filter(([n, decl]) => n !== except && rangeOf(decl) !== undefined)
    .map(([n]) => n);
}

// [LAW:no-silent-failure] A placement's setting values, against the merged
// declaration of its segment: every name must be one it declares, every value
// inside that setting's domain. A placement of an undeclared segment is
// reported by the layout walk; nothing here is asked of it.
function checkPlacementSettings(
  ctx: ValidateCtx,
  cfg: DslConfig,
  node: SegmentNode,
  layoutKey: string,
  line: number | undefined,
): void {
  const seg = Object.prototype.hasOwnProperty.call(cfg.segments, node.name)
    ? cfg.segments[node.name]!
    : undefined;
  if (seg === undefined) return;
  const declared = settingsOf(seg);
  const where = `${layoutKey}: placement "${placementId(node)}" of segment "${node.name}"`;
  for (const [setting, value] of Object.entries(node.settings ?? {})) {
    const decl = Object.prototype.hasOwnProperty.call(declared, setting)
      ? declared[setting]!
      : undefined;
    const problem =
      decl === undefined
        ? `sets "${setting}", which segment "${node.name}" does not declare (it has: ${Object.keys(declared).join(", ")})`
        : inSettingDomain(decl, value)
          ? undefined
          : `sets "${setting}" to ${JSON.stringify(value)}${decl.domain === "theme" ? retiredThemeNote(value) : ""}, but it must be ${describeSettingDomain(decl)}`;
    if (problem !== undefined) {
      ctx.issues.push({
        path: layoutKey,
        message: `${where} ${problem}`,
        line,
      });
    }
  }
  // Values out of their domains were reported above; the relations are asked
  // of the placement's resolved values only once every one is a member.
  const resolved = Object.fromEntries(
    Object.entries(declared).map(([n, d]) => [n, settingBeneath(node, n, d)]),
  );
  const members = Object.entries(resolved).every(([n, v]) =>
    inSettingDomain(declared[n]!, v),
  );
  if (!members || relationsReported(declared)) return;
  for (const { message } of settingOrderProblems(declared, resolved)) {
    ctx.issues.push({ path: layoutKey, message: `${where}: ${message}`, line });
  }
}

function checkVarRefs(
  ctx: ValidateCtx,
  declPath: string,
  v: VariableDecl,
  scope: TemplateScope,
  segCtx?: string,
): void {
  for (const [field, template] of variableTemplates(v)) {
    checkTemplateRefs(ctx, `${declPath}.${field}`, template, scope, {
      segCtx,
    });
  }
}

function checkDependsOn(
  ctx: ValidateCtx,
  declPath: string,
  v: VariableDecl,
  scope: TemplateScope,
  segCtx?: string,
): void {
  if (!hasCacheField(v) || !("depends_on" in v.cache)) return;
  for (let i = 0; i < v.cache.depends_on.length; i++) {
    const target = v.cache.depends_on[i]!;
    // [LAW:one-source-of-truth] Exact membership, not refResolves: the
    // depends_on reaction calls store.changeKey(name) with each listed name
    // verbatim, and the store is an exact-key map. A dotted prefix that
    // merely navigates INTO a value (resolvable in a template) is not a
    // store key and would throw at runtime.
    if (scope.names.has(target)) continue;
    const namespaced = segCtx !== undefined ? `${segCtx}.${target}` : undefined;
    const hint =
      namespaced !== undefined && scope.names.has(namespaced)
        ? ` (segment-local vars are namespaced — write "${namespaced}")`
        : "";
    ctx.issues.push({
      path: `${declPath}.cache.depends_on[${i}]`,
      message: `cache.depends_on references unknown variable "${target}"${hint}`,
      line: findKeyLine(ctx.source, [
        ...declPath.split("."),
        "cache",
        "depends_on",
      ]),
    });
  }
}

// [LAW:no-silent-failure] A cache policy re-runs its source when a stored value
// changes; the instant a frame is drawn at is no stored value — it changes
// every frame — so a key or depends_on that reads it, directly or through a
// variable over it, is refused at its path, pointing at the policy that does
// re-run a source with time: a period. The one fold says what reads the
// instant (projections.ts), the one the declaration reads [LAW:single-enforcer].
const INSTANT_POLICY =
  'it reads the instant a frame is drawn at, which changes every frame, and a cache policy re-runs its source when a stored value changes — re-run it on a period instead: cache: { ttl: "<duration>" }';

function checkPolicyInstant(
  ctx: ValidateCtx,
  declPath: string,
  v: VariableDecl,
  cfg: DslConfig,
): void {
  if (!hasCacheField(v)) return;
  const line = (field: string): number | undefined =>
    findKeyLine(ctx.source, [...declPath.split("."), "cache", field]);
  if ("key" in v.cache) {
    const why = instantReadOf(v.cache.key, cfg);
    if (why !== null) {
      ctx.issues.push({
        path: `${declPath}.cache.key`,
        message: `cache.key ${why}: ${INSTANT_POLICY}`,
        line: line("key"),
      });
    }
  }
  if ("depends_on" in v.cache) {
    const projections = projectionsOf(cfg);
    v.cache.depends_on.forEach((target, i) => {
      const why = projections.get(target);
      if (why === undefined) return;
      ctx.issues.push({
        path: `${declPath}.cache.depends_on[${i}]`,
        message: `cache.depends_on names "${target}", which ${why}: ${INSTANT_POLICY}`,
        line: line("depends_on"),
      });
    });
  }
}

// [LAW:no-ambient-temporal-coupling] A selection's `.effective` (theme, style,
// effect) is the name its node decides — the rule's answer, or the decided
// name — and a rule reads the payload, so a rule reading any of them reads its
// own answer or another slot's: a cycle with no first value. Refused at the
// rule's path, naming the read that closes it (brandon-unfiled-3248.8ro6).
function checkRuleSlotReads(ctx: ValidateCtx, cfg: DslConfig): void {
  const declared = new Map(declaredVariables(cfg));
  const fold = valueReadsOf(cfg);
  // The read through which some reads reach a slot's `.effective`, as a load
  // error says it; null for none. A read at a slot's payload path is that
  // slot's name whoever declares the input there — the settings menu's
  // synthesis declares `theme.effective` after this check runs.
  const slotRead = (
    reads: readonly ValueRead[],
    seen: Set<string>,
  ): string | null => {
    for (const { path, reaches } of reads) {
      const atSlot = EXPRESSION_SLOTS.find(
        (slot) =>
          SLOT_PATHS[slot] === path || SLOT_PATHS[slot].startsWith(`${path}.`),
      );
      if (atSlot !== undefined)
        return `reads "${SLOT_PATHS[atSlot]}", the ${atSlot}'s own name`;
      for (const name of reaches) {
        const through = nameRead(name, seen);
        if (through !== null) return through;
      }
    }
    return null;
  };
  // The same, through a declared variable: its own input path, or anything it
  // reads — its template, or the cache policy that re-runs it: a source keyed
  // on a slot changes when the slot does, so a rule reading it reads its own
  // answer one run on.
  const nameRead = (name: string, seen: Set<string>): string | null => {
    if (seen.has(name)) return null;
    seen.add(name);
    const decl = declared.get(name)!;
    const at = payloadPathOf(name, decl);
    const slot = at === undefined ? undefined : slotAt(at);
    if (slot !== undefined) return `reads "${name}", the ${slot}'s own name`;
    for (const read of fold.ofVariable(decl)) {
      const through = slotRead([read], seen);
      if (through === null) continue;
      return read.field === "template"
        ? `reads "${name}", which ${through}`
        : `reads "${name}", whose ${read.field} ${through}`;
    }
    return null;
  };
  for (const { at, rule } of authoredRules(cfg)) {
    const why = slotRead(fold.ofTemplate(rule), new Set());
    if (why === null) continue;
    const path = at.join(".");
    ctx.issues.push({
      path,
      message: `${path} ${why}: a rule decides that name, so it cannot read it — read the data the rule is about instead`,
      line: findKeyLine(ctx.source, [...at]),
    });
  }
}

// [LAW:no-silent-failure] A malformed `when` in an authored tree is a load
// error at its position in that tree, before any synthesis. The compile would
// catch it too, but it
// compiles the SYNTHESIZED trees — the settings menu and edit chrome rewrite
// every preset root — so its path would name a position the author never
// wrote (`presets.default.root.children[1]…`).
function checkWhenParses(
  ctx: ValidateCtx,
  path: string,
  when: string,
  line: number | undefined,
): void {
  try {
    SYNTAX_ENGINE.parse(when);
  } catch (e) {
    ctx.issues.push({
      path,
      message: `Template parse error in ${path}: ${(e as Error).message}`,
      line,
    });
  }
}

// [LAW:single-enforcer] `{{ action "name" … }}` refs, and the option domain a
// `{{ picker }}`/`{{ menu }}`/`{{ carousel }}`/`{{ swatches }}` lays out,
// resolve against the action table on the merged config — so a template can
// reference a default-provided action — through every helper it calls,
// exactly as its variable reads do: one check for every authored template
// that binds actions, a segment's and a layout node's `when` alike.
function checkActionRefs(
  ctx: ValidateCtx,
  cfg: DslConfig,
  path: string,
  template: string,
  line: number | undefined,
  // [LAW:one-source-of-truth] The call-graph's name→body map: the global
  // `helpers` by default, OR a segment's own (helpers + partials) when the
  // template being checked is that segment's — so an `{{ action }}` inside a
  // partial is walked into, not silently skipped
  // (candybar-templates-zh8b.53s). Never `cfg.actions`: that stays `cfg`'s,
  // since partials never declare actions of their own.
  helpers: Readonly<Record<string, string>> = cfg.helpers,
  // The segment `helpers` was scoped for — so `helperKeyPath` can tell a
  // partial's name from a global helper's. Absent ≡ every name in `helpers`
  // is global (every pre-existing call site).
  segment?: {
    readonly name: string;
    readonly partials: Readonly<Record<string, string>> | undefined;
  },
): void {
  const field = path.slice(path.lastIndexOf(".") + 1);
  for (const { name: aref, site, via } of templateActionRefs(
    template,
    helpers,
  )) {
    if (Object.prototype.hasOwnProperty.call(cfg.actions, aref)) continue;
    const inOptions =
      site === "options"
        ? " (in a picker, menu, carousel, swatch, swatches or themePreview)"
        : "";
    if (via !== null) {
      checkHelperIssue(
        ctx,
        via,
        `Template references unknown action "${aref}"${inOptions}`,
        helperKeyPath(via, segment),
      );
      continue;
    }
    ctx.issues.push({
      path,
      message: `${field} references unknown action "${aref}"${inOptions}`,
      line,
    });
  }
}

function checkTemplateRefs(
  ctx: ValidateCtx,
  declPath: string,
  template: string,
  scope: TemplateScope,
  opts?: {
    // [LAW:one-source-of-truth] Callers whose `declPath` is not a literal key
    // path into the source (a node `when`, whose canonical tree position no
    // longer maps to a source key after the layout/root merge) pass the
    // already-resolved line explicitly. Absent, the line is derived from the
    // dotted declPath as before.
    line?: number;
    // The segment whose template is being checked — a diagnostic hint only,
    // never a resolution rule. When a failing bare ref would resolve under
    // this segment's namespace, the message names the namespaced form.
    segCtx?: string;
    // The settings that segment declares, so a read of one it does not
    // declare says which it does.
    settings?: SegmentDecl["settings"];
    // That segment's own partials — so a `via` name found among them is
    // reported at `segments.<segCtx>.partials.<name>`, not `helpers.<name>`
    // (candybar-templates-zh8b.53s). Always paired with `segCtx`.
    partials?: Readonly<Record<string, string>>;
  },
): void {
  for (const [ref, via] of templateReads(template, scope.helpers)) {
    if (refResolves(ref, scope)) continue;
    // [LAW:single-enforcer] A setting is the CALLER's declaration, never the
    // helper's: `.settings` binds to whichever placement renders, so a helper
    // reading one is correct and the fix is on the template that called it.
    if (ref.startsWith(SETTINGS_SCOPE_PREFIX)) {
      const through = via === null ? "" : ` through helper "${via}"`;
      const setting = ref.slice(SETTINGS_SCOPE_PREFIX.length);
      // `settings` is passed exactly for a segment's own templates — the ones
      // a placement renders; a variable (a segment-local one included) has no
      // placement, so no declaration could make its read valid.
      const message =
        opts?.segCtx === undefined || opts.settings === undefined
          ? `Template reads ".${ref}"${through}, but only a segment's own templates have settings — call it from a segment that declares "${setting}"`
          : `Template reads ".${ref}"${through}, but segment "${opts.segCtx}" has no setting "${setting}" (it has: ${Object.keys(opts.settings).join(", ")}) — declare it under segments.${opts.segCtx}.settings`;
      ctx.issues.push({
        path: declPath,
        message,
        line: opts?.line ?? findKeyLine(ctx.source, declPath.split(".")),
      });
      continue;
    }
    if (via !== null) {
      checkHelperIssue(
        ctx,
        via,
        `Template references unknown variable ".${ref}"${retiredReadHint(ref)}`,
        helperKeyPath(
          via,
          opts?.segCtx === undefined
            ? undefined
            : { name: opts.segCtx, partials: opts.partials },
        ),
      );
      continue;
    }
    const namespaced =
      opts?.segCtx !== undefined ? `${opts.segCtx}.${ref}` : undefined;
    const hint =
      namespaced !== undefined && refResolves(namespaced, scope)
        ? ` (segment-local vars are namespaced — write ".${namespaced}")`
        : retiredReadHint(ref);
    ctx.issues.push({
      path: declPath,
      message: `Template references unknown variable ".${ref}"${hint}`,
      line: opts?.line ?? findKeyLine(ctx.source, declPath.split(".")),
    });
  }
}

// A helper's unknown ref — a variable or an action — is the helper's error,
// reported at the helper — the
// one place the author fixes it, in their file when they override a bundled
// helper — and ONCE, however many templates reach it.
// [LAW:one-source-of-truth] THE one answer to "where did this name live" —
// a segment's own partial, or a global helper — so `checkTemplateRefs` and
// `checkActionRefs` can't give two different answers for the same name
// (candybar-templates-zh8b.53s). `segment` is `undefined` for any caller
// outside a segment's own template fields (a layout node's `when`, a
// variable's template), where no partials scope exists at all.
function helperKeyPath(
  name: string,
  segment?: {
    readonly name: string;
    readonly partials: Readonly<Record<string, string>> | undefined;
  },
): readonly string[] {
  return segment?.partials !== undefined &&
    Object.hasOwn(segment.partials, name)
    ? ["segments", segment.name, "partials", name]
    : ["helpers", name];
}

// [LAW:one-source-of-truth] `keyPath` is the dotted key into the SOURCE this
// helper name actually was declared at — built by `helperKeyPath`.
// Defaulted so every pre-existing call site (global helpers only) is
// unchanged.
function checkHelperIssue(
  ctx: ValidateCtx,
  helper: string,
  message: string,
  keyPath: readonly string[] = ["helpers", helper],
): void {
  const path = keyPath.join(".");
  if (ctx.issues.some((i) => i.path === path && i.message === message)) return;
  ctx.issues.push({
    path,
    message,
    line: findKeyLine(ctx.source, keyPath),
  });
}

// Where an endcaps name written beside a fragment's `style` belongs: in the
// fragment, and in `globals` for a theme's default, which holds no endcaps.
function endcapsHome(at: readonly string[]): string {
  return at[0] === "themeDefaults"
    ? "globals.endcaps"
    : [...at, "endcaps"].join(".");
}

// [LAW:single-enforcer] The one refusal of a name the merged config does not
// declare, for the file's own fields and for the value a persist would write
// there, `at` being the record that holds `field`. What counts is the field's
// row: one that draws its values from a per-config domain holds a member of
// it, and any other field holds none to check. A rule is exempt: only a render
// can settle what it names.
function undeclaredMemberMessage(
  domains: ReadonlyMap<string, ResolvedDomain>,
  at: readonly string[],
  field: string,
  name: string,
): string | null {
  const domain = optionDomainOf(field);
  const members = domain === null ? undefined : domains.get(domain)?.members;
  if (members === undefined || isExpression(name) || members.includes(name)) {
    return null;
  }
  const where = `${at.join(".")}.${field}`;
  return field === "style" && isStyleEraEndcaps(name)
    ? endcapsNameMessage(where, name, endcapsHome(at))
    : `${where} "${name}" does not match any declared ${field} (have: ${members.join(", ")})`;
}

type PersistAction = Extract<ActionDecl, { readonly persist: string }>;

// [LAW:no-silent-failure] A `persist` writes the file the loader reads, so each
// value it can write gets the verdict the loader gives that value in that
// file: the schema of the place it lands (persistedValueIssue), then the
// membership only the merged config decides. One that the file would refuse
// fails here, at the field of the action that states it, rather than at the
// click that writes it. A tree op writes a layout, and a target no globals
// field holds writes no value: neither is judged.
function checkPersistedValues(
  ctx: ValidateCtx,
  name: string,
  a: PersistAction,
  optionDomains: ReadonlyMap<string, ResolvedDomain>,
): void {
  const target = parsePersistTarget(a.persist);
  const writes = valuesWritten(a, optionDomains);
  if (target === null || target.scope === "preset-root" || writes === null) {
    return;
  }
  // A stepper writes integers, which only an integer field holds.
  if ("min" in a && !holdsInteger(target)) {
    ctx.issues.push({
      path: `actions.${name}.min`,
      message: `actions.${name}: a stepper writes the integers from ${a.min} to ${a.max}, and ${a.persist} does not hold an integer — use "to", "from", or "cycle" instead`,
      line: findKeyLine(ctx.source, ["actions", name, "min"]),
    });
    return;
  }
  const steps = persistPath(target);
  const at = steps.slice(0, -1);
  const reasonOf = (raw: string): string | null =>
    persistedValueIssue(ctx, target, raw) ??
    undeclaredMemberMessage(optionDomains, at, steps[steps.length - 1]!, raw);
  for (const field of new Set(writes.map((w) => w.field))) {
    const refused = writes
      .filter((w) => w.field === field)
      .flatMap((w) => {
        const reason = reasonOf(w.value);
        return reason === null ? [] : [{ value: w.value, reason }];
      });
    if (refused.length === 0) continue;
    const where = `actions.${name}.${field}`;
    ctx.issues.push({
      path: where,
      message: `${where}: persisting ${shownValues(refused.map((r) => r.value))} would write a file the loader refuses — ${refused[0]!.reason}`,
      line: findKeyLine(ctx.source, ["actions", name, field]),
    });
  }
}

// [LAW:no-silent-failure] A `set` on a setting's session key writes a pick the
// render resolves only when it is a member of that setting's domain — any
// other value derives a gate that admits it and a click that changes nothing
// (brandon-config-dovk). Every value such a set can write is known at load, so
// each is checked against the domain the setting's menu control is generated
// from, and reported at the field that states it.
// [LAW:one-source-of-truth] Admitted is the setting's own parse
// (src/config/setting-table.ts), the one a pick is read through.
function checkSettingWrites(
  ctx: ValidateCtx,
  name: string,
  a: SetAction,
  row: SettingRow,
  optionDomains: ReadonlyMap<string, ResolvedDomain>,
): void {
  const key = a.set;
  const { domain } = row;
  const takes = `${key} takes ${describeControlDomain(domain, optionDomains)}`;
  // A stepper writes every integer between its ends, which only a range
  // domain holds by construction; its ends stand for it there and nowhere else.
  if ("min" in a && (domain === "bool" || !("min" in domain))) {
    ctx.issues.push({
      path: `actions.${name}.min`,
      message: `actions.${name}: a stepper writes the integers from ${a.min} to ${a.max}, and ${key} is not an integer range; ${takes}`,
      line: findKeyLine(ctx.source, ["actions", name, "min"]),
    });
    return;
  }
  const writes = valuesWritten(a, optionDomains);
  if (writes === ANY_INTEGER) {
    ctx.issues.push({
      path: `actions.${name}.int`,
      message: `actions.${name}.int: an int cursor writes whatever integer the template binds, and a click outside the ${key} domain would change nothing; ${takes}`,
      line: findKeyLine(ctx.source, ["actions", name, "int"]),
    });
    return;
  }
  const outside = writes.filter((w) => row.parse(w.value) === null);
  if (outside.length === 0) return;
  // An action drawing from the endcaps domain, or writing nothing but the
  // endcaps `style` held before the rename, under `style` is the old name for
  // `endcaps`: renaming its key is the whole fix.
  if (
    key === SETTINGS.style.sessionKey &&
    (("from" in a && a.from === "endcaps") ||
      writes.every((w) => isStyleEraEndcaps(w.value)))
  ) {
    const endcaps = SETTINGS.endcaps.sessionKey;
    ctx.issues.push(
      "to" in a
        ? {
            path: `actions.${name}.to`,
            message: endcapsNameMessage(
              `actions.${name}.to`,
              a.to,
              `set: "${endcaps}", to`,
            ),
            line: findKeyLine(ctx.source, ["actions", name, "to"]),
          }
        : {
            path: `actions.${name}.set`,
            message: `actions.${name}.set: "${key}" here writes only endcaps shapes, not styles — endcaps were renamed from "style" to "endcaps"; write set: "${endcaps}"`,
            line: findKeyLine(ctx.source, ["actions", name, "set"]),
          },
    );
    return;
  }
  for (const field of new Set(outside.map((w) => w.field))) {
    const values = outside.filter((w) => w.field === field).map((w) => w.value);
    const where = `actions.${name}.${field}`;
    ctx.issues.push({
      path: where,
      message: `${where}: ${shownValues(values)} ${values.length === 1 ? "is" : "are"} outside the ${key} domain — a click would write it and nothing would change; ${takes}`,
      line: findKeyLine(ctx.source, ["actions", name, field]),
    });
  }
}

const REPORTED_VALUES = 3;

// The values a refusal names: the first few, then how many more.
function shownValues(values: readonly string[]): string {
  const quoted = values.map((v) => JSON.stringify(v));
  return quoted.length <= REPORTED_VALUES
    ? quoted.join(", ")
    : `${quoted.slice(0, REPORTED_VALUES).join(", ")} and ${quoted.length - REPORTED_VALUES} more`;
}

type SetAction = Extract<ActionDecl, { readonly set: string }>;

// An `int` cursor writes whatever integer the template binds, so nothing
// about its values is known at load.
const ANY_INTEGER = Symbol("any integer");

// [LAW:types-are-the-program] Every value a `set` or a `persist` can write, as
// known at load, each with the field that states it: a literal its one value,
// a cycle its members, an option domain its members, a stepper its two ends
// (checked only against a range domain, which holds every integer between
// them). `null` is an action that writes no value (a tree op, a reset).
type WrittenValues = ReadonlyArray<{
  readonly field: string;
  readonly value: string;
}>;
function valuesWritten(
  a: SetAction,
  optionDomains: ReadonlyMap<string, ResolvedDomain>,
): WrittenValues | typeof ANY_INTEGER;
function valuesWritten(
  a: PersistAction,
  optionDomains: ReadonlyMap<string, ResolvedDomain>,
): WrittenValues | null;
function valuesWritten(
  a: ActionDecl,
  optionDomains: ReadonlyMap<string, ResolvedDomain>,
): WrittenValues | typeof ANY_INTEGER | null {
  if ("to" in a) return [{ field: "to", value: a.to }];
  if ("cycle" in a) return a.cycle.map((value) => ({ field: "cycle", value }));
  if ("from" in a) {
    return resolveOptionDomain(a.from, optionDomains).members.map((value) => ({
      field: "from",
      value,
    }));
  }
  if ("min" in a) {
    return [
      { field: "min", value: String(a.min) },
      { field: "max", value: String(a.max) },
    ];
  }
  return "int" in a ? ANY_INTEGER : null;
}

// A predicate naming the declarations a check is about: every one for a whole
// config, a plugin's own for a plugin joining a layer that was checked.
export type Subject = (name: string) => boolean;

// The names of `record` a check is about.
function subjects<T>(
  record: Readonly<Record<string, T>>,
  subject: Subject,
): Array<[string, T]> {
  return Object.entries(record).filter(([name]) => subject(name));
}

/**
 * Every reference a declaration makes — an action's domain, members and
 * target, a variable's or segment's template reads, actions and depends_on —
 * resolves in the merged `cfg`. Checked for the declarations `subject` names,
 * so a plugin joining a checked layer pays for its own declarations alone.
 */
export function validateDeclarations(
  ctx: ValidateCtx,
  cfg: DslConfig,
  templateScope: TemplateScope,
  subject: Subject,
): void {
  // [LAW:one-source-of-truth] A `set … from` NAME must resolve — checked
  // against this config's per-config domains ("styles", the merged styles:
  // block) plus the global registry (themes/styles, and any future
  // registration), the SAME set resolveOptionDomain consults at render and
  // gate-derivation time. An inline array `from` is its own domain — nothing
  // to resolve. Runs post-merge for the same reason globals.style does above:
  // "styles" isn't fully known until the user's styles: block has merged onto
  // the bundled stdlib.
  const optionDomains = configOptionDomains(cfg);
  const knownDomains = knownOptionDomainNames(optionDomains);
  for (const [name, a] of subjects(cfg.actions, subject)) {
    // Every arm that draws from a domain — set, persist, insertSegmentFrom —
    // names it here, so a stale name is refused at load whichever arm holds it.
    const [field, from] =
      "from" in a
        ? (["from", a.from] as const)
        : "insertSegmentFrom" in a
          ? (["insertSegmentFrom", a.insertSegmentFrom] as const)
          : [null, null];
    if (
      field !== null &&
      typeof from === "string" &&
      !knownDomains.includes(from)
    ) {
      ctx.issues.push({
        path: `actions.${name}.${field}`,
        message: `actions.${name} ${field}: references ${unknownOptionDomain(from, optionDomains)}`,
        line: findKeyLine(ctx.source, ["actions", name, field]),
      });
      continue;
    }
    if (field === "insertSegmentFrom" && typeof from === "string") {
      const refused = resolveOptionDomain(from, optionDomains).members.find(
        (value) => layoutComponent.parse(value) === null,
      );
      if (refused !== undefined)
        ctx.issues.push({
          path: `actions.${name}.${field}`,
          message: `actions.${name}: segment name ${JSON.stringify(refused)} from domain ${from} ${layoutComponent.rule}`,
          line: findKeyLine(ctx.source, ["actions", name, field]),
        });
    }
    // An unknown `from` was refused above, so every domain a persist draws
    // from here resolves.
    if ("persist" in a) checkPersistedValues(ctx, name, a, optionDomains);
    if (!("set" in a)) continue;
    if (CONFIG_ONLY_KEYS.has(a.set)) {
      ctx.issues.push({
        path: `actions.${name}.set`,
        message: `actions.${name} sets "${a.set}", which has no session pick — globals.${a.set} is set in the config file only, so a click would change nothing; write it with { persist: "${a.set}", … } instead`,
        line: findKeyLine(ctx.source, ["actions", name, "set"]),
      });
    }
    const row = settingTable(cfg).rows.get(a.set);
    if ("toggleMember" in a) {
      if (memberDomainOf(row) === undefined) {
        ctx.issues.push({
          path: `actions.${name}.set`,
          message: `actions.${name}: toggleMember requires a multi-select setting, got "${a.set}"`,
          line: findKeyLine(ctx.source, ["actions", name, "set"]),
        });
      }
      continue;
    }
    if (row !== undefined) {
      checkSettingWrites(ctx, name, a, row, optionDomains);
    }
  }
  // [LAW:no-silent-failure] A `do` action's members resolve against the merged
  // action table, like every other action reference. Two shapes are refused
  // here rather than realized wrongly. A member that is itself a `do` gains
  // nothing a flat list would not say, and admitting it would admit a cycle.
  // A follower that takes its value from the template would be handed the
  // head's display as that value, since only the head is bound one. A member
  // listed twice is a typo either way: a cycle realized twice against one
  // render's state toggles once, a stepper twice steps twice.
  for (const [name, a] of subjects(cfg.actions, subject)) {
    if (!("do" in a)) continue;
    a.do.forEach((member, i) => {
      const target = Object.prototype.hasOwnProperty.call(cfg.actions, member)
        ? cfg.actions[member]!
        : undefined;
      const problem =
        target === undefined
          ? `references unknown action "${member}"`
          : "do" in target
            ? `"${member}" is itself a do action — list its members here instead`
            : a.do.indexOf(member) !== i
              ? `"${member}" is listed twice — each member fires once per click`
              : i > 0 && actionBindsTemplateValue(target)
                ? `"${member}" takes its value from the template, so it can only be the first member — only the first receives the template's value`
                : undefined;
      if (problem !== undefined) {
        ctx.issues.push({
          path: `actions.${name}.do`,
          message: `actions.${name} do: ${problem}`,
          line: findKeyLine(ctx.source, ["actions", name, "do"]),
        });
      }
    });
  }
  // [LAW:no-silent-failure] A gesture's target resolves against the merged
  // action table, as a `do` member does. A target that takes its value from
  // the template is refused: the gesture's link is drawn beside the region's
  // own and binds no display of its own, so it would write the region's.
  for (const [name, a] of subjects(cfg.actions, subject)) {
    for (const [gesture, member] of Object.entries(a.on ?? {})) {
      const target = Object.prototype.hasOwnProperty.call(cfg.actions, member)
        ? cfg.actions[member]!
        : undefined;
      const problem =
        target === undefined
          ? `references unknown action "${member}"`
          : bindsTemplateValue(cfg.actions, target) &&
              !bindsTemplateValue(cfg.actions, a)
            ? `"${member}" takes its value from the template, and ${name} binds none to give it`
            : undefined;
      if (problem !== undefined) {
        ctx.issues.push({
          path: `actions.${name}.on.${gesture}`,
          message: `actions.${name} on ${gesture}: ${problem}`,
          line: findKeyLine(ctx.source, ["actions", name, "on", gesture]),
        });
      }
    }
  }
  // [LAW:no-silent-failure] The variable that says why an action cannot act
  // is declared: an undeclared one would read as "can act" everywhere.
  for (const [name, a] of subjects(cfg.actions, subject)) {
    if (
      a.unavailable === undefined ||
      Object.hasOwn(cfg.variables, a.unavailable)
    )
      continue;
    ctx.issues.push({
      path: `actions.${name}.unavailable`,
      message: `actions.${name} unavailable names "${a.unavailable}", which is not a declared variable: it names the variable whose value says why the action cannot act, "" where it can`,
      line: findKeyLine(ctx.source, ["actions", name, "unavailable"]),
    });
  }
  // [LAW:types-are-the-program] A `run` refreshes only declared sources:
  // superseding — pending from the click until the program exits — is built
  // for a source alone, so any other name is refused here, naming it.
  for (const [name, a] of subjects(cfg.actions, subject)) {
    if (!("run" in a)) continue;
    for (const ref of a.refreshes) {
      const decl = Object.hasOwn(cfg.variables, ref)
        ? cfg.variables[ref]
        : undefined;
      if (decl?.kind === "source") continue;
      ctx.issues.push({
        path: `actions.${name}.refreshes`,
        message: `actions.${name} refreshes "${ref}", which ${decl === undefined ? "is not declared" : `is a ${decl.kind} variable`}: a run refreshes only a declared source (by its full name, <scope>.<plugin>.<source> where the scope is plugins or repo; a plugin names its own sources bare)`,
        line: findKeyLine(ctx.source, ["actions", name, "refreshes"]),
      });
    }
  }
  // [LAW:no-silent-failure] A `persist`/`reset` target must name a REAL
  // Globals field OR a declared segment's `palette` (candybar-config-engine-
  // 71o.6 — `segments.<name>.palette`, parsed by the one shared authority in
  // persist-target.ts) — the loader's structural pass (loader/actions.ts)
  // only proves the key is non-empty/slash-free, the same shape a `set` key
  // needs for the wire, but a persist/reset key additionally has to land
  // somewhere real. Catching a typo (`persist: "pallete"`) or a dangling
  // segment name here turns a confusing click-time "registration invariant
  // broken" error into a clear load-time one naming the actual allowed
  // targets — the same species of fix as the `from` domain check just above.
  for (const [name, a] of subjects(cfg.actions, subject)) {
    const key = "persist" in a ? a.persist : "reset" in a ? a.reset : null;
    if (key === null) continue;
    const discriminator = "persist" in a ? "persist" : "reset";
    const target = parsePersistTarget(key);
    if (target === null) {
      const removed = removedGlobalPointer(key);
      ctx.issues.push({
        path: `actions.${name}.${discriminator}`,
        message:
          removed !== undefined
            ? `actions.${name}: the globals field "${key}" was removed: ${removed}`
            : `actions.${name}: "${key}" is not a config globals field (have: ${listGlobalsFieldNames().join(", ")}), a "segments.<name>.palette" target, a "presets.<name>.globals.<field>" target, a "themeDefaults.<theme>.<shade|variation|style>" target, or a "presets.<name>.root" target`,
        line: findKeyLine(ctx.source, ["actions", name, discriminator]),
      });
      continue;
    }
    // [LAW:single-enforcer] The arm-pairing check in both directions: a
    // tree op names a preset-root target (checkPresetRootTarget rejects the
    // absence), and only a preset-root target takes a tree op — otherwise
    // the click's own "not a presets.<name>.root target" is the first sign.
    const treeOps = TREE_OP_ARMS.filter((arm) => arm in a);
    if (target.scope !== "preset-root" && treeOps.length > 0) {
      ctx.issues.push({
        path: `actions.${name}.${discriminator}`,
        message: `actions.${name}: "${key}" is not a "presets.<name>.root" target — ${treeOps.map((arm) => `"${arm}"`).join("/")} is a tree op and applies only to one`,
        line: findKeyLine(ctx.source, ["actions", name, discriminator]),
      });
      continue;
    }
    if (target.scope === "preset-root") {
      checkPresetRootTarget(
        ctx,
        cfg,
        name,
        discriminator,
        key,
        target.preset,
        a,
      );
      continue;
    }
    if (
      target.scope === "preset-globals" &&
      !presetNames(cfg.presets).includes(target.preset)
    ) {
      ctx.issues.push({
        path: `actions.${name}.${discriminator}`,
        message: `actions.${name}: "${key}" names preset "${target.preset}" which is not declared (have: ${presetNames(cfg.presets).join(", ")})`,
        line: findKeyLine(ctx.source, ["actions", name, discriminator]),
      });
      continue;
    }
    if (
      target.scope === "theme-default" &&
      !ctx.allowedPalettes.has(target.theme)
    ) {
      ctx.issues.push({
        path: `actions.${name}.${discriminator}`,
        message: `actions.${name}: "${key}" names theme "${target.theme}" which is not installed${retiredThemeNote(target.theme)} (have ${oneOf([...ctx.allowedPalettes].sort())})`,
        line: findKeyLine(ctx.source, ["actions", name, discriminator]),
      });
      continue;
    }
    if (target.scope !== "segment-palette") continue;
    if (!Object.prototype.hasOwnProperty.call(cfg.segments, target.segment)) {
      ctx.issues.push({
        path: `actions.${name}.${discriminator}`,
        message: `actions.${name}: "${key}" names segment "${target.segment}" which is not declared (have segments: ${Object.keys(cfg.segments).join(", ")})${renamedHint(target.segment)}`,
        line: findKeyLine(ctx.source, ["actions", name, discriminator]),
      });
    }
  }
  // For each variable's template/cache.key, every dotted ref must exist
  // (full path OR a prefix that matches an existing variable's namespace).
  for (const [name, v] of subjects(cfg.variables, subject)) {
    checkVarRefs(ctx, `variables.${name}`, v, templateScope);
    const retired = retiredVariableMessage(name);
    if (retired !== undefined) {
      ctx.issues.push({
        path: `variables.${name}`,
        message: retired,
        line: findKeyLine(ctx.source, ["variables", name]),
      });
    }
  }

  for (const [segName, seg] of subjects(cfg.segments, subject)) {
    // [LAW:one-source-of-truth] Segment templates check against the SAME
    // templateScope as everything else — segment locals resolve via the
    // namespaced segName.varName form only, exactly as the runtime store
    // keys them. The segment name is passed purely as a diagnostic hint: a
    // bare ref to an own local is rejected with a message naming the
    // namespaced form the author should write.
    if (seg.vars) {
      for (const [vName, vDecl] of Object.entries(seg.vars)) {
        checkVarRefs(
          ctx,
          `segments.${segName}.vars.${vName}`,
          vDecl,
          templateScope,
          segName,
        );
      }
    }
    // [LAW:locality-or-seam] Variable refs AND `{{ action }}`/`{{ picker }}` refs
    // are checked across EVERY template-bearing field, not just `template` —
    // bg/fg/when are templates too, so an unknown ref in them is a load error, not
    // a render-time surprise. Same existence-check shape as layout→segments; runs
    // on the merged config so a segment can reference a default-provided action.
    // [LAW:one-source-of-truth] A segment's own templates also read
    // `.settings.<name>` — the placement's value for each setting the
    // segment declares, and nothing else under that name.
    const settings = settingsOf(seg);
    checkSettingOrder(ctx, segName, settings);
    // [LAW:one-source-of-truth] A segment's own `partials` are visible to its
    // own `{{ template "name" ctx }}`/action-ref checks, same as a helper —
    // candybar-templates-zh8b.53s's compile scopes them the same way (chained
    // onto the shared helpers Defines, parsed only for this segment). Never
    // merged into the SHARED templateScope passed to other segments or nodes.
    // [LAW:no-silent-failure] A partial named the same as a global helper is
    // rejected here, loudly, at load — never let through as a silent shadow.
    // `registerDslConfig`'s compile chains a segment's partials onto the
    // SAME Defines chain the helper already occupies (render.ts), and that
    // chain's redefinition check throws uncaught for a reused name; this
    // check is what keeps that throw from ever reaching a config this pass
    // already called clean.
    if (seg.partials !== undefined) {
      for (const name of Object.keys(seg.partials)) {
        if (!Object.hasOwn(templateScope.helpers, name)) continue;
        ctx.issues.push({
          path: `segments.${segName}.partials.${name}`,
          message: `segments.${segName}.partials.${name} reuses the name of a global helper (helpers.${name}) — partials and helpers share one define chain, so pick a name no helper already uses`,
          line: findKeyLine(ctx.source, [
            "segments",
            segName,
            "partials",
            name,
          ]),
        });
      }
    }
    const segHelpers =
      seg.partials === undefined
        ? templateScope.helpers
        : { ...templateScope.helpers, ...seg.partials };
    const segScope = withSettingsScope(
      { ...templateScope, helpers: segHelpers },
      settings,
    );
    for (const field of SEGMENT_TEMPLATE_FIELDS) {
      const tpl = seg[field];
      if (typeof tpl !== "string") continue;
      checkTemplateRefs(ctx, `segments.${segName}.${field}`, tpl, segScope, {
        segCtx: segName,
        settings,
        partials: seg.partials,
      });
      checkActionRefs(
        ctx,
        cfg,
        `segments.${segName}.${field}`,
        tpl,
        findKeyLine(ctx.source, ["segments", segName, field]),
        segHelpers,
        { name: segName, partials: seg.partials },
      );
    }
  }

  // depends_on lists must point at declared variables — checked against the
  // SAME templateScope as template refs, since both resolve against the one
  // runtime store. The segment name is a diagnostic hint only, never a
  // resolution rule, exactly as for templates.
  for (const [name, v] of subjects(cfg.variables, subject)) {
    checkDependsOn(ctx, `variables.${name}`, v, templateScope);
    checkPolicyInstant(ctx, `variables.${name}`, v, cfg);
  }
  checkRuleSlotReads(ctx, cfg);
  for (const [segName, seg] of subjects(cfg.segments, subject)) {
    if (!seg.vars) continue;
    for (const [vName, vDecl] of Object.entries(seg.vars)) {
      checkDependsOn(
        ctx,
        `segments.${segName}.vars.${vName}`,
        vDecl,
        templateScope,
        segName,
      );
      checkPolicyInstant(ctx, `segments.${segName}.vars.${vName}`, vDecl, cfg);
    }
  }
}
