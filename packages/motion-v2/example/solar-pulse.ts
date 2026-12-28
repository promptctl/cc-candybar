import {
  accepted,
  type Assembly,
  type Evolution,
  type InputAt,
  type Point,
  type Tick,
} from "@promptctl/candymotion";
import { copyLoad, drag, mount, type guidedBody } from "./solar-mechanics.js";
import { lightSpeed, type Beam } from "./sunshine.js";

// All bodies see the same change at the end of the first interval.
export function gust<W extends symbol>(
  d: Pick<Assembly<W, true>, "install" | "at">,
) {
  const air = d.install({ id: Symbol("wind m/s"), initial: 4 });
  const end = d.at(
    { unit: "simulation tick", value: 1 },
    "gust ends",
    air,
    () => 0,
  );
  return { air, end };
}

export function inGust<W extends symbol>(
  d: Pick<Assembly<W, true>, "install" | "receive" | "contribute">,
  at: Point<"world">,
  air: InputAt<W, number>,
  body: ReturnType<typeof guidedBody>,
  sampled?: (time: Tick) => void,
) {
  const { port, speed, impulse } = mount(d, body);
  const wind = d.contribute(
    port,
    { source: "wind", decide: () => "once" },
    drag,
    ["speed", "air"],
    { speed: accepted(speed), air },
    (v, u, interval) => {
      sampled?.(interval.start);
      return {
        at,
        speed: { unit: "m/s", value: v },
        air: { unit: "m/s", value: u },
      };
    },
    copyLoad,
  );
  return { port, speed, impulse, wind };
}

// Illumination is sampled only on an explicit exposure.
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
