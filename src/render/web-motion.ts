// [LAW:one-source-of-truth] Templates declare readings. The fitted placement
// supplies their extent, even across wraps. Neither labels nor pixel positions
// are part of a plugin's API.
import type { FuncMap } from "@promptctl/go-template-js";
import { placementKeyScope } from "../config/placement-identity.js";
import {
  type ActiveSegmentRef,
  requireActiveSegment,
} from "./active-segment.js";
import type { RowItem } from "./effect.js";
import { runOf } from "./frame.js";
import type { WebMotion } from "../bar-window/motion.js";
import { motionKey } from "../bar-window/motion.js";

export function webMotionFuncs(ref: ActiveSegmentRef): FuncMap {
  function set(reading: Partial<WebMotion>) {
    const active = requireActiveSegment(ref, "Web motion");
    active.motion = {
      key: placementKeyScope(active.placement),
      ...active.motion,
      ...reading,
    };
    return "";
  }
  return {
    webSignal: {
      fn: (name: string, value: string) => set({ signal: { name, value } }),
      argTypes: ["string", "string"],
      arity: { kind: "exact" },
      returnType: "string",
    },
    webTrace: {
      fn: (id: string, target: string, result: string) => {
        if (
          result !== "pass" &&
          result !== "fail" &&
          result !== "warn" &&
          result !== "returned"
        )
          throw new Error("webTrace expects pass, fail, warn or returned");
        return set({ trace: { id, target, result } });
      },
      argTypes: ["string", "string", "string"],
      arity: { kind: "exact" },
      returnType: "string",
    },
    webMeter: {
      fn: (value: number, max: number) => {
        if (!(max > 0) || !Number.isFinite(value / max))
          throw new Error(
            "webMeter needs a finite reading and a positive capacity",
          );
        return set({
          light: {
            kind: "fill",
            fraction: Math.max(0, Math.min(1, value / max)),
          },
        });
      },
      argTypes: ["float", "float"],
      arity: { kind: "exact" },
      returnType: "string",
    },
    webFlow: {
      fn: (beat: number) => set({ light: { kind: "flow", beat } }),
      argTypes: ["float"],
      arity: { kind: "exact" },
      returnType: "string",
    },
  };
}

// Only in-process web views consume these hints. Composing with the guide's
// provenance leaves the daemon wire and terminal output unchanged.
export function withMotion(
  items: readonly RowItem[],
  convert = runOf,
): typeof runOf {
  const marked = new Map<object, WebMotion>();
  for (const { owner, placement } of items)
    if (placement.motion) marked.set(owner, placement.motion);
  if (!marked.size) return convert;
  return (segment, depth) => {
    const run = convert(segment, depth);
    for (let a = segment.style?.anchor; a; a = a.inner) {
      const motion = marked.get(a.owner);
      if (motion) return { ...run, [motionKey]: motion };
    }
    return run;
  };
}
