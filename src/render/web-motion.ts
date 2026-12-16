// [LAW:one-source-of-truth] Templates declare readings. The fitted placement
// supplies their extent, even across wraps. Neither labels nor pixel positions
// are part of a plugin's API.
import type { FuncMap } from "@promptctl/go-template-js";
import { placementKeyScope } from "../config/placement-identity.js";
import {
  type ActiveSegmentRef,
  requireActiveSegment,
} from "./active-segment.js";
import type { WebMotion } from "../bar-window/motion.js";
import { RESULTS } from "../bar-window/motion.js";

export function webMotionFuncs(ref: ActiveSegmentRef): FuncMap {
  function set(reading: Partial<WebMotion>) {
    const active = requireActiveSegment(ref, "Web motion");
    if (active.bg === undefined)
      throw new Error("Declare web motion in the segment text, lead or trail");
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
        const outcome = RESULTS.find((name) => name === result);
        if (!outcome)
          throw new Error("webTrace expects one of " + RESULTS.join(", "));
        return set({ trace: { id, target, result: outcome } });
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
