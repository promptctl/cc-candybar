import { clickValue } from "../../click/wire-value.js";
// [LAW:one-source-of-truth] The ONE layout authoring surface is the A-grammar
// (a bare string = segment ref; { seg, when? } = segment ref with predicate;
// { h: [...], when? } = horizontal container; { v: [...], when? } = vertical
// container; { kind: "group", … } = collapsible group). Every other shape
// is an ordinary unknown node or key [LAW:no-silent-failure].
//
// [LAW:types-are-the-program] The node grammar is DATA schemas interpreted by the
// generic `record` engine: each arm's shape is a FieldSpecMap, each bespoke
// message lives on its field spec as data. The two things the generic engine does
// NOT own stay local: the kind-dispatch (a node folds object-guard / missing-kind
// / unknown-kind into one bespoke message and pins its line to `root`, unlike the
// generic taggedUnion's per-failure messages), and the degenerate-node recovery
// (a node never drops to null; it recovers so traversal keeps collecting issues —
// parseDslConfig throws once any issue exists, so the fallback never renders). The
// recursion (a container's children are nodes) crosses through `lazy`, the engine's
// recursion seam, so the child-list field is data that points back at the node
// parser without a temporal-dead-zone crash at module load.

import {
  DIRECTIONS,
  type ContainerNode,
  type GroupSugarDecl,
  type Direction,
  type InsertCell,
  type LayoutNode,
  type RawDslConfig,
  type Root,
  type RootFragment,
  type UnresolvedSegmentDecl,
  type SegmentNode,
  type SettingValue,
  type VariableDecl,
} from "../dsl-types.js";
import { placementIdSpec, placementSettingsSpec } from "./settings.js";
import { ROW_NAME_RE } from "../root.js";
import type { ActionDecl } from "../action.js";
import {
  DISTRIBUTION_NAMES,
  type DistributionName,
} from "../../themes/decor.js";
import {
  DISCLOSURE_CLOSED,
  disclosureCycleAction,
  disclosureNode,
  disclosureStateVar,
  disclosureTrigger,
} from "../disclosure.js";
import {
  DISCLOSURE_GLYPH_CLOSED,
  DISCLOSURE_GLYPH_OPEN,
} from "../glyph-library.js";
import { findKeyLine } from "./diagnostics.js";
import { reservedNamespaceCollisions } from "./reserved-namespace.js";
import { GROUP_NS, isReservedName } from "../reserved-names.js";
import { LAYER_ROLES, type LayerRole } from "../layer-role.js";
import { LEVEL_KEY, draws, levelMember } from "../view-level.js";
import {
  describeType,
  describeValue,
  isPlainObject,
  lazy,
  optionalBooleanSpec,
  optionalEnumSpec,
  optionalStringSpec,
  record,
  recordJson,
  requireString,
  type FieldSpec,
  type JsonNode,
  type Mutable,
  type RecordSchema,
  type ValidateCtx,
} from "./validate-core.js";

// [LAW:types-are-the-program] The recursion seam for EMIT: a container's children
// are LayoutNodes, so the node schema must reference itself. JSON Schema breaks
// the cycle with a named definition + `$ref` — the structural analogue of the
// `lazy` thunk that breaks the parse-time cycle. The emitter publishes the node
// schema at this path; `childrenSpec` and the top-level `root` both point here.
export const LAYOUT_NODE_REF = "#/definitions/LayoutNode";
export const LAYOUT_NODE_DEF_NAME = "LayoutNode";
// The definition a `root:` (top-level or a preset's) is validated against: a
// whole tree (the node definition above) or a `{ rows }` map of named nodes.
export const ROOT_FRAGMENT_REF = "#/definitions/RootFragment";
export const ROOT_FRAGMENT_DEF_NAME = "RootFragment";

// ─── Root node grammar (`root`) ──────────────────────────────────────────────

// [LAW:dataflow-not-control-flow] On a fundamental shape error (non-object node or
// unknown kind) the dispatch returns a degenerate node so traversal continues
// collecting issues — parseDslConfig throws once any issue exists, so the fallback
// never renders. This is the recovery shape the generic `record`/union engines do
// NOT own (they drop to null); it stays local as a separate pass over the engine.
const EMPTY_VERTICAL_NODE: LayoutNode = {
  kind: "container",
  direction: "vertical",
  children: [],
};

// [LAW:types-are-the-program] A node's `kind` is a literal the dispatch has already
// validated; as a record field it is included (so the unknown-key rejection allows
// it) and yields the literal back. It can never be absent or wrong here — the
// dispatch routes to this arm only on an exact kind match.
// `required: true` though parse never fails — it's mandatory in the emitted
// schema (the const discriminator), a no-op for `fields`. See `cellsSegmentsSpec`.
function literalSpec<V extends string>(value: V): FieldSpec<V> {
  return { required: true, json: { const: value }, parse: () => value };
}

