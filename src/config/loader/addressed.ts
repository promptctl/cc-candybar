// [LAW:one-source-of-truth] Per-segment settings held by address: a file's
// `placements.<id>.<segment>.<setting>`, beside (never inside) its layout, so
// a level can set one segment's setting without holding any part of the
// arrangement.
//
// [LAW:single-enforcer] Precedence is decided here and nowhere else: a less
// specific level ranks below a more specific one, and within one file a value
// held by address ranks above that file's value on a layout node. A node's
// own settings belong to the node, so a file that authors the placement anew
// replaces them, while an address holds over whatever arrangement places it.
// The merge settles it into each node's own `settings` as each
// file is laid over the files beneath it, so every reader of a placement's
// value (the load's checks, configure mode's slot, the render, save) reads
// the settled value and knows nothing of addresses. A writer only ever adds a
// value at an address, so nothing a save writes needs to know which form, or
// which level, any other value came from.

import {
  placementId,
  mapOpens,
  type AddressedSettings,
  type ContainerNode,
  type DslConfig,
  type SettingsAt,
  type LayoutNode,
  type PresetDecl,
  type SettingValue,
} from "../dsl-types.js";
import { FIXED_PLACEMENTS } from "../door.js";
import { isRowsFragment } from "../root.js";
import type { PlacementAddress } from "../placement-identity.js";
import { placementSettingsSpec } from "./settings.js";
import {
  describeType,
  isPlainObject,
  type JsonNode,
  type ValidateCtx,
} from "./validate-core.js";
import { findKeyLine } from "./diagnostics.js";

const blank = <T>(): Record<string, T> =>
  Object.create(null) as Record<string, T>;

export const NO_ADDRESSED: AddressedSettings =
  Object.freeze(blank<Readonly<Record<string, SettingsAt>>>());

// The settings a map holds at one address; none for an address it lacks.
export function settingsAt(
  held: AddressedSettings,
  { id, segment }: PlacementAddress,
): SettingsAt | undefined {
  const segments = Object.hasOwn(held, id) ? held[id]! : undefined;
  return segments !== undefined && Object.hasOwn(segments, segment)
    ? segments[segment]
    : undefined;
}

// [LAW:one-type-per-behavior] Laid by address, then by setting: `over`'s
// value for one setting replaces `under`'s for that setting alone.
export function overlayAddressed(
  under: AddressedSettings,
  over: AddressedSettings,
): AddressedSettings {
  const out = blank<Record<string, SettingsAt>>();
  for (const held of [under, over])
    for (const [id, segments] of Object.entries(held)) {
      const into = (out[id] ??= blank<SettingsAt>());
      for (const [segment, settings] of Object.entries(segments))
        into[segment] = Object.assign(
          blank<SettingValue>(),
          into[segment],
          settings,
        );
    }
  return out;
}

// One placement's settings once a file is laid over the files beneath:
// what those set by address, under the node's own (which this file wrote, or
// which already settles every level beneath), under this file's addresses.
// Undefined for none, as a node that sets nothing spells it.
function settled(
  beneath: SettingsAt | undefined,
  own: SettingsAt | undefined,
  ownNode: SettingsAt | undefined,
): SettingsAt | undefined {
  const settings = Object.assign(blank<SettingValue>(), beneath, ownNode, own);
  return Object.keys(settings).length === 0 ? undefined : settings;
}

/**
 * `config`, the merge of one file over the config beneath it, with every
 * placement's settings settled by address: `beneath` is what the files below
 * hold by address, `own` what this one does. Returns the config carrying
 * both, overlaid, for the next file to settle against.
 *
 * A node this file wrote holds only what this file wrote on it, so what the
 * files below set by address fills what it leaves unset. A node inherited
 * from below already holds the settled value for every setting below, so the
 * same fill changes nothing there. Then this file's addresses override both.
 * An address that no tree places applies to nothing.
 */
