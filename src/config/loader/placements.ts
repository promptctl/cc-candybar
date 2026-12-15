// [LAW:one-source-of-truth] A per-segment setting held by its address: the
// `placements` block any level's file can write, the session's own included,
// so a level can set one segment's setting without holding any part of the
// arrangement. The block names a placement by its id and the segment it
// places, exactly as a layout node does, and carries the same `settings` a
// layout node carries.

import { FIXED_PLACEMENTS, isFixedPlacement } from "../door.js";
import {
  placementId,
  type DslConfig,
  type LevelPlacements,
  type PlacementsDecl,
  type RawDslConfig,
  type RootFragment,
  type SegmentNode,
  type SettingValue,
} from "../dsl-types.js";
import { layerRank, type LayerRole } from "../layer-role.js";
import {
  authoredRoots,
  fragmentNodePaths,
  mapFragmentSegments,
} from "../root.js";
import { isReservedName } from "../reserved-names.js";
import { listResolvablePaletteNames } from "../../themes/policy.js";
import type { ConfigIssue } from "./diagnostics.js";
import {
  placementIdProblem,
  placementIdSpec,
  placementSettingsSpec,
} from "./settings.js";
import {
  describeType,
  isPlainObject,
  issue,
  type JsonNode,
  type ValidateCtx,
} from "./validate-core.js";

const settingsSpec = placementSettingsSpec();
const idSpec = placementIdSpec();

// The ids an address may name: every id a layout may give a placement, and
// the bar's own fixed cells, which no layout places but every bar draws.
const idProblem = (id: string): string | null =>
  isFixedPlacement(id) ? null : placementIdProblem(id);

// [LAW:parse-dont-validate] The segments an address at `id` may name: a fixed
// cell places only itself; any other placement places a segment, never a
// reserved name (the settings anchor, edit chrome), which no config declares.
const segmentProblem = (id: string, segment: string): string | null =>
  isFixedPlacement(id)
    ? segment === id
      ? null
      : `${id} is the bar's own cell and places only itself`
    : segment.length > 0 && !isReservedName(segment)
      ? null
      : `a placement places a segment, and ${JSON.stringify(segment)} is the bar's own name`;

// [LAW:parse-dont-validate] The one parse of the block, at every level: the
// loader's for a config file, the session layer's for a session's own file.
// `placements.<id>.<segment>` holds the settings of the segment `<segment>`
// placed with the id `<id>`.
export function validatePlacements(
  ctx: ValidateCtx,
  raw: unknown,
): PlacementsDecl {
  if (!isPlainObject(raw)) {
    issue(
      ctx,
      "placements",
      `"placements" maps a placement id to the segments it places, each to its settings, got ${describeType(raw)}`,
    );
    return {};
  }
  // [LAW:types-are-the-program] Keyed by authored names, so no key may meet
  // a prototype member (`__proto__`, `constructor`): every map is
  // prototype-free.
  const out: Record<
    string,
    Record<string, Readonly<Record<string, SettingValue>>>
  > = Object.create(null);
  for (const [id, entry] of Object.entries(raw)) {
    const path = `placements.${id}`;
    const problem = idProblem(id);
    if (problem !== null) {
      issue(
        ctx,
        path,
        `${JSON.stringify(id)} is not a placement id: ${problem}`,
      );
      continue;
    }
    if (!isPlainObject(entry)) {
      issue(
        ctx,
        path,
        `a placement id maps each segment it places to that segment's settings, got ${describeType(entry)}`,
      );
      continue;
    }
    for (const segment of Object.keys(entry)) {
      const refused = segmentProblem(id, segment);
      if (refused !== null) {
        issue(ctx, `${path}.${segment}`, refused);
        continue;
      }
      const settings = settingsSpec.parse(ctx, path, segment, entry);
      if (settings !== undefined)
        (out[id] ??= Object.create(null))[segment] = settings;
    }
  }
  return out;
}

// [LAW:single-enforcer] The block read alone, for a file no loader reads (a
// session's own): the same parse, with what it refuses returned beside what
// it reads. The block reads only its own text, so it needs no other fact of a
// config.
export function readPlacementsBlock(
  source: string,
  raw: unknown,
): { readonly decl: PlacementsDecl; readonly issues: readonly ConfigIssue[] } {
  const issues: ConfigIssue[] = [];
  const decl = validatePlacements(
    {
      source,
      issues,
      allowedPalettes: new Set(listResolvablePaletteNames()),
      groups: [],
      unplaced: [],
      inherited: [],
    },
    raw,
  );
  return { decl, issues };
}