// [LAW:dataflow-not-control-flow] A segment node's `name`: present-non-empty-string
// → the name; anything else → the bespoke issue plus a `""` fallback (NOT a drop),
// so the node recovers and traversal continues. The fallback IS the value (never
// undefined), so the record always keeps the field.
function segmentNameSpec(): FieldSpec<string> {
  return {
    // Mandatory in the schema (a missing/empty name pushes an issue → throw); the
    // parse recovers to "" so it's a no-op for `fields`. See `cellsSegmentsSpec`.
    required: true,
    json: { type: "string" },
    parse: (ctx, path, field, raw) => {
      const v = raw[field];
      if (typeof v === "string" && v.length > 0) return v;
      ctx.issues.push({
        path: `${path}.${field}`,
        message: `a segment node must have a non-empty "name" (a segment name), got ${describeValue(v)}`,
        line: findKeyLine(ctx.source, ["root"]),
      });
      return "";
    },
  };
}

// [LAW:one-source-of-truth] Valid directions come from the DIRECTIONS list — the
// same set the renderer projects. An invalid/absent direction recovers to
// `vertical` (the node is never dropped) plus the bespoke issue. Distinct from the
// generic `optionalEnumSpec`, which OMITS on invalid; a container's `direction` is
// required, so it must recover to a value, not vanish.
function directionSpec(): FieldSpec<Direction> {
  return {
    // Mandatory in the schema (a missing/invalid direction pushes an issue →
    // throw); the parse recovers to "vertical", a no-op for `fields`. See
    // `cellsSegmentsSpec`.
    required: true,
    json: { enum: [...DIRECTIONS] },
    parse: (ctx, path, field, raw) => {
      const v = raw[field];
      if (
        typeof v === "string" &&
        (DIRECTIONS as readonly string[]).includes(v)
      ) {
        return v as Direction;
      }
      ctx.issues.push({
        path: `${path}.${field}`,
        message: `a container "direction" must be one of: ${DIRECTIONS.join(", ")} (got ${JSON.stringify(v)})`,
        line: findKeyLine(ctx.source, ["root"]),
      });
      return "vertical";
    },
  };
}

// [LAW:decomposition] A container's `children` are themselves nodes — the one
// recursive field. It recovers to `[]` on a non-array value (the node is kept),
// and otherwise maps each child through the node parser. The parser is referenced
// through `lazy` so this spec can live inside CONTAINER_SCHEMA as data that points
// back at `validateRoot` without a temporal-dead-zone read at module load.
function childrenSpec(
  node: (ctx: ValidateCtx, path: string, raw: unknown) => LayoutNode,
): FieldSpec<readonly LayoutNode[]> {
  return {
    // Mandatory in the schema (a missing/non-array `children` pushes an issue →
    // throw); the parse recovers to [], a no-op for `fields`. See `cellsSegmentsSpec`.
    required: true,
    // [LAW:one-source-of-truth] The recursive field points at the node definition
    // via `$ref` — emit's analogue of the `lazy` thunk that defers the parse-time
    // self-reference. The runtime recursion and the schema recursion break the
    // same cycle, declared in one place.
    json: { type: "array", items: { $ref: LAYOUT_NODE_REF } },
    parse: (ctx, path, field, raw) => {
      const v = raw[field];
      if (!Array.isArray(v)) {
        ctx.issues.push({
          path: `${path}.${field}`,
          message: `a container must have a "children" array of layout nodes, got ${describeType(v)}`,
          line: findKeyLine(ctx.source, ["root"]),
        });
        return [];
      }
      return v.map((child, i) => node(ctx, `${path}.${field}[${i}]`, child));
    },
  };
}

// [LAW:types-are-the-program] The AUTHORABLE segment node: `opens` — the
// disclosure body a trigger hangs (candybar-render-ai7.9) — and `lead` /
// `trail` — edit mode's configure and remove buttons — and `drafts` — configure mode's unsaved
// values — and `insertedBy` — the merge's stamp on an inserted cell — are
// deliberately not fields here. Records reject unknown keys, so
// a config spelling one is a load error, and `disclosureNode` (src/config/disclosure.ts) stays the only
// producer of a body. The Omit is the statement, checked by the field map.
const SEGMENT_NODE_SCHEMA: RecordSchema<
  Omit<SegmentNode, "opens" | "lead" | "trail" | "drafts" | "insertedBy">
> = {
  noun: "layout-node key",
  fields: {
    kind: literalSpec("segment"),
    name: segmentNameSpec(),
    when: optionalStringSpec(),
    id: placementIdSpec(),
    settings: placementSettingsSpec(),
  },
};

// [LAW:one-source-of-truth] The one spec for a placer's `distribution` field —
// the container arms and the group body all validate through it, against the
// same DISTRIBUTION_NAMES the render resolves by, so an unknown name is a load
// error listing exactly the names a render would accept.
const distributionSpec = (): FieldSpec<DistributionName> =>
  optionalEnumSpec(DISTRIBUTION_NAMES);

