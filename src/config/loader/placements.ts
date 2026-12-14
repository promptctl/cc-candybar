// [LAW:one-source-of-truth] A per-segment setting held by its address: the
// `placements` block any level's file can write, the session's own included,
// so a level can set one segment's setting without holding any part of the
// arrangement. The block names a placement by its id and the segment it
// places, exactly as a layout node does, and carries the same `settings` a
// layout node carries.

import { layoutComponent } from "../../click/wire-value.js";
import { FIXED_PLACEMENTS, isFixedPlacement } from "../door.js";
import {
  placementId,
  type AddressedSettings,
  type DslConfig,
  type LevelPlacements,
  type PlacementsDecl,
  type RawDslConfig,
  type SegmentNode,
  type SettingValue,
} from "../dsl-types.js";
import { layerRank, type LayerRole } from "../layer-role.js";
import { fragmentNodePaths, mapFragmentSegments } from "../root.js";
import { RESERVED_NAMESPACES, isReservedName } from "../reserved-names.js";
import { placementIdSpec, placementSettingsSpec } from "./settings.js";
import {
  describeType,
  describeValue,
  isPlainObject,
  issue,
  record,
  type JsonNode,
  type Mutable,
  type RecordSchema,
  type ValidateCtx,
} from "./validate-core.js";

const settingsSpec = placementSettingsSpec();

const ADDRESS_SCHEMA: RecordSchema<{
  readonly seg?: string;
  readonly settings: Readonly<Record<string, SettingValue>>;
}> = {
  noun: "placements entry key",
  fields: {
    seg: {
      required: false,
      json: { type: "string", minLength: 1 },
      parse: (ctx, path, field, raw) => {
        const v = raw[field];
        if (v === undefined || (typeof v === "string" && v.length > 0))
          return v;
        return issue(
          ctx,
          `${path}.${field}`,
          `"seg" names the segment the placement places, got ${describeValue(v)}`,
        );
      },
    },
    settings: {
      ...settingsSpec,
      required: true,
      parse: (ctx, path, field, raw) =>
        raw[field] === undefined
          ? issue(
              ctx,
              `${path}.${field}`,
              `an addressed placement holds its values in "settings"`,
            )
          : settingsSpec.parse(ctx, path, field, raw),
    },
  },
};

// The ids an address may name: every id a layout may give a placement, and
// the bar's own fixed cells, which no layout places but every bar draws.
const idProblem = (id: string): string | null =>
  isFixedPlacement(id) ||
  (layoutComponent.parse(id) !== null && !isReservedName(id))
    ? null
    : `a placement id ${layoutComponent.rule}, outside the reserved ${RESERVED_NAMESPACES.map((ns) => `"${ns}"`).join(", ")} namespaces (or one of the bar's own cells: ${FIXED_PLACEMENTS.join(", ")})`;

// [LAW:parse-dont-validate] The one parse of the block, at every level: the
// loader's for a config file, the session layer's for a session's own file.
export function validatePlacements(
  ctx: ValidateCtx,
  raw: unknown,
): PlacementsDecl {
  if (!isPlainObject(raw)) {
    issue(
      ctx,
      "placements",
      `"placements" maps a placement id to { seg?, settings }, got ${describeType(raw)}`,
    );
    return {};
  }
  const out: Record<string, AddressedSettings> = {};
  for (const [id, entry] of Object.entries(raw)) {
    const path = `placements.${id}`;
    const problem = idProblem(id);
    if (problem !== null) {
      issue(ctx, path, `${JSON.stringify(id)} is not ${problem}`);
      continue;
    }
    const parsed = record(ctx, ADDRESS_SCHEMA, path, entry);
    if (parsed === null) continue;
    const seg = parsed.seg ?? id;
    // A fixed cell is the bar's own segment, named by its id.
    if (isFixedPlacement(id) && seg !== id) {
      issue(
        ctx,
        `${path}.seg`,
        `${id} is the bar's own cell and places only itself, got ${JSON.stringify(seg)}`,
      );
      continue;
    }
    out[id] = { seg, settings: parsed.settings };
  }
  return out;
}

export function placementsJson(): JsonNode {
  return {
    type: "object",
    description:
      "Per-segment settings by address: a placement id, and the segment it places (its id when absent), with the settings this file sets for it on whichever arrangement is drawn.",
    propertyNames: {
      anyOf: [placementIdSpec().json, { enum: [...FIXED_PLACEMENTS] }],
    },
    additionalProperties: {
      type: "object",
      properties: {
        seg: ADDRESS_SCHEMA.fields.seg.json,
        settings: settingsSpec.json,
      },
      required: ["settings"],
      additionalProperties: false,
    },
  };
}

