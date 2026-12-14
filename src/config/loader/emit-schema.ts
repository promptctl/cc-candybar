// [LAW:one-source-of-truth] The JSON Schema emitter — the SECOND interpreter over
// the declarative loader schemas. `validateRenderable` composes the per-module
// `validate*` functions to validate at runtime; `emitConfigSchema` composes the
// per-module `*Json` functions to derive the editor-facing JSON Schema. Both read
// the SAME module-private schema declarations (GLOBALS_SCHEMA, VARIABLE_SCHEMA,
// SEGMENT_SCHEMA, CACHE_SCHEMA, SET_ARMS, the A-grammar layout grammar), so the
// published schema and the runtime validator can never describe a different grammar.
//
// What a JSON Schema still cannot express (by construction): cross-field
// refinements (min<max, by≠0, input default matches type), palette-name
// membership, duration FORMAT, and cross-references between segments/variables/
// cycles. Those stay SEMANTIC checks the loader carries — schema = shape, lint =
// meaning, the same complementary boundary `config-schema.test.ts` pins.

import { globalsJson, themeDefaultsJson } from "./globals.js";
import { variablesMapJson } from "./variables.js";
import { segmentDefinitions, segmentsJson } from "./segments.js";
import { actionsJson, gestureBindingsJson } from "./actions.js";
import { stylesJson } from "./styles.js";
import { presetsJson } from "./presets.js";
import {
  insertJson,
  layoutNodeJson,
  LAYOUT_NODE_DEF_NAME,
  rootFragmentJson,
  ROOT_FRAGMENT_DEF_NAME,
  ROOT_FRAGMENT_REF,
} from "./layout.js";
import type { JsonNode } from "./validate-core.js";
import { RETIRED_TOP_LEVEL_KEYS } from "./retired-keys.js";

// [LAW:one-source-of-truth] The stable published identity. The committed artifact
// is self-identifying at this URL so an editor loading it via `$schema` resolves.
export const SCHEMA_ID =
  "https://raw.githubusercontent.com/promptctl/cc-candybar/main/schema/cc-candybar.schema.json";

// [LAW:dataflow-not-control-flow] The RawDslConfig schema: every top-level key is
// optional (a user file declares only what differs from the bundled default), so
// the object carries no `required`. Each property is one module's emitted shape —
// the same composition `validateRenderable` performs over the validators. `root`
// references the RootFragment definition (a whole tree or a `{ rows }` map),
// whose tree arm is the LayoutNode definition that closes the node recursion
// via `$ref`. `inheritedSegments` is the base's segment names — the names a
// file may declare as a delta (loader/segments.ts) — handed in by the script
// that knows the bundled default, so this module stays generic over the base
// exactly as loadConfig does [LAW:one-way-deps].
export function emitConfigSchema(
  inheritedSegments: ReadonlySet<string>,
): JsonNode {
  return {
    $schema: "http://json-schema.org/draft-07/schema#",
    $id: SCHEMA_ID,
    title: "cc-candybar config (.cc-candybar.json5)",
    type: "object",
    additionalProperties: false,
    properties: {
      globals: globalsJson(),
      variables: variablesMapJson(),
      segments: segmentsJson(inheritedSegments),
      root: { $ref: ROOT_FRAGMENT_REF },
      insert: insertJson(),
      actions: actionsJson(),
      styles: stylesJson(),
      themeDefaults: themeDefaultsJson(),
      presets: presetsJson(),
      helpers: { type: "object", additionalProperties: { type: "string" } },
      plugins: {
        type: "array",
        items: { type: "string", minLength: 1 },
        description:
          "Plugin definition files (json5), relative to this file; each merges its `<plugin>.`-named segments, helpers and actions between the bundled default and this file",
      },
      // A retired key holds any value, as the loader reads none of it.
      ...Object.fromEntries(
        [...RETIRED_TOP_LEVEL_KEYS].map((key) => [
          key,
          { deprecated: true, description: "No longer read." },
        ]),
      ),
    },
    definitions: {
      GestureBindings: gestureBindingsJson(),
      ...segmentDefinitions(),
      [LAYOUT_NODE_DEF_NAME]: layoutNodeJson(),
      [ROOT_FRAGMENT_DEF_NAME]: rootFragmentJson(),
    },
  };
}

// [LAW:single-enforcer] One serialization, shared by `gen:schema` (writes the
// committed artifact) and `check:schema` (byte-diffs against it) so the two can
// never disagree on how the schema is produced. Trailing newline + 2-space indent
// match the committed file's format.
export function serializeConfigSchema(
  inheritedSegments: ReadonlySet<string>,
): string {
  return JSON.stringify(emitConfigSchema(inheritedSegments), null, 2) + "\n";
}