// [LAW:types-are-the-program] The AUTHORABLE container: `unit` — edit chrome's
// mark on the one place a content cell and its affordances share — is not a
// field here, so a config spelling it is a load error, as for a segment's
// synthesis-only fields above.
const CONTAINER_SCHEMA: RecordSchema<Omit<ContainerNode, "unit">> = {
  noun: "layout-node key",
  fields: {
    kind: literalSpec("container"),
    direction: directionSpec(),
    children: childrenSpec(lazy(() => validateRoot)),
    when: optionalStringSpec(),
    distribution: distributionSpec(),
  },
};

// ─── Option A shape grammar (seg / h / v) ────────────────────────────────────

// [LAW:types-are-the-program] The terse bijective spellings of the canonical
// tree: a bare string names a segment; an object with exactly one of "seg",
// "h", or "v" spells a segment-ref-with-predicate, a horizontal container, or
// a vertical container respectively. Every legal canonical node is expressible;
// no illegal one is — bijectivity is the acceptance test. The key-count check
// (exactly one of seg/h/v) is the dispatch-level invariant that makes the wrong
// arm unrepresentable as a valid parse. [LAW:single-enforcer] — the loader is
// the sole enforcer; the JSON Schema emitter mirrors it, but the loader's exit
// code is the truth.

interface SegArmNode {
  readonly seg: string;
  readonly when?: string;
  readonly id?: string;
  readonly settings?: Readonly<Record<string, SettingValue>>;
}

function segArmSpec(): FieldSpec<string> {
  return {
    required: true,
    json: { type: "string" },
    parse: (ctx, path, field, raw) => {
      const v = raw[field];
      if (typeof v === "string" && v.length > 0) return v;
      ctx.issues.push({
        path: `${path}.${field}`,
        message: `a "seg" node must have a non-empty segment name, got ${describeValue(v)}`,
        line: findKeyLine(ctx.source, [...path.split("."), field]),
      });
      return "";
    },
  };
}

const SEG_ARM_SCHEMA: RecordSchema<SegArmNode> = {
  noun: "layout-node key",
  fields: {
    seg: segArmSpec(),
    when: optionalStringSpec(),
    id: placementIdSpec(),
    settings: placementSettingsSpec(),
  },
};

interface HArmNode {
  readonly h: readonly LayoutNode[];
  readonly when?: string;
  readonly distribution?: DistributionName;
}

const H_ARM_SCHEMA: RecordSchema<HArmNode> = {
  noun: "layout-node key",
  fields: {
    h: childrenSpec(lazy(() => validateRoot)),
    when: optionalStringSpec(),
    distribution: distributionSpec(),
  },
};

interface VArmNode {
  readonly v: readonly LayoutNode[];
  readonly when?: string;
  readonly distribution?: DistributionName;
}

const V_ARM_SCHEMA: RecordSchema<VArmNode> = {
  noun: "layout-node key",
  fields: {
    v: childrenSpec(lazy(() => validateRoot)),
    when: optionalStringSpec(),
    distribution: distributionSpec(),
  },
};

// ─── validateRoot ────────────────────────────────────────────────────────────

