import type { Scene, Strike } from "@promptctl/candymotion/rapier";
export const block = Symbol("box"),
  floor = Symbol("support");
export const supported = {
  gravity: { x: 0, y: -10 },
  bodies: [
    {
      id: block,
      x: 0,
      y: 2,
      halfWidth: 1,
      halfHeight: 0.5,
      motion: { kind: "dynamic", density: 1 },
    },
    {
      id: floor,
      x: 0,
      y: -0.25,
      halfWidth: 6,
      halfHeight: 0.25,
      motion: { kind: "fixed" },
    },
  ],
} as const satisfies Scene;
export function strike(x: number, y: number, impulse = 4): Strike {
  return {
    target: { id: block, accepts: "N s" },
    at: { frame: "world", x: x + 0.5, y },
    x: { unit: "N s", value: 0 },
    y: { unit: "N s", value: impulse },
  };
}
export function copyStrike({ target, at, x, y }: Strike): Strike {
  return { target: { ...target }, at: { ...at }, x: { ...x }, y: { ...y } };
}