// [LAW:one-source-of-truth] Each node a file's own layout places carries the
// level that placed it: where the settings written on it rank against the
// levels that address it. A file of no level (the bundled default) stamps
// nothing, so its nodes rank below every file.
export function arrangedBy(
  out: Mutable<RawDslConfig>,
  level: LayerRole | null,
): void {
  const stamp = (node: SegmentNode): SegmentNode =>
    level === null ? node : { ...node, arrangedAt: level };
  if (out.root !== undefined) out.root = mapFragmentSegments(out.root, stamp);
  if (out.presets !== undefined)
    out.presets = Object.fromEntries(
      Object.entries(out.presets).map(([name, preset]) => [
        name,
        preset.root === undefined
          ? preset
          : { ...preset, root: mapFragmentSegments(preset.root, stamp) },
      ]),
    );
}

// [LAW:no-silent-failure] A file holds one value for one placement's
// setting: the layout it writes and its addresses must not both name it, or
// one of the two is a value the file shows and never draws.
export function refuseDoubleHolds(
  ctx: ValidateCtx,
  out: Readonly<RawDslConfig>,
): void {
  const placements = out.placements?.byId ?? {};
  const fragments = [
    ...(out.root === undefined ? [] : [[out.root, "root"] as const]),
    ...Object.entries(out.presets ?? {}).flatMap(([name, preset]) =>
      preset.root === undefined
        ? []
        : [[preset.root, `presets.${name}.root`] as const],
    ),
  ];
  for (const [fragment, key] of fragments)
    for (const [node, path] of fragmentNodePaths(fragment, key)) {
      if (node.kind !== "segment") continue;
      const id = placementId(node);
      const addressed = placements[id];
      if (addressed === undefined || addressed.seg !== node.name) continue;
      for (const name of Object.keys(node.settings ?? {}))
        if (Object.hasOwn(addressed.settings, name))
          issue(
            ctx,
            `placements.${id}.settings.${name}`,
            `this file sets "${name}" for placement "${id}" twice: here and on the placement in its layout at ${path}. Keep one`,
          );
    }
}

// A level's precedence: a file of no level (one judged alone) and the
// bundled default's layout rank below every level.
const rankOf = (level: LayerRole | null | undefined): number =>
  level == null ? -1 : layerRank(level);

// [LAW:single-enforcer] The one resolution of a per-segment setting across
// the levels: the most specific level that holds it wins, whether it holds
// it by address or on the node in the layout it placed. An address outranks
// the layout of its own level, since a file cannot hold one setting both ways
// (`refuseDoubleHolds`), and the one tie that reaches here is a file of no
// level over the bundled default's layout, which it sits above. `levels` is
// lowest first and holds only addresses of segments the config declares.
export function resolvedSettingsOf(
  levels: readonly LevelPlacements[],
  node: SegmentNode,
): Readonly<Record<string, SettingValue>> | undefined {
  const own = rankOf(node.arrangedAt);
  const id = placementId(node);
  const addressed = levels.flatMap(({ level, byId }) => {
    const at = byId[id];
    return at !== undefined && at.seg === node.name
      ? [{ rank: rankOf(level), settings: at.settings }]
      : [];
  });
  if (addressed.length === 0) return node.settings;
  const held = (below: boolean) =>
    addressed
      .filter(({ rank }) => rank < own === below)
      .map(({ settings }) => settings);
  return Object.assign({}, ...held(true), node.settings, ...held(false));
}

// Every tree that renders, each placement given the settings the levels
// resolve for it. A config no level addresses comes back as itself.
export function resolvePlacementSettings(
  config: DslConfig,
  levels: readonly LevelPlacements[],
): DslConfig {
  if (levels.length === 0) return config;
  const resolve = (node: SegmentNode): SegmentNode => {
    const settings = resolvedSettingsOf(levels, node);
    return settings === node.settings ? node : { ...node, settings };
  };
  return {
    ...config,
    root: mapFragmentSegments(config.root, resolve),
    presets: Object.fromEntries(
      Object.entries(config.presets).map(([name, preset]) => [
        name,
        preset.root === undefined
          ? preset
          : { ...preset, root: mapFragmentSegments(preset.root, resolve) },
      ]),
    ),
  };
}