// [LAW:locality-or-seam] The boundary that turns the raw `root` grammar into a
// validated LayoutNode tree. STRUCTURAL only — whether a segment name resolves and
// whether a `when` ref exists are cross-ref concerns (validateCrossReferences runs
// on the MERGED config, so a node can name default-provided segments).
//
// [LAW:dataflow-not-control-flow] The `kind` discriminator selects the arm; an
// unknown kind is rejected, never coerced. Object-guard and unknown-kind fold into
// one bespoke message each (pinned to the `root` line) — the local dispatch the
// generic taggedUnion does not express. A `const` (not a hoisted function) so the
// `lazy` thunk inside CONTAINER_SCHEMA defers reading it; reading it eagerly there
// would be a temporal-dead-zone crash.
export const validateRoot = (
  ctx: ValidateCtx,
  path: string,
  raw: unknown,
): LayoutNode => {
  // [LAW:types-are-the-program] A bare string is the terse segment-ref spelling.
  // Checked before the object guard so the "not an object" error does not fire
  // on a valid input.
  if (typeof raw === "string") {
    if (raw.length === 0) {
      ctx.issues.push({
        path,
        message: `a bare-string layout node must be a non-empty segment name`,
        line: findKeyLine(ctx.source, ["root"]),
      });
      return EMPTY_VERTICAL_NODE;
    }
    return { kind: "segment", name: raw };
  }
  if (!isPlainObject(raw)) {
    ctx.issues.push({
      path,
      message: `a layout node must be a string (segment name) or an object with "kind" / "seg" / "h" / "v", got ${describeType(raw)}`,
      line: findKeyLine(ctx.source, ["root"]),
    });
    return EMPTY_VERTICAL_NODE;
  }
  if (raw.kind === "container") {
    return record(ctx, CONTAINER_SCHEMA, path, raw) ?? EMPTY_VERTICAL_NODE;
  }
  if (raw.kind === "segment") {
    return record(ctx, SEGMENT_NODE_SCHEMA, path, raw) ?? EMPTY_VERTICAL_NODE;
  }
  if (raw.kind === "group") {
    const group = record(ctx, GROUP_SCHEMA, path, raw);
    if (group === null) return EMPTY_VERTICAL_NODE;
    // Collected for the post-walk synthesis pass (state var + cycle action +
    // toggle segment); the node itself lowers to the canonical grammar here.
    ctx.groups.push({
      name: group.name,
      label: group.label,
      ...(group.open !== undefined && { open: group.open }),
      ...(group.direction !== undefined && { direction: group.direction }),
      ...(group.key !== undefined && { key: group.key }),
      ...(group.level !== undefined && { level: group.level }),
      ...(group.bg !== undefined && { bg: group.bg }),
      ...(group.fg !== undefined && { fg: group.fg }),
      ...(group.when !== undefined && { when: group.when }),
      path,
    });
    return lowerGroup(group);
  }
  // [LAW:types-are-the-program] Option A terse arms: exactly one of "seg" / "h"
  // / "v". Two or more present is an illegal state; zero means the object has
  // neither a valid "kind" nor a valid terse arm — both are loud rejections.
  const hasH = "h" in raw;
  const hasV = "v" in raw;
  const hasSeg = "seg" in raw;
  const armCount = (hasH ? 1 : 0) + (hasV ? 1 : 0) + (hasSeg ? 1 : 0);
  if (armCount > 1) {
    const present = (["seg", "h", "v"] as const).filter((k) => k in raw);
    ctx.issues.push({
      path,
      message: `a layout node may have exactly one of "seg", "h", or "v" — got ${present.map((k) => `"${k}"`).join(" and ")} together`,
      line: findKeyLine(ctx.source, ["root"]),
    });
    return EMPTY_VERTICAL_NODE;
  }
  if (hasSeg) {
    const arm = record(ctx, SEG_ARM_SCHEMA, path, raw);
    if (arm === null) return EMPTY_VERTICAL_NODE;
    return {
      kind: "segment",
      name: arm.seg,
      ...(arm.when !== undefined && { when: arm.when }),
      ...(arm.id !== undefined && { id: arm.id }),
      ...(arm.settings !== undefined && { settings: arm.settings }),
    };
  }
  if (hasH) {
    const arm = record(ctx, H_ARM_SCHEMA, path, raw);
    if (arm === null) return EMPTY_VERTICAL_NODE;
    return {
      kind: "container",
      direction: "horizontal",
      children: arm.h,
      ...(arm.when !== undefined && { when: arm.when }),
      ...(arm.distribution !== undefined && { distribution: arm.distribution }),
    };
  }
  if (hasV) {
    const arm = record(ctx, V_ARM_SCHEMA, path, raw);
    if (arm === null) return EMPTY_VERTICAL_NODE;
    return {
      kind: "container",
      direction: "vertical",
      children: arm.v,
      ...(arm.when !== undefined && { when: arm.when }),
      ...(arm.distribution !== undefined && { distribution: arm.distribution }),
    };
  }
  ctx.issues.push({
    path: `${path}.kind`,
    message: `a layout node "kind" must be "container", "segment", or "group", or use the terse A-grammar: a bare string, or an object with "seg", "h", or "v" (got ${JSON.stringify(raw.kind)})`,
    line: findKeyLine(ctx.source, ["root"]),
  });
  return EMPTY_VERTICAL_NODE;
};

// ─── Root fragment (`root:` — a whole tree or a `{ rows }` map) ──────────────

// [LAW:types-are-the-program] The rows map: name → node, each name an
// identifier (ROW_NAME_RE — never integer-like, so authoring order survives the
// by-name spread) and each value any layout node. A bad name is a loud issue
// and the row is dropped from the recovery value; parseDslConfig throws once
// any issue exists, so the recovery never renders.
function rowsSpec(): FieldSpec<Root["rows"]> {
  return {
    required: true,
    json: {
      type: "object",
      propertyNames: { pattern: ROW_NAME_RE.source },
      additionalProperties: { $ref: LAYOUT_NODE_REF },
    },
    parse: (ctx, path, field, raw) => {
      const v = raw[field];
      if (!isPlainObject(v)) {
        ctx.issues.push({
          path: `${path}.${field}`,
          message: `"rows" must be an object of row name → layout node, got ${describeType(v)}`,
          line: findKeyLine(ctx.source, [...path.split("."), field]),
        });
        return {};
      }
      const rows: Record<string, LayoutNode> = {};
      for (const [name, node] of Object.entries(v)) {
        if (!ROW_NAME_RE.test(name)) {
          ctx.issues.push({
            path: `${path}.${field}.${name}`,
            message: `row name "${name}" must be an identifier (letters, digits, _; not starting with a digit) — it names the row in the config file and merges by name over the bundled default's rows`,
            line: findKeyLine(ctx.source, [...path.split("."), field, name]),
          });
          continue;
        }
        rows[name] = validateRoot(ctx, `${path}.${field}.${name}`, node);
      }
      return rows;
    },
  };
}

