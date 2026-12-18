import { debugSampleLabel } from "./about-labels.js";
import { DISCLOSURE_OPEN } from "./disclosure.js";
import {
  resolveSegment,
  walkNodes,
  type PresetDecl,
  type ResolvedSegmentDecl,
  type SegmentNode,
  type ValidatedConfig,
} from "./dsl-types.js";
import { presetNames, presetRoot } from "./presets.js";
import {
  ANIMATION_KEY,
  DEBUG_KEY,
  PREVIEW_MULTIPLIER,
  PREVIEW_SEGMENTS,
  debugSampleName,
  isReservedName,
} from "./reserved-names.js";
import { withTrailingCells } from "./root.js";

export const DEBUG_ADDITION = 16;
export const DEBUG_MULTIPLIER = 4;

// [LAW:no-mode-explosion] The two controls give a config at most three
// extra compiles. Changing the active preset or its gates selects from the
// same compile. The last view leaving a choice releases it.
const SAMPLES = {
  off: { add: 0, multiply: 1 },
  add: { add: DEBUG_ADDITION, multiply: 1 },
  multiply: { add: 0, multiply: DEBUG_MULTIPLIER },
  both: { add: DEBUG_ADDITION, multiply: DEBUG_MULTIPLIER },
} as const;
export type DebugSamples = keyof typeof SAMPLES;

// [LAW:single-enforcer] Back can restore menu keys independently. A child
// left open under a closed Debug can neither change the bar nor play it.
export function debugTools(read: (key: string) => string | null) {
  const open = (key: string) => read(key) === DISCLOSURE_OPEN;
  if (!open(DEBUG_KEY))
    return { open: false, animation: false, samples: "off" } as const;
  const add = open(PREVIEW_SEGMENTS);
  const samples: DebugSamples = open(PREVIEW_MULTIPLIER)
    ? add
      ? "both"
      : "multiply"
    : add
      ? "add"
      : "off";
  return { open: true, animation: open(ANIMATION_KEY), samples };
}

// [LAW:one-type-per-behavior] Samples add ordinary, variable-free declarations
// and placements to the rendered config. The loaded config remains the source
// for settings, edits and saves.
export function withDebugSegments(
  config: ValidatedConfig,
  choice: DebugSamples,
): Pick<ValidatedConfig, "segments" | "presets"> {
  if (choice === "off") return config;
  const { add, multiply } = SAMPLES[choice];
  const segments: Record<string, ResolvedSegmentDecl> = {};
  const cells: SegmentNode[] = [];
  const presets: Record<string, PresetDecl> = { ...config.presets };
  for (const name of presetNames(config.presets)) {
    const { node } = presetRoot(config, name);
    // [LAW:one-source-of-truth] The authored placements include closed
    // groups' contents and hidden cells. Menu and edit chrome add none.
    const authored = [...walkNodes(node)].filter(
      (n) => n.kind === "segment" && !isReservedName(n.name),
    ).length;
    const count = (authored + add) * multiply - authored;
    if (count === 0) continue;
    while (cells.length < count) {
      const index = cells.length;
      const name = debugSampleName(index);
      segments[name] = {
        ...resolveSegment({ template: debugSampleLabel(index) }),
        vars: {},
      };
      cells.push({ kind: "segment", name });
    }
    presets[name] = {
      ...presets[name],
      root: withTrailingCells(node, cells.slice(0, count)),
    };
  }
  return { segments: { ...config.segments, ...segments }, presets };
}
