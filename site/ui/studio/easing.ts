export type Cubic = { kind: "cubic"; x1: number; y1: number; x2: number; y2: number };
export type Spring = { kind: "spring"; mass: number; stiffness: number; damping: number };
export type Curve = Cubic | Spring;
export type Ramp = { curve: Curve; to: number };

export function rampAt(start: number, ramp: Ramp | undefined, progress: number) {
  if (!ramp) return start;
  return start + (ramp.to - start) * evaluate(ramp.curve, progress);
}

// [LAW:one-source-of-truth] The editor and imported presets use the same
// parameter ranges. A Bézier handle can overshoot only on the value axis.
export const bounds = {
  x1: [0, 1], y1: [-1, 2], x2: [0, 1], y2: [-1, 2],
  mass: [.1, 10], stiffness: [1, 1000], damping: [1, 100],
} as const;

export function parseCurve(value: unknown): Curve {
  if (!value || typeof value !== "object" || !("kind" in value)) throw Error("Missing easing curve.");
  const input: Record<string, unknown> = value;
  function read(name: keyof typeof bounds) {
    const n = input[name], [min, max] = bounds[name];
    if (typeof n !== "number" || !(n >= min && n <= max)) throw Error("Invalid easing parameter " + name + ".");
    return n;
  }
  if (value.kind === "cubic")
    return { kind: "cubic", x1: read("x1"), y1: read("y1"), x2: read("x2"), y2: read("y2") };
  if (value.kind === "spring")
    return { kind: "spring", mass: read("mass"), stiffness: read("stiffness"), damping: read("damping") };
  throw Error("Unknown easing curve.");
}

function coordinate(t: number, a: number, b: number) {
  const u = 1 - t;
  return t * (3 * u * (u * a + t * b) + t * t);
}

// Displacement from rest over the time for the slowest decay to reach 1%.
// Use only decaying exponentials even for very stiff damping.
function spring({ mass, stiffness, damping }: Spring, p: number) {
  const decay = damping / (2 * mass), natural2 = stiffness / mass;
  const difference = natural2 - decay * decay;
  const w = Math.sqrt(Math.abs(difference));
  const elapsed = p * Math.log(100);
  const envelope = Math.exp(-elapsed);
  if (difference === 0) return 1 - envelope * (1 + elapsed);
  if (difference > 0) {
    const angle = w * elapsed / decay;
    return 1 - envelope * (Math.cos(angle) + decay / w * Math.sin(angle));
  }
  const slow = natural2 / (decay + w);
  return 1 - envelope * (1 - slow / (2 * w) * Math.expm1(-2 * w * elapsed / slow));
}

export function evaluate(curve: Curve, progress: number): number {
  if (progress <= 0) return 0;
  if (progress >= 1) return 1;
  if (curve.kind === "spring") return spring(curve, progress);
  if (curve.x1 === curve.y1 && curve.x2 === curve.y2) return progress;
  // Time is the x coordinate. Bisection also works at vertical tangents
  // where a derivative-based inverse can divide by zero.
  let lo = 0, hi = 1;
  for (let i = 0; i < 32; ++i) {
    const t = (lo + hi) / 2;
    const x = coordinate(t, curve.x1, curve.x2);
    if (x === progress) return coordinate(t, curve.y1, curve.y2);
    if (x < progress) lo = t;
    else hi = t;
  }
  return coordinate((lo + hi) / 2, curve.y1, curve.y2);
}
