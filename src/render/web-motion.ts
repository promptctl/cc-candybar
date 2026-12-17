// [LAW:one-source-of-truth] Templates declare readings. The fitted placement
// supplies their extent, even across wraps. Neither labels nor pixel positions
// are part of a plugin's API.
import type { FuncMap } from "@promptctl/go-template-js";
import {
  type ActiveSegmentRef,
  requireActiveSegment,
} from "./active-segment.js";
import type { WebMotion, SignalResponse } from "../bar-window/motion.js";
import { COMPONENTS } from "./response.js";
import { RESULTS } from "../bar-window/motion.js";

// [LAW:parse-dont-validate] A plain signal keeps the normal color sweep.
// The optional tail binds a single edge to its landing components.
function binding(
  from?: string,
  to?: string,
  ...names: string[]
): SignalResponse | undefined {
  if (from === undefined) return;
  if (to === undefined || !names.length || from === to)
    throw Error(
      "webSignal expects two different states and one or more effects after name and value",
    );
  const effects = names.map((name) => {
    const found = COMPONENTS.find((component) => component === name);
    if (!found)
      throw Error(
        `Unknown webSignal effect "${name}". Choose ${COMPONENTS.join(", ")}`,
      );
    return found;
  });
  return { from, to, effects };
}

export function webMotionFuncs(ref: ActiveSegmentRef): FuncMap {
  function set(reading: Partial<WebMotion>) {
    const active = requireActiveSegment(ref, "Web motion");
    if (active.bg === undefined)
      throw new Error("Declare web motion in the segment text, lead or trail");
    active.motion = {
      ...active.motion,
      ...reading,
    };
    return "";
  }
  return {
    webSignal: {
      fn: (name: string, value: string, ...tail: string[]) => {
        const on = binding(...tail);
        return set({ signal: { name, value, ...(on && { on }) } });
      },
      argTypes: ["string", "string", "string"],
      arity: { kind: "variadic" },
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
