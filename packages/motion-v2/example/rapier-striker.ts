import type { Body, BodyId, Contact } from "@promptctl/candymotion/rapier";

export type Hit = Extract<Contact, { kind: "solved" }>;
export const shoe = (x: number, vx: number): Body => ({
  id: Symbol("lamp"),
  x,
  y: 0.54,
  friction: 0,
  shape: { kind: "box", halfWidth: 1, halfHeight: 0.5 },
  motion: { kind: "dynamic", density: 1, vx, vy: -4 },
});
export const floor: Body = {
  id: Symbol("support"),
  x: 0,
  y: -0.5,
  friction: 0,
  shape: { kind: "box", halfWidth: 10, halfHeight: 0.5 },
  motion: { kind: "fixed" },
};

export function impact(
  contacts: readonly Contact[],
  a: BodyId,
  b: BodyId,
  minimum: number,
): Hit | undefined {
  return contacts.find(
    (hit): hit is Hit =>
      hit.kind === "solved" &&
      hit.began &&
      ((hit.from === a && hit.to === b) || (hit.to === a && hit.from === b)) &&
      Math.hypot(hit.impulse.x, hit.impulse.y) >= minimum,
  );
}