const ROWS_SCHEMA: RecordSchema<Root> = {
  noun: "root key",
  fields: {
    rows: rowsSpec(),
    when: optionalStringSpec(),
    distribution: distributionSpec(),
  },
};

// [LAW:types-are-the-program] The two intents a `root:` can spell, dispatched
// on the shape the author wrote: a `{ rows }` object is the by-name fragment,
// anything else is a whole tree through the node grammar above. A `rows`
// object nested INSIDE a node is not a fragment and falls to validateRoot's
// own rejection — rows merge at a root, never at a container.
export function validateRootFragment(
  ctx: ValidateCtx,
  path: string,
  raw: unknown,
): RootFragment {
  if (isPlainObject(raw) && "rows" in raw) {
    return record(ctx, ROWS_SCHEMA, path, raw) ?? { rows: {} };
  }
  return validateRoot(ctx, path, raw);
}

// [LAW:one-source-of-truth] The RootFragment definition: the anyOf of exactly
// the two arms `validateRootFragment` dispatches over, each derived from the
// schema the validator interprets.
export function rootFragmentJson(): JsonNode {
  return { anyOf: [{ $ref: LAYOUT_NODE_REF }, recordJson(ROWS_SCHEMA)] };
}

// ─── Insert (`insert:` — cells beside placements the bar already has) ───────

interface InsertArm {
  readonly seg: string;
  readonly id?: string;
  readonly before?: string;
  readonly after?: string;
}

// [LAW:one-source-of-truth] A cell is the seg arm's own `seg` and `id` fields
// (the same specs, so the same name and id rules) plus exactly one side.
const INSERT_SCHEMA: RecordSchema<InsertArm> = {
  noun: "insert key",
  fields: {
    seg: segArmSpec(),
    id: placementIdSpec(),
    before: optionalStringSpec(),
    after: optionalStringSpec(),
  },
};

// [LAW:parse-dont-validate] `insert:` → InsertCells, each carrying its side
// as a discriminant rather than two optional anchors. A malformed entry is an
// issue at `insert.<i>`; parseDslConfig throws once any issue exists.
export function validateInsert(
  ctx: ValidateCtx,
  raw: unknown,
  // The file being parsed, stamped on every cell with the cell's own path.
  file: string,
): readonly InsertCell[] {
  if (!Array.isArray(raw)) {
    ctx.issues.push({
      path: "insert",
      message: `"insert" must be a list of cells like { seg: "name", after: "placement" }, got ${describeType(raw)}`,
      line: findKeyLine(ctx.source, ["insert"]),
    });
    return [];
  }
  return raw.flatMap((entry: unknown, i): InsertCell[] => {
    const path = `insert.${i}`;
    const arm = record(ctx, INSERT_SCHEMA, path, entry);
    if (arm === null) return [];
    const sides = (["before", "after"] as const).filter(
      (side) => arm[side] !== undefined,
    );
    // Lines are found only for an issue: the lookup parses the document.
    if (sides.length !== 1) {
      ctx.issues.push({
        path,
        message: `an insert cell names exactly one of "before" or "after" (the placement id it sits beside), got ${sides.length === 0 ? "neither" : "both"}`,
        line: findKeyLine(ctx.source, path.split(".")),
      });
      return [];
    }
    // [LAW:no-silent-failure] A reserved name is chrome — the settings door,
    // a group's toggle, edit mode's own cells — placed by the bar itself; a
    // cell naming one would place nothing a layer can mean.
    if (isReservedName(arm.seg)) {
      ctx.issues.push({
        path: `${path}.seg`,
        message: `an insert cell places a segment, and "${arm.seg}" is the bar's own chrome — name a segment instead`,
        line: findKeyLine(ctx.source, [...path.split("."), "seg"]),
      });
      return [];
    }
    const relation = sides[0]!;
    const anchor = arm[relation]!;
    // [LAW:no-silent-failure] The same holds for an anchor: chrome is placed
    // by the bar itself, after layers' cells are, so a cell beside it has no
    // place to land.
    if (isReservedName(anchor)) {
      ctx.issues.push({
        path: `${path}.${relation}`,
        message: `an insert cell sits beside a placement, and "${anchor}" is the bar's own chrome — anchor on a placement id instead`,
        line: findKeyLine(ctx.source, [...path.split("."), relation]),
      });
      return [];
    }
    return [
      {
        seg: arm.seg,
        ...(arm.id !== undefined && { id: arm.id }),
        anchor,
        relation,
        by: { file, entry: path },
      },
    ];
  });
}

