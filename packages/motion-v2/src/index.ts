export { accepted, current, type InputAt } from "./input.js";
export {
  whole,
  portion,
  type Portion,
  type OutputBinding,
  type Output,
} from "./output.js";
export { finishContribution, skipContribution } from "./contribution.js";
export type { Trace, TraceChanges, Cause } from "./trace.js";
export type { AssignmentRecord } from "./writes.js";
export type { Trigger } from "./work.js";
export type { Scheduled } from "./schedule.js";
export type { Inspection, Installed, TimedRequests } from "./inspection.js";
export type { CycleEdge } from "./order.js";
export { propose } from "./description.js";
export type {
  Operation,
  Point,
  Quantity,
  Receiver,
  Relationship,
  State,
  Subject,
} from "./description.js";
export * from "./geometry.js";
export * from "./bonds.js";
export {
  fracturePlane,
  type FracturePlane,
  type FracturePath,
  type FractureBalance,
  type WorkDeposit,
} from "./fracture-work.js";
export {
  damageHistory,
  damageTap,
  proposeDamage,
  type DamageHistory,
  type DamageLaw,
  type DamageTap,
} from "./bond-damage.js";
export {
  grains,
  population,
  captureDisplacement,
  type Grains,
  type GrainId,
  type GrainEdit,
  type Emission,
  type Displacement,
  type VisitGrain,
} from "./grains.js";
export {
  flight,
  acceleratedFlight,
  interactingFlight,
  stockedFlight,
  discs,
  discFlights,
  setDiscContact,
  cohesion,
  wind,
  type DiscFlight,
  type DiscPair,
  captureLaunch,
  type Flight,
  type Launch,
  type GrainMass,
  type MassCapability,
} from "./flight.js";
export type { Cohesion, CohesionOptions } from "./cohesion.js";
export {
  velocityField,
  linearDrag,
  type WindLoad,
  type WindReceipt,
  type WindOptions,
  type WindResponse,
} from "./wind.js";
export type { DiscContact, DiscImpulse } from "./disc-motion.js";
export {
  emitter,
  type Emitter,
  type ShapedEmitter,
  type AlongEmitter,
  type ShapedStreamingEmitter,
  type StreamingEmitter,
  type FlightPopulation,
  type ControlledEmitterOptions,
  type ControlledEmitter,
  type ControlledStreamingEmitter,
} from "./emitter.js";
export type { GrainReceipt } from "./grain-life.js";
export type { GrainStream } from "./stream.js";
export type { EmitterOptions, GrainLifetime } from "./grain-source.js";
export type { Spray, SprayAim } from "./spray.js";
export { captureStockBirth, type StockBirth } from "./grain-stock.js";
export { captureGrainImpulse, type GrainImpulse } from "./grain-impulse.js";
export {
  captureGrainAcceleration,
  type GrainAcceleration,
} from "./grain-acceleration.js";
export { neighbors } from "./neighbors.js";
export {
  interact,
  separation,
  type GrainInteraction,
  type GrainSample,
  type PairImpulse,
  type InteractionFlight,
} from "./grain-interaction.js";
export type { Positions } from "./positions.js";
export {
  ballistic,
  type FlightLaw,
  type AcceleratedFlightLaw,
  type Acceleration,
} from "./trajectory.js";
export * from "./grain-rows.js";
export {
  partitionAtSites,
  dividePlate,
  fracturePlate,
  type Division,
  type DivisionSeam,
  type FractureLayout,
} from "./division.js";
export * from "./tension.js";
export { fixedMoment, inducedMoment } from "./magnetic-response.js";
export { mapCut } from "./correspondence.js";
export { cut, type CutPart, type CutEdge } from "./cut.js";
export {
  Region,
  sameRegion,
  measure,
  centroid,
  plateMass,
  area,
  locate,
  boundaryNormal,
  type Normal,
  type RimEdge,
  type RimPoint,
} from "./region.js";
export { signedDistance, nearest, type Nearest } from "./rim.js";
export {
  firstExit,
  materialSpans,
  orderAlong,
  type MaterialExit,
  type MaterialSpan,
  type SpanEnd,
} from "./ray-exit.js";
export * from "./perspective.js";
export * from "./colour.js";
export {
  polyline,
  centredSites,
  closedPolyline,
  type Polyline,
  type ClosedPolyline,
  type ClosedPathSample,
  type PathKnot,
  type PathSample,
} from "./path.js";
export { pitchSites, type PitchLayout, type PitchSite } from "./pitch.js";
export {
  beginFront,
  connectedRoute,
  type FrontTime,
  type MaterialFront,
  type MaterialRoute,
  type MeasuredBridge,
} from "./material-front.js";
export type { BoxDimensions, BoxShape } from "./box.js";
export {
  firstEncounter,
  type Encounter,
  type TranslatingBox,
} from "./encounter.js";
export {
  intersectRegions,
  uniteRegions,
  subtractRegions,
  type RegionIntersection,
  type CombinedRegion,
  type CombinedRim,
  type RimOrigin,
  type RimSample,
} from "./combine.js";
export {
  footprintCoverage,
  type FootprintCoverage,
  type Obstacle,
} from "./footprint.js";
export type * from "./loads.js";
export * from "./membership.js";
export type { Additions } from "./declaration.js";
export type { Checkpoint, Pair, Continuation } from "./continuation.js";
export type { Control, Response, Respond } from "./responses.js";
export type { Watch, Subscription, Sample, AcceptedInputs } from "./watch.js";
export type { Outcome, Fault, Busy } from "./outcome.js";
export type { Tick } from "./description.js";
export type { TransferLink } from "./occurrence.js";
export type {
  ContributionOrigin,
  Recipients,
  Supply,
  Flow,
  TransferEnd,
  Route,
} from "./contribution.js";
export type { MaterialEdit } from "./declaration.js";
export type { ComputedReceiving, Receiving, Transformation } from "./access.js";
export type { AdvanceNeed, Need } from "./needs.js";
export { measurements, exchange } from "./evolution.js";
export type {
  Transfer,
  Occurrence,
  Retirement,
  Delivery,
  Cursor,
  Readers,
  Payload,
  Producers,
} from "./occurrence.js";
export type {
  Activity,
  TimedOccurrence,
  Exchange,
  Evolution,
  Evolved,
  LostState,
} from "./evolution.js";
export type { Interval, Step } from "./description.js";
export type { Elapsed, Advance, Forecast } from "./clock.js";
export type {
  Identity,
  Events,
  Reading,
  Reference,
  Lifetime,
  Location,
} from "./access.js";
export type { Requirement, Declarations, Endpoints } from "./requirements.js";
export type { Segment, Span, Patch } from "./coverage.js";
export type { Projection } from "./operation.js";
export type { Local, Query } from "./access.js";
export type { TimedEdit, Edit, Bindings } from "./edit.js";
export type {
  Description,
  Capture,
  Retention,
  Exact,
  Batch,
  Scalar,
} from "./values.js";
export { claim, type Claim, type Reservation } from "./requirements.js";
export type { Slot, Claimable } from "./access.js";
export type { Provider } from "./requirements.js";
export {
  bearingCosine,
  cone,
  directionalSource,
  sameBearingDirection,
  rayToSquare,
  unitBearing,
  type Bearing,
  type DirectionalSource,
} from "./source.js";
export { sampleField, type Field } from "./field.js";
export {
  captureIncidentLight,
  incidentLight,
  type Aperture,
  type IncidentLight,
  type IncidentPath,
  type Lamp,
} from "./incident-light.js";
export { projectIrradiance, sumIrradiance } from "./irradiance.js";
export { reflectAt, reflectBand, type ReceivedBeam } from "./reflection.js";
export { transmit } from "./transmission.js";
export {
  placedVectorField,
  type LocalVector,
  type VectorFieldPlacement,
} from "./vector-field.js";
export {
  additiveField,
  type AdditiveSource,
  type Superposed,
} from "./additive-field.js";
export type { WorldVector } from "./description.js";
export {
  inverseSquare,
  radialField,
  type DistanceLaw,
} from "./radial-field.js";
export { parallelFan } from "./fan.js";
export { captureTick } from "./description.js";
export { captureWorldPoint, sameWorldPoint } from "./physical-point.js";
export {
  materialFrame,
  mountedSource,
  plateFrame,
  pointVelocity,
  worldPoint,
  type Placement,
  type Velocity,
  type RigidMotion,
} from "./placement.js";
export {
  compositeInk,
  straightInk,
  premultipliedInk,
  type Ink,
  type InkSample,
  type StraightInk,
  type PremultipliedInk,
} from "./ink.js";
export { stripePhase } from "./stripe.js";
export * from "./terminal.js";
export {
  activate,
  actionHost,
  actionPresentation,
  argumentContract,
  displayAction,
  displayCommand,
  installAction,
  installArgumentAction,
  type ActionInput,
  type ActionPresentation,
  type ActionRef,
  type ActionWorld,
  type Activation,
  type ArgumentAction,
  type ArgumentActionRef,
  type ArgumentContract,
  type DisplayedAction,
  type LiveAction,
  type PickedAction,
} from "./actions.js";
export * from "./refit.js";

export * from "./picking.js";

export * from "./gestures.js";
export * from "./retained.js";
export * from "./presentation.js";

export * from "./raster.js";
export * from "./display-device.js";
export {
  sampleStock,
  installSampleStock,
  drawEvents,
  type DrawEvent,
  type SampleMember,
  type SampleStock,
} from "./draw.js";
export type { MaterialSite } from "./site-cells.js";
export * from "./propagation.js";
export {
  physicalMaterials,
  surfaceDensity,
  type PhysicalMaterial,
  type CohesiveLaw,
} from "./physical-material.js";
export * from "./fracture-preparation.js";
export { tessellate, type Triangle } from "./mesh.js";
export { cornerPatch, type FaceCorner } from "./corners.js";
export type { TextureCoordinate } from "./texture.js";
export {
  measureAxial,
  springTension,
  type AxialReading,
  type MovingPoint,
  type Elasticity,
} from "./axial.js";
