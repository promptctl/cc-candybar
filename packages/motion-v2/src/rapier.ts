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
  assemblyWithReception,
  assemblyWithStock,
  type Body,
  type PartitionedPlate,
  type InertialBox,
  type ReceptionAssembly,
  type BodyEdit,
  type Assembly,
  type Box,
  type Scene,
  type Frame,
  type AssemblyFrame,
  type Pose,
} from "./rigid.js";
export { collision, lamina, type Material, type Scale } from "./profile.js";

export {
  captureLoad,
  actuation,
  separating,
  type Actuation,
  type AssemblyInput,
  type BodyImpulse,
  type BodyForce,
  type BodyLoad,
  type Strike,
} from "./point-load.js";

export { onCarrier, type Separation } from "./separation.js";
export {
  plateStock,
  type PlateStock,
  type StockMember,
} from "./plate-stock.js";
export type { BodyId, BodyIdentity } from "./roster.js";
export type {
  Attachment,
  Connection,
  ConnectionId,
  ConnectionIdentity,
  Fasten,
  Follow,
  Pin,
} from "./connection.js";
export { contactOf, type Contact } from "./contacts.js";
export { impactAt, impactOn, ratedImpact, type Impact } from "./impact.js";
export {
  breakOnImpact,
  type ImpactBreak,
  type ImpactResponse,
} from "./impact-response.js";

export {
  captureReception,
  reception,
  type Reception,
  type ReceptionResult,
  type ReceptionWitness,
} from "./reception.js";

export {
  bodyPointVelocity,
  type CollectedParcel,
  type MassProperties,
  type MassReading,
} from "./body-mass.js";

export {
  offerStockToGrains,
  type GrainShare,
  type StockAllocation,
  type StockHandoff,
} from "./stock-handoff.js";
export type { GrainLayout, StockDeparture } from "./stock-departure.js";
export { mountedEmitter, type MountedEmitter } from "./mounted-emitter.js";
export {
  fractureSites,
  type FractureMotion,
  type FractureSite,
} from "./fracture-sites.js";
export { sprayOnBreak } from "./fracture-emitter.js";
export {
  springForces,
  type SpringAnchor,
  type SpringMaterial,
} from "./spring.js";
export {
  attachSpring,
  followFracture,
  type ElasticPath,
  type ElasticEnd,
  type ElasticState,
  type ElasticStep,
  type ElasticReading,
  type ElasticLink,
} from "./elastic-link.js";

export {
  Departure,
  type DepartureReceipt,
  type SignedImpulse,
} from "./departure.js";
export { releaseWhenClear } from "./release-when-clear.js";
