import {
  ballistic,
  separation,
  type Flight,
  type Launch,
} from "@promptctl/candymotion";
export function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}
export function close(actual: number | undefined, expected: number) {
  check(
    actual !== undefined && Math.abs(actual - expected) < 1e-12,
    `expected ${expected}, got ${actual}`,
  );
}
export const ms = (value: number) => ({
  unit: "simulation ms" as const,
  value,
});
export const host = (value: number) => ({ unit: "host ms" as const, value });
export const mass = (value: number) => ({ unit: "kg" as const, value });
export const zero = { unit: "m/s²", value: 0 } as const;
export const law = ballistic({ frame: "world", x: zero, y: zero });
export const range = { unit: "m", value: 0.75 } as const;
export const rule = separation(range, { unit: "N s", value: 0.6 });
export function launch(number: number, x: number, vx = 0): Launch {
  return {
    number,
    at: { frame: "world", x, y: 0 },
    velocity: { frame: "world", xPerSecond: vx, yPerSecond: 0 },
  };
}
export function grain(frame: Flight, n: number, x: number, vx: number) {
  const id = frame.member(n);
  check(id, `missing grain ${n}`);
  close(frame.get(id)?.x, x);
  close(frame.velocity(id)?.xPerSecond, vx);
}
export function refused(action: () => { accepted: boolean }) {
  try {
    return !action().accepted;
  } catch {
    return true;
  }
}