// [LAW:single-enforcer] The one read of an address: own keys only, so an id
// or segment named like a prototype member reads as itself.
export function settingsAt(
  decl: PlacementsDecl,
  id: string,
  segment: string,
): Readonly<Record<string, SettingValue>> | undefined {
  const segments = Object.hasOwn(decl, id) ? decl[id]! : undefined;
  return segments !== undefined && Object.hasOwn(segments, segment)
    ? segments[segment]
    : undefined;
}

// [LAW:dataflow-not-control-flow] Every address a level holds, flat.
export const addressesOf = (
  decl: PlacementsDecl,
): ReadonlyArray<{
  readonly id: string;
  readonly segment: string;
  readonly settings: Readonly<Record<string, SettingValue>>;
}> =>
  Object.entries(decl).flatMap(([id, segments]) =>
    Object.entries(segments).map(([segment, settings]) => ({
      id,
      segment,
      settings,
    })),
  );

export function placementsJson(): JsonNode {
  return {
    type: "object",
    description:
      "Per-segment settings by address: a placement id, then the segment it places, then the settings this file sets for it on whichever arrangement is drawn.",
    propertyNames: {
      anyOf: [idSpec.json, { enum: [...FIXED_PLACEMENTS] }],
    },
    additionalProperties: {
      type: "object",
      additionalProperties: settingsSpec.json,
    },
  };
}

// [LAW:one-source-of-truth] Every tree a config renders from (its root and
// each preset's own), each placement mapped by `f`: the one walk both the
// level stamp and the settings resolution take, so they reach the same nodes.
function mapEverySegment<
  C extends {
    readonly root?: RootFragment;
    readonly presets?: Readonly<
      Record<string, { readonly root?: RootFragment }>
    >;
  },
>(config: C, f: (node: SegmentNode) => SegmentNode): C {
  return {
    ...config,
    ...(config.root === undefined
      ? {}
      : { root: mapFragmentSegments(config.root, f) }),
    ...(config.presets === undefined
      ? {}
      : {
          presets: Object.fromEntries(
            Object.entries(config.presets).map(([name, preset]) => [
              name,
              preset.root === undefined
                ? preset
                : { ...preset, root: mapFragmentSegments(preset.root, f) },
            ]),
          ),
        }),
  };
}

// [LAW:one-source-of-truth] Each node a file's own layout places carries the
// level that placed it: where the settings written on it rank against the
// levels that address it. A file of no level (the bundled default) stamps
// nothing, so its nodes rank below every file.
// [LAW:no-ambient-temporal-coupling] The loader stamps after every pass that
// adds a node to a file's own trees and before any pass reads a rank; a node
// added after it ranks as the bundled default's.
export function arrangedBy(
  config: RawDslConfig,
  level: LayerRole | null,
): RawDslConfig {
  return level === null
    ? config
    : mapEverySegment(config, (node) => ({ ...node, arrangedAt: level }));
}

// [LAW:no-silent-failure] A file holds one value for one placement's
// setting: the layout it writes and its addresses must not both name it, or
// one of the two is a value the file shows and never draws.
export function refuseDoubleHolds(
  ctx: ValidateCtx,
  out: Readonly<RawDslConfig>,
): void {
  const placements = out.placements?.byId ?? Object.create(null);
  for (const [fragment, key] of authoredRoots(out))
    for (const [node, path] of fragmentNodePaths(fragment, key)) {
      if (node.kind !== "segment") continue;
      const id = placementId(node);
      const addressed = settingsAt(placements, id, node.name) ?? {};
      for (const name of Object.keys(node.settings ?? {}))
        if (Object.hasOwn(addressed, name))
          issue(
            ctx,
            `placements.${id}.${node.name}.${name}`,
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
    const settings = settingsAt(byId, id, node.name);
    return settings === undefined ? [] : [{ rank: rankOf(level), settings }];
  });
  if (addressed.length === 0) return node.settings;
  const below = addressed.filter(({ rank }) => rank < own);
  const above = addressed.filter(({ rank }) => rank >= own);
  return Object.assign(
    {},
    ...below.map(({ settings }) => settings),
    node.settings,
    ...above.map(({ settings }) => settings),
  );
}

// Every tree that renders, each placement given the settings the levels
// resolve for it. A config no level addresses comes back as itself.
export function resolvePlacementSettings(
  config: DslConfig,
  levels: readonly LevelPlacements[],
): DslConfig {
  if (levels.length === 0) return config;
  return mapEverySegment(config, (node) => {
    const settings = resolvedSettingsOf(levels, node);
    return settings === node.settings ? node : { ...node, settings };
  });
}
