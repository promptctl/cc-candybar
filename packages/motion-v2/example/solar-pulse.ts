import type { Evolution } from "@promptctl/candymotion";
import type { Wind } from "./solar-mechanics.js";
import { lightSpeed, type Beam } from "./sunshine.js";

// The gust ends after the first second. The lamp is sampled only on an explicit exposure.
export const gust: Wind = {
  sample: (_, t) => ({ unit: "m/s", value: t.value === 0 ? 4 : 0 }),
};
export const lamp: Beam = {
  sample: (_, t) => ({
    unit: "W/m²",
    value: (t.value === 0 ? 1 : 2) * lightSpeed,
  }),
};

export const threshold: Evolution<
  boolean,
  number,
  readonly [boolean],
  "stopped",
  "speed"
> = {
  initial: false,
  continuation: "exact",
  evolve(moving, speed) {
    const reached = speed >= 10;
    return {
      next: speed !== 0,
      output: [reached],
      occurrences: moving && speed === 0 ? ["stopped"] : [],
      needs: reached
        ? []
        : [{ kind: "change", input: "speed", cause: "below 10 m/s" }],
    };
  },
};
