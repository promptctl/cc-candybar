import { budget } from "./fit";
import { clocks, type Quantity } from "./ramps";
import type { Ramp } from "../studio/easing";

export const quantity = (key: string): key is Quantity => Object.hasOwn(clocks, key);
export const stagger = (key: string) => key === "shatterStagger" || key === "assembleStagger";
// [LAW:one-source-of-truth] Both directions count whole pieces and reserve zero for Auto.
export const pieceCount = (key: string) => key === "pieces" || key === "gatherPieces";
export const whole = (key: Quantity) => key === "tokens" || pieceCount(key) || stagger(key);

// [LAW:single-enforcer] Typed values and saved presets share the limits
// of the quantity itself. The initial slider span is just a starting view.
export function endpointError(key: Quantity, value: number) {
  if (!Number.isFinite(value)) return "Enter a number.";
  if (whole(key) && !Number.isInteger(value)) return "Use a whole number.";
  if (key === "tokens" && value > budget) return "The token budget is " + budget + ".";
  if (key === "speed" || clocks[key] === "starts" || key === "shatterMotion" || key === "assembleMotion")
    return value > 0 ? "" : "Speed must be greater than zero.";
  if (value < 0 && key !== "gravity" && key !== "scrambleSpeed" && key !== "exitScrambleSpeed")
    return "Use zero or a positive value.";
  return "";
}

// Dragging the start within the chosen interval must leave the rest
// of the track reachable, including after reloading a preset.
export type SliderRamp = Ramp & { sliderFrom?: number };