export function insertJson(): JsonNode {
  return {
    type: "array",
    // [LAW:single-enforcer] The loader's exactly-one-side rule, mirrored.
    items: {
      ...recordJson(INSERT_SCHEMA),
      oneOf: [{ required: ["before"] }, { required: ["after"] }],
    },
    description:
      "Cells this file adds beside placements the bar it merges over already has: each { seg, id?, before | after: <placement id> }",
  };
}

// ─── Group sugar (`kind: "group"`) ───────────────────────────────────────────

// [LAW:one-source-of-truth] The closed sentinel and ▸/▾ glyphs are the shared
// disclosure primitive (src/config/disclosure.ts) — a group is one of its two
// body-kinds, so it reuses DISCLOSURE_CLOSED / DISCLOSURE_GLYPH_* rather than
// keeping a second copy that could drift from the menu's. Group names are
// forbidden from equaling the sentinel, so a cycle's two members are distinct.

// [LAW:one-source-of-truth] A group name is spliced into the synthesized
// `when` predicate and toggle template as `.groups.<name>`, so it shares
// ROW_NAME_RE — the identifier constraint every spliced name carries.
function groupNameSpec(): FieldSpec<string> {
  return {
    required: true,
    json: { type: "string", pattern: ROW_NAME_RE.source },
    parse: (ctx, path, field, raw) => {
      const v = raw[field];
      if (
        typeof v !== "string" ||
        !ROW_NAME_RE.test(v) ||
        v === DISCLOSURE_CLOSED
      ) {
        ctx.issues.push({
          path: `${path}.${field}`,
          message: `a group "name" must be an identifier (letters, digits, _; not starting with a digit) and not the reserved "${DISCLOSURE_CLOSED}", got ${describeValue(v)}`,
          line: findKeyLine(ctx.source, ["root"]),
        });
        return undefined;
      }
      return v;
    },
  };
}

// [LAW:single-enforcer] A group's optional shared `key` is a SessionState key —
// the same non-empty/slash-free wire shape the action loader's `set` key
// enforces, restated here because the group synthesizes that `set`.
function groupKeySpec(): FieldSpec<string> {
  return {
    required: false,
    json: clickValue.json,
    parse: (ctx, path, field, raw) => {
      const v = raw[field];
      if (v === undefined) return undefined;
      if (typeof v !== "string" || clickValue.parse(v) === null) {
        ctx.issues.push({
          path: `${path}.${field}`,
          message: `a group "key" ${clickValue.rule} (a SessionState key), got ${describeValue(v)}`,
          line: findKeyLine(ctx.source, ["root"]),
        });
        return undefined;
      }
      // [LAW:single-enforcer] The level key is held by level groups alone,
      // whose rules (a file the level draws, starting closed) are checked
      // where `level` is.
      if (v === LEVEL_KEY) {
        ctx.issues.push({
          path: `${path}.${field}`,
          message: `a group "key" cannot be the level key "${LEVEL_KEY}" — a group that asks for a level declares "level" instead`,
          line: findKeyLine(ctx.source, ["root"]),
        });
        return undefined;
      }
      return v;
    },
  };
}

// [LAW:types-are-the-program] The `group` input record: one declaration carrying
// everything its synthesized artifacts derive from. `direction` arranges the
// BODY (the children container) — the toggle row always stacks above it;
// `key` opts sibling groups into one accordion (shared key ⇒ one open at a
// time); `level` makes the group ask for its session's bar drawn at that
// saved level while it is open (view-level.ts); `open` picks the key's
// initial state; `bg`/`fg` paint the toggle
// segment; `when` gates the whole group (toggle included); `distribution`
// is the BODY container's placer field (dsl-types ContainerNode), since the
// body is the container the group's children are placed in.
interface GroupNodeInput {
  readonly kind: "group";
  readonly name: string;
  readonly label: string;
  readonly open?: boolean;
  readonly direction?: Direction;
  readonly key?: string;
  readonly level?: LayerRole;
  readonly bg?: string;
  readonly fg?: string;
  readonly when?: string;
  readonly distribution?: DistributionName;
  readonly children: readonly LayoutNode[];
}

// [LAW:no-silent-failure] Reject newlines at the validator boundary — a label
// with \n or \r would reach escapeTemplateLiteral and produce a Go template
// string literal with an embedded newline, which go-template-js forbids. Fail
// loudly here so the loader surfaces the problem before synthesis runs.
function groupLabelSpec(): FieldSpec<string> {
  return {
    required: true,
    json: { type: "string", pattern: "^[^\\n\\r]*$" },
    parse: (ctx, path, field, raw) => {
      const s = requireString(ctx, path, raw, field);
      if (s === null) return undefined;
      if (/[\n\r]/.test(s)) {
        ctx.issues.push({
          path: `${path}.${field}`,
          message: `${path}.${field}: group label must not contain newlines`,
          line: findKeyLine(ctx.source, [...path.split("."), field]),
        });
        return undefined;
      }
      return s;
    },
  };
}