export function settleAddressed(
  config: Omit<DslConfig, "placements">,
  beneath: AddressedSettings,
  own: AddressedSettings,
): DslConfig {
  const at = (address: PlacementAddress, node: SettingsAt | undefined) =>
    settled(settingsAt(beneath, address), settingsAt(own, address), node);
  // [LAW:dataflow-not-control-flow] Every node is settled, one no address
  // reaches to the settings it already holds. A disclosure body is reached
  // through mapOpens, the one recursion into bodies, as every tree rewrite is.
  const container = (n: ContainerNode): ContainerNode => ({
    ...n,
    children: n.children.map(node),
  });
  const node = (n: LayoutNode): LayoutNode => {
    if (n.kind === "container") return container(n);
    const { settings: _was, ...rest } = mapOpens(n, container);
    const settings = at({ id: placementId(n), segment: n.name }, n.settings);
    return settings === undefined ? rest : { ...rest, settings };
  };
  const rows = (r: Readonly<Record<string, LayoutNode>>) =>
    Object.fromEntries(
      Object.entries(r).map(([name, row]) => [name, node(row)]),
    );
  // [LAW:one-source-of-truth] The bar's own cells are placements whose id is
  // their segment's name; each preset holds their settings in
  // `fixedPlacements`, which the settings menu lays onto them.
  const presets: Record<string, PresetDecl> = { ...config.presets };
  // The floor is a declared preset of every merged config (the bundled
  // default declares it), so its bar cells are reached here too.
  for (const [name, preset] of Object.entries(config.presets)) {
    const fixed = blank<SettingsAt>();
    for (const cell of FIXED_PLACEMENTS) {
      const settings = at(
        { id: cell, segment: cell },
        preset.fixedPlacements?.[cell],
      );
      if (settings !== undefined) fixed[cell] = settings;
    }
    const root =
      preset.root === undefined
        ? undefined
        : isRowsFragment(preset.root)
          ? { ...preset.root, rows: rows(preset.root.rows) }
          : node(preset.root);
    presets[name] = {
      ...preset,
      ...(root !== undefined && { root }),
      ...(Object.keys(fixed).length > 0 && {
        // [LAW:types-are-the-program] exception: an address holds any
        // setting, a bar cell only its implied ones. The load's check of the
        // merged presets' bar cells (cross-ref.ts) is the one enforcer of
        // that narrower domain, over both forms alike.
        fixedPlacements: fixed as PresetDecl["fixedPlacements"],
      }),
    };
  }
  return {
    ...config,
    root: { ...config.root, rows: rows(config.root.rows) },
    presets,
    placements: overlayAddressed(beneath, own),
  };
}

// [LAW:single-enforcer] The innermost level, one address's settings, is a
// placement's `settings` as a layout node writes them, so both forms read
// and check alike.
const settingsSpec = placementSettingsSpec();

// [LAW:one-source-of-truth] The published shape of `placements`, emitted by
// the same spec its parse reads.
export function placementsJson(): JsonNode {
  return {
    type: "object",
    description:
      "Per-segment settings by placement id, then segment, then setting: `placements.<id>.<segment>.<setting>`. Sets one segment's setting without holding any part of the layout; within one file it ranks above the same setting on a layout node, and a more specific file ranks above both. An id no layout places sets nothing.",
    additionalProperties: {
      type: "object",
      additionalProperties: settingsSpec.json,
    },
  };
}

// [LAW:parse-dont-validate] A file's `placements`, by address. What each
// setting means is the segment's to say, so its declaration and domain are
// checked over the merged config (cross-ref.ts), as a node's are.
export function validatePlacements(
  ctx: ValidateCtx,
  raw: unknown,
): AddressedSettings {
  const out = blank<Record<string, SettingsAt>>();
  const at = (path: readonly string[], message: string): void => {
    ctx.issues.push({
      path: path.join("."),
      message,
      line: findKeyLine(ctx.source, path),
    });
  };
  if (!isPlainObject(raw)) {
    at(
      ["placements"],
      `placements must map placement ids to their segments' settings, got ${describeType(raw)}`,
    );
    return out;
  }
  for (const [id, segments] of Object.entries(raw)) {
    if (!isPlainObject(segments)) {
      at(
        ["placements", id],
        `placements.${id} must map the segment it places to its settings, got ${describeType(segments)}`,
      );
      continue;
    }
    const into = (out[id] = blank<SettingsAt>());
    for (const segment of Object.keys(segments)) {
      const settings = settingsSpec.parse(
        ctx,
        `placements.${id}`,
        segment,
        segments,
      );
      if (settings !== undefined) into[segment] = settings;
    }
  }
  return out;
}
