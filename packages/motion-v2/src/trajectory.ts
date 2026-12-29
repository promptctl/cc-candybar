import { inUnit, type Quantity } from "./description.js";
export interface Acceleration {
  readonly frame: "world";
  readonly x: Quantity<"m/s²">;
  readonly y: Quantity<"m/s²">;
}

// The author selects a trajectory. These are world metres and seconds.
export interface FlightLaw {
  readonly accelerates: boolean;
  readonly advance: (
    seconds: number,
    x: number,
    y: number,
    vx: number,
    vy: number,
    write: (x: number, y: number, vx: number, vy: number) => void,
  ) => undefined;
}
export function ballistic(acceleration: Acceleration): FlightLaw {
  if (acceleration.frame !== "world")
    throw Error("expected a world acceleration");
  const ax = inUnit("m/s²", acceleration.x),
    ay = inUnit("m/s²", acceleration.y);
  return {
    accelerates: ax !== 0 || ay !== 0,
    advance(t, x, y, vx, vy, write) {
      const dx = ax * t,
        dy = ay * t;
      write(x + t * (vx + dx / 2), y + t * (vy + dy / 2), vx + dx, vy + dy);
    },
  };
}

// One numeric scratch per sweep. A law author cannot hold the active storage
// or assign a grain other than the one selected by the owner.
export function integrate(
  law: FlightLaw,
  seconds: number,
  save: (n: number, x: number, y: number, vx: number, vy: number) => void,
) {
  let receiving = false,
    written = false,
    px = 0,
    py = 0,
    ux = 0,
    uy = 0;
  function write(x: number, y: number, vx: number, vy: number) {
    if (!receiving || written)
      throw Error("expected one synchronous position and velocity");
    written = true;
    px = x;
    py = y;
    ux = vx;
    uy = vy;
  }
  return (name: number, x: number, y: number, vx: number, vy: number) => {
    written = false;
    receiving = true;
    try {
      law.advance(seconds, x, y, vx, vy, write);
    } finally {
      receiving = false;
    }
    if (!written) throw Error("missing flight result");
    if (!Number.isFinite(px) || !Number.isFinite(py))
      throw Error("invalid grain position");
    save(name, px, py, ux, uy);
  };
}
