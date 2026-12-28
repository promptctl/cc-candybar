import {
  accepted,
  type Assembly,
  type Evolution,
  type InputAt,
  type Point,
  type Quantity,
  type Tick,
} from "@promptctl/candymotion";
import { copyLoad, drag, mount, type guidedBody } from "./solar-mechanics.js";
import { lightSpeed, type Beam } from "./sunshine.js";

type AirSpeed = Quantity<"m/s">;
const metresPerSecond = (value: number): AirSpeed => ({ unit: "m/s", value });

// All bodies see the same change at the end of the first interval.
export function gust<W extends symbol>(
  d: Pick<Assembly<W, true>, "install" | "at">,
) {
  const air = d.install(
    { id: Symbol("wind"), initial: metresPerSecond(4) },
    { exact: (v) => metresPerSecond(v.value) },
  );
  const end = d.at(
    { unit: "simulation tick", value: 1 },
    "gust ends",
    air,
    () => metresPerSecond(0),
  );
  return {
    air,
    end,
    speed: accepted(
      air,
      (v) => v,
      (a, b) => a.value === b.value,
    ),
  };
}

export function inGust<W extends symbol>(
  d: Pick<Assembly<W, true>, "install" | "receive" | "contribute">,
  at: Point<"world">,
  air: InputAt<W, AirSpeed>,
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
        speed: metresPerSecond(v),
        air: u,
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
