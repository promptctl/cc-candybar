import {
  measureAxial,
  springTension,
  materialFrame,
  type MovingPoint,
} from "@promptctl/candymotion";
import { at } from "./plate.js";

export function end(x: number, y: number, dx: number, dy: number): MovingPoint {
  return {
    at: { frame: "world", x, y },
    velocity: { frame: "world", xPerSecond: dx, yPerSecond: dy },
  };
}
export function spring(k: number, rest = 1) {
  return {
    restLength: { unit: "m", value: rest },
    stiffness: { unit: "N/m", value: k },
    damping: { unit: "N s/m", value: 4 },
  } as const;
}
export function close(n: number, target: number) {
  if (!(Math.abs(n - target) < 1e-12))
    throw Error(`expected ${target}, got ${n}`);
}
for (const drift of [0, 16])
  for (const speed of [-0.5, 0.5])
    for (const turn of [false, true]) {
      const a = end(0, 0, drift, drift);
      const b = turn
        ? end(0, 1.1, drift - 2, drift + speed)
        : end(1.1, 0, drift + speed, drift - 2);
      const meter = measureAxial(a, b, { unit: "m", value: 1 });
      close(meter.length.value, 1.1);
      close(meter.extension.value, 0.1);
      close(meter.separationSpeed.value, speed);
      close(springTension(meter, spring(100)).value, speed > 0 ? 12 : 8);
      close(springTension(meter, spring(200)).value, speed > 0 ? 22 : 18);
    }
const origin = end(0, 0, 0, 0);
const compressed = measureAxial(
  origin,
  end(0.875, 0, 0, 0),
  spring(1).restLength,
);
close(springTension(compressed, spring(80)).value, -10);
const frame = materialFrame(at(0, 0), 1);
const location = { x: 2 ** 54, y: 0, angle: 0 };
const anchors = [0, 1.125].map((x) => ({
  ...origin,
  at: frame.world(at(x, 0), location),
}));
close(
  measureAxial(anchors[0]!, anchors[1]!, spring(80).restLength).extension.value,
  0.125,
);
try {
  measureAxial(origin, origin, spring(1).restLength);
  throw Error("invented axis");
} catch (e) {
  if (!(e instanceof RangeError)) throw e;
}

// The length rounds to 1 m, but the transverse offset still stores strain.
const small = measureAxial(
  origin,
  end(1, 2 ** -28, 0, 0),
  spring(1).restLength,
);
close(small.length.value, 1);
close(springTension(small, spring(2 ** 57)).value, 1);
