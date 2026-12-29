import type { Strike, BodyLoad, BodyImpulse, BodyForce } from "./rigid.js";
import * as rapier from "@promptctl/rapier2d-compat";

// The fork decodes its embedded bytes on each call. Its WASM belongs to
// this exact module instance, even when another copy has the same version.
let ready: Promise<typeof rapier> | undefined;
export function loadRapier(): Promise<typeof rapier> {
  return (ready ??= rapier.init().then(
    () => rapier,
    (error: unknown) => {
      ready = undefined;
      throw error;
    },
  ));
}

export {
  boxes,
  assembly,
  type Body,
  type BodyEdit,
  type BodyId,
  type BodyIdentity,
  type BodyImpulse,
  type BodyForce,
  type BodyLoad,
  type Assembly,
  type Box,
  type Scene,
  type Frame,
  type Strike,
  type Pose,
} from "./rigid.js";
export { collision, lamina, type Material, type Scale } from "./profile.js";

// Retain only the data declared by the load contract. In particular
// copying the point alone would still share a mutable local-frame object.
export function captureLoad(load: BodyImpulse): BodyImpulse;
export function captureLoad(load: BodyForce): BodyForce;
export function captureLoad(load: Strike): Strike;
export function captureLoad(load: BodyLoad): BodyLoad;
export function captureLoad({
  target,
  x,
  y,
  at,
}: Strike | BodyLoad): Strike | BodyLoad {
  const frame = at.frame;
  return {
    target: { id: target.id, accepts: target.accepts },
    x: { unit: x.unit, value: x.value },
    y: { unit: y.unit, value: y.value },
    at: {
      frame: frame === "world" ? frame : { local: frame.local },
      x: at.x,
      y: at.y,
    },
  } as Strike | BodyLoad;
}
