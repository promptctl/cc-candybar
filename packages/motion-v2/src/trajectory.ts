import { inUnit, type Quantity } from "./description.js";

export interface Acceleration {
  readonly frame: "world";
  readonly x: Quantity<"m/s²">;
  readonly y: Quantity<"m/s²">;
}

// World metres and seconds. A sampled row is borrowed until the next call.
export interface FlightLaw {
  readonly accelerates: boolean;
  readonly sample: (
    seconds: number,
    x: number,
    y: number,
    vx: number,
    vy: number,
  ) => {
    readonly x: number;
    readonly y: number;
    readonly vx: number;
    readonly vy: number;
  };
}
export function ballistic(acceleration: Acceleration): FlightLaw {
  if (acceleration.frame !== "world")
    throw Error("expected a world acceleration");
  const ax = inUnit("m/s²", acceleration.x),
    ay = inUnit("m/s²", acceleration.y);
  const row = { x: 0, y: 0, vx: 0, vy: 0 };
  return {
    accelerates: ax !== 0 || ay !== 0,
    sample(t, x, y, vx, vy) {
      const dx = ax * t,
        dy = ay * t;
      row.x = x + t * (vx + dx / 2);
      row.y = y + t * (vy + dy / 2);
      row.vx = vx + dx;
      row.vy = vy + dy;
      return row;
    },
  };
}
export function trajectory(policy: FlightLaw): FlightLaw {
  const { accelerates, sample } = policy;
  if (typeof accelerates !== "boolean" || typeof sample !== "function")
    throw Error("invalid trajectory");
  return { accelerates, sample: sample.bind(policy) };
}
