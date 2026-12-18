import { RichText } from "@promptctl/rich-js";
import {
  DEBUG_ADDITION,
  DEBUG_MULTIPLIER,
  debugSampleLabel,
  debugSampleName,
} from "../config/debug-segments.js";
import { DISCLOSURE_OPEN } from "../config/disclosure.js";
import { placementIdentityOf, resolveSegment } from "../config/dsl-types.js";
import {
  DEBUG_KEY,
  PREVIEW_MULTIPLIER,
  PREVIEW_SEGMENTS,
} from "../config/reserved-names.js";
import {
  layoutWithTrailingSegments,
  type CompiledNode,
  type CompiledSegmentNode,
} from "./node-registry.js";

// [LAW:single-enforcer] The sample request. Only x4 needs to know the base
// layout's visible count, and it multiplies the total after the addition.
export function requestedDebugSamples(
  read: (key: string) => string | null,
  visibleContent: () => number,
): number {
  if (read(DEBUG_KEY) !== DISCLOSURE_OPEN) return 0;
  const added = read(PREVIEW_SEGMENTS) === DISCLOSURE_OPEN ? DEBUG_ADDITION : 0;
  if (read(PREVIEW_MULTIPLIER) !== DISCLOSURE_OPEN) return added;
  return added * DEBUG_MULTIPLIER + visibleContent() * (DEBUG_MULTIPLIER - 1);
}

export type DebugLayout = (
  root: CompiledNode,
  preset: string,
  count: number,
) => CompiledNode;

export function debugLayouts(
  inheritedSettings: () => Pick<
    CompiledSegmentNode,
    "settings" | "shownSettings"
  >,
): DebugLayout {
  // [LAW:carrying-cost] Share the added geometry as long as any view draws
  // it. The ordinary preset stays resident, and the file compile and parsed
  // templates are shared across counts and directories.
  const variants = new WeakMap<
    CompiledNode,
    Map<number, WeakRef<CompiledNode>>
  >();
  return (root, preset, count) => {
    if (count === 0) return root;
    const cached =
      variants.get(root) ?? new Map<number, WeakRef<CompiledNode>>();
    const held = cached.get(count)?.deref();
    if (held !== undefined) return held;
    for (const [size, entry] of cached) {
      if (entry.deref() === undefined) cached.delete(size);
    }

    const { width, justify, truncate } = resolveSegment({ template: "" });
    const sizing = { width, justify, truncate };
    const settings = inheritedSettings();
    const sample = (index: number): CompiledSegmentNode => {
      const name = debugSampleName(index);
      return {
        kind: "segment",
        name,
        placement: placementIdentityOf(preset, { kind: "segment", name }),
        segment: { sizing, literal: [new RichText(debugSampleLabel(index))] },
        ...settings,
        slots: [],
      };
    };
    const added = layoutWithTrailingSegments(root, [
      sample(0),
      ...Array.from({ length: count - 1 }, (_, index) => sample(index + 1)),
    ]);
    cached.set(count, new WeakRef(added));
    variants.set(root, cached);
    return added;
  };
}
