export type { AirSample } from "./air.js";
export {
  MotionError,
  signal,
  type Action,
  type ActionAt,
  type Camera,
  type View,
  type Clock,
  type Deformation,
  type Contact,
  type ContactEndpoint,
  type SurfaceContact,
  type Exchange,
  type Fracture,
  type FractureState,
  type Transport,
  type Frame,
  type Observation,
  type ParticleBatch,
  type GasExchange,
  type MemberState,
  type Milestone,
  type Piece,
  type Presentation,
  type Reading,
  type Stop,
  type ThermalBody,
  type ThermalParticipant,
  type ThermalSampleBatch,
  type ThermalSummary,
  type ThermalTransfer,
  type Vec,
} from "./contract.js";
import { three as createDevice } from "./device.js";
import type { Device, Report, World } from "./browser.js";

export type { Device, Report, World };
export { contactStress } from "./contacts.js";
// [LAW:decomposition] Keep the concrete renderer out of the emitted public
// declarations. Consumers do not need Three.js declarations to use motion.
export const three: (report: (event: Report) => void) => Promise<Device> =
  createDevice;
export { pixelsPerMetre, type Layout, type Stamp } from "./layout.js";
export { displayClock, displayWake, type DisplayClock } from "./scheduler.js";
export { motion } from "./motion.js";
export {
  scramble,
  backspace,
  scrambleOut,
  type Ink,
  type ScrambleOptions,
} from "./ink.js";
export type { ColorRange } from "./button.js";
export { fillRasterText } from "./canvas-text.js";
export { elements, type Elements } from "./elements.js";
export { rich, type Geometry, type RichCommit } from "./rich.js";
export { events, type Stream } from "./events.js";
export {
  deposit,
  afterAssembly,
  heat,
  replace,
  strike,
  transfer,
  type Checkpoint,
  type Fork,
  type Operation,
  type Recording,
} from "./edit.js";
export {
  point,
  impulse,
  type ControlPoint,
  type DepositOptions,
  type DepositSampleInput,
  type EnvironmentOptions,
  type DebrisOptions,
  type AirOptions,
  type FanOptions,
  type WindOptions,
  type FractureOptions,
  type GatherOptions,
  type AssembleOptions,
  type ShatterOptions,
  type Trigger,
  type HeatOptions,
  type Impulse,
  type LampOptions,
  type PopulationOptions,
  type ThermalOptions,
  type TransferOptions,
} from "./values.js";
export {
  cord,
  assemble,
  shatter,
  chain,
  type Assemble,
  type Shatter,
  damper,
  debris,
  drive,
  elevation,
  environment,
  wind,
  air,
  fan,
  follow,
  free,
  gather,
  grab,
  hold,
  initial,
  instant,
  kick,
  lamp,
  material,
  observeTouches,
  pivot,
  population,
  rail,
  samples,
  solid,
  spring,
  thermal,
  weld,
  type Anchor,
  type ContactProperties,
  type Installation,
  type Population,
  type Rule,
  type Setup,
} from "./rules.js";