const GROUP_SCHEMA: RecordSchema<GroupNodeInput> = {
  noun: "layout-node key",
  fields: {
    kind: literalSpec("group"),
    name: groupNameSpec(),
    label: groupLabelSpec(),
    open: optionalBooleanSpec(),
    direction: optionalEnumSpec(DIRECTIONS),
    key: groupKeySpec(),
    level: optionalEnumSpec(LAYER_ROLES),
    bg: optionalStringSpec(),
    fg: optionalStringSpec(),
    when: optionalStringSpec(),
    distribution: distributionSpec(),
    children: childrenSpec(lazy(() => validateRoot)),
  },
};

// The state key a group toggles and the member it holds there while open:
// the explicit shared `key` (accordion) or the group's own derived key
// (independent toggle), holding the group's name. One value selects the
// behavior — no accordion mode [LAW:dataflow-not-control-flow]. A level group
// holds the level key, so every level group is one accordion: a session
// draws at one level at a time, the one asked for last.
function groupState(g: { name: string; key?: string; level?: LayerRole }): {
  readonly key: string;
  readonly member: string;
} {
  return g.level === undefined
    ? { key: g.key ?? GROUP_NS + g.name, member: g.name }
    : { key: LEVEL_KEY, member: levelMember(g.level, g.name) };
}

// [LAW:one-source-of-truth] Lower a group to the canonical grammar: the toggle
// segment with the body hung on it (`disclosureNode`, the one lowering every
// disclosure takes). The toggle's ref and the body's open state both derive
// from the group's name — the same name the synthesis names the state var
// with, so the walk's gate reads exactly the var the toggle's cycle writes.
// The body is open exactly when the key holds THIS group's name (a sibling's
// name or "closed" hides it — the accordion falls out of one key holding one
// name). The group's own `when` gates the toggle, and a hidden toggle renders
// no body.
function lowerGroup(g: GroupNodeInput): LayoutNode {
  const ref = GROUP_NS + g.name;
  return disclosureNode(
    ref,
    { variable: ref, ...groupState(g) },
    {
      kind: "container",
      direction: g.direction ?? "vertical",
      children: g.children,
      ...(g.distribution !== undefined && { distribution: g.distribution }),
    },
    "drop",
    g.when,
  );
}

function groupIssue(ctx: ValidateCtx, path: string, message: string): void {
  ctx.issues.push({
    path,
    message,
    line: findKeyLine(ctx.source, ["root"]),
  });
}

