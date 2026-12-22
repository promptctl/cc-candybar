export {
  MotionError,
  signal,
  type Action,
  type ActionAt,
  type Camera,
  type View,
  type Clock,
  type Frame,
  type MemberState,
  type Piece,
  type Presentation,
  type Reading,
  type Report,
  type Stop,
  type Vec,
  type World,
} from "./contract.js";
import { three as createDevice } from "./device.js";
import type { Device, Report } from "./contract.js";

export type { Device };
// [LAW:decomposition] Keep the concrete renderer out of the emitted public
// declarations. Consumers do not need Three.js declarations to use motion.
export const three: (report: (event: Report) => void) => Promise<Device> =
  createDevice;
export type { Layout, Stamp } from "./layout.js";
export { displayClock, displayWake, type DisplayClock } from "./scheduler.js";
export { motion } from "./motion.js";
export { elements, type Elements } from "./elements.js";
export { rich, type Geometry, type RichCommit } from "./rich.js";
export { follow, material, type Rule, type Setup } from "./rules.js";
