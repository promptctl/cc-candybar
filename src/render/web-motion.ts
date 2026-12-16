// [LAW:one-source-of-truth] Templates declare readings. The fitted placement
// supplies their extent, even across wraps. Neither labels nor pixel positions
// are part of a plugin's API.
import type { FuncMap } from "@promptctl/go-template-js";
import { placementKeyScope } from "../config/placement-identity.js";
import {
  type ActiveSegmentRef,
  requireActiveSegment,
} from "./active-segment.js";
import { animationAt, type FrameClock, type RowItem } from "./effect.js";
import { runOf } from "./frame.js";
import type { FittedWebMotion, WebMotion } from "../bar-window/motion.js";
import { RESULTS, motionKey } from "../bar-window/motion.js";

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

// Only in-process web views consume these hints. Composing with the guide's
// provenance leaves the daemon wire and terminal output unchanged.
export function withMotion(
  items: readonly RowItem[],
  clock: FrameClock,
  transitions: boolean,
  convert = runOf,
): typeof runOf {
  let marked: Map<object, FittedWebMotion> | undefined;
  for (const { owner, placement } of items)
    if (placement.motion) {
      const reading = { ...placement.motion, transitions };
      // [LAW:one-source-of-truth] Decorative flow follows the same speed and
      // phase as rich-js. An observed result still ages in real time.
      (marked ??= new Map<object, FittedWebMotion>()).set(
        owner,
        reading.light?.kind === "flow"
          ? {
              ...reading,
              clock: { at: animationAt(clock), speed: clock.timeline.rate },
            }
          : reading,
      );
    }
  if (!marked) return convert;
  return (segment, depth) => {
    const run = convert(segment, depth);
    for (let a = segment.style?.anchor; a; a = a.inner) {
      const motion = marked.get(a.owner);
      if (motion) return { ...run, [motionKey]: motion };
    }
    return run;
  };
}
