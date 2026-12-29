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