// [LAW:one-source-of-truth] The synthesis pass: every artifact a group implies,
// derived from its one declaration and merged into the raw sections, AFTER the
// user's own sections parsed — so a user name under the reserved namespace is a
// loud rejection, never a silent overwrite. Runs once per parse, after the root
// walk collected every group with its tree position.
//
// Invariants enforced here (each a load error, never a silent fixup):
//   • group names are unique (they name the synthesized artifacts);
//   • no user-authored variable/action/segment under the reserved namespace;
//   • an ancestor and a descendant group never share a key (one key holds ONE
//     open name, so a same-key chain could not represent "both open" — sibling
//     accordions share keys, nested disclosure nests distinct keys);
//   • at most one group per shared key declares `open: true` (the key's single
//     initial value [LAW:one-source-of-truth]).
export function synthesizeGroupDecls(
  ctx: ValidateCtx,
  out: Mutable<RawDslConfig>,
  // The level of the file being parsed, or null for one beneath every level
  // (the bundled default), which a bar at any level draws.
  file: LayerRole | null,
): void {
  // [LAW:single-enforcer] The disclosure primitive's shared reserved-namespace
  // enforcer (mirroring {{ menu }}'s `menus.`) — a user name under `groups.`
  // would silently shadow a synthesized artifact. Reserved UNCONDITIONALLY,
  // before the no-groups early return, so the reservation is a stable contract
  // ("you never author groups.*"), not a rule that only switches on when a
  // group node happens to be declared this load — same placement as the menus
  // pass (checkMenuDecls).
  reservedNamespaceCollisions(ctx, out, GROUP_NS, "group nodes");

  const groups = ctx.groups;
  if (groups.length === 0) return;

  const seen = new Set<string>();
  for (const g of groups) {
    if (seen.has(g.name)) {
      groupIssue(
        ctx,
        g.path,
        `duplicate group name "${g.name}" — group names must be unique (they name the synthesized state var, action, and toggle segment)`,
      );
    }
    seen.add(g.name);
  }

  for (const inner of groups) {
    for (const outer of groups) {
      if (
        inner !== outer &&
        inner.path.startsWith(`${outer.path}.`) &&
        groupState(inner).key === groupState(outer).key
      ) {
        groupIssue(
          ctx,
          inner.path,
          `group "${inner.name}" shares key "${groupState(inner).key}" with its ancestor group "${outer.name}" — a shared key holds ONE open group, so an ancestor and a descendant cannot share one. Sibling accordions share a key; nested groups use distinct keys.`,
        );
      }
    }
  }

  // [LAW:types-are-the-program] A level group's key is the level key, so it
  // names no key of its own; it starts closed, since a fresh session would
  // otherwise start inside a view nobody asked for; and it sits in a file its
  // level draws, since a view that left the file out would hide the group
  // that closes it.
  const levelled = groups.flatMap((g) =>
    g.level === undefined ? [] : [{ ...g, level: g.level }],
  );
  for (const { level, ...g } of levelled) {
    if (g.key !== undefined)
      groupIssue(
        ctx,
        g.path,
        `group "${g.name}" declares both "level" and "key" — a level group holds the session's level key, so it names no key of its own`,
      );
    if (g.open === true)
      groupIssue(
        ctx,
        g.path,
        `group "${g.name}" declares both "level" and open: true — a level group starts closed, so no session starts inside a level view nobody asked for`,
      );
    if (file !== null && !draws(level, file))
      groupIssue(
        ctx,
        g.path,
        `group "${g.name}" asks for the "${level}" level, which leaves out this ${file} file, so the view would hide the group that closes it — declare it in a file that level draws`,
      );
  }

  // [LAW:one-source-of-truth] One initial value per key: the member of the
  // single group open on it, else closed. Every var synthesized on a key
  // carries the SAME default, so two vars reading one key cannot disagree.
  const openOn = new Map<string, GroupSugarDecl>();
  for (const g of groups.filter((group) => group.open === true)) {
    const { key } = groupState(g);
    const prior = openOn.get(key);
    if (prior !== undefined)
      groupIssue(
        ctx,
        g.path,
        `groups "${prior.name}" and "${g.name}" share key "${key}" and both declare open: true — a shared key holds one open group; pick one`,
      );
    openOn.set(key, g);
  }
  const defaultOf = (key: string): string => {
    const open = openOn.get(key);
    return open === undefined ? DISCLOSURE_CLOSED : groupState(open).member;
  };

  const variables: Record<string, VariableDecl> = {};
  const actions: Record<string, ActionDecl> = {};
  const segments: Record<string, UnresolvedSegmentDecl> = {};
  for (const g of groups) {
    const name = GROUP_NS + g.name;
    const { key, member } = groupState(g);
    // [LAW:dataflow-not-control-flow] Depth is a value derivable from the paths
    // already in ctx.groups — no extra threading. Strict-prefix count gives
    // nesting depth; the indent embeds as a string constant in the template.
    const depth = groups.filter(
      (other) => other !== g && g.path.startsWith(other.path + "."),
    ).length;
    const indent = "  ".repeat(depth);
    // [LAW:one-source-of-truth] The shared disclosure toggle: one state var + one
    // binary cycle action, both from the primitive. Members are ordered default-
    // state-first (closed first): an unset or sibling-held key counts as the first
    // member, so the toggle renders ▸ and clicks to its own name — expand, auto-
    // closing the sibling on a shared key.
    variables[name] = disclosureStateVar(key, defaultOf(key));
    actions[name] = disclosureCycleAction(key, member);
    // [LAW:one-type-per-behavior] The disclosure glyph trails the label it gates, so an
    // arrow reads as belonging to the text on its LEFT — adjacent toggles
    // ("details ▸" "links ▸") stay unambiguous even when abutted. `indent` is a
    // structural left-margin (nesting depth) and stays leading; the glyph is a
    // trailing affordance on the label, never a prefix.
    segments[name] = {
      template: disclosureTrigger(
        name,
        `${indent}${g.label} ${DISCLOSURE_GLYPH_CLOSED}`,
        `${indent}${g.label} ${DISCLOSURE_GLYPH_OPEN}`,
      ),
      ...(g.bg !== undefined && { bg: g.bg }),
      ...(g.fg !== undefined && { fg: g.fg }),
    };
  }
  out.variables = { ...(out.variables ?? {}), ...variables };
  out.actions = { ...(out.actions ?? {}), ...actions };
  out.segments = { ...(out.segments ?? {}), ...segments };
}

// ─── Schema emit ─────────────────────────────────────────────────────────────

// [LAW:one-source-of-truth] The LayoutNode definition: the anyOf of ALL arms
// `validateRoot` dispatches over — kind-based (container / segment / group) and
// terse A-grammar (bare string, seg-arm, h-arm, v-arm) — each derived from the
// SAME schema the validator interprets. The `kind` const and the unique required
// key keep arms disjoint; the container/h/v children `$ref` back here, closing
// the recursion. `{ type: "string" }` covers the bare-string segment-ref form.
export function layoutNodeJson(): JsonNode {
  return {
    anyOf: [
      { type: "string" },
      recordJson(CONTAINER_SCHEMA),
      recordJson(SEGMENT_NODE_SCHEMA),
      recordJson(GROUP_SCHEMA),
      recordJson(SEG_ARM_SCHEMA),
      recordJson(H_ARM_SCHEMA),
      recordJson(V_ARM_SCHEMA),
    ],
  };
}
