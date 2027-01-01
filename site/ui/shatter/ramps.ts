import { rampAt, type Ramp } from "../studio/easing";

// [LAW:one-source-of-truth] The normal slider supplies the starting value.
// Each range has its own clock, independent of the shape of its curve.
export const clocks = {
  pieces: "shatter", travel: "shatter", energy: "shatter",
  gatherPieces: "assemble", gatherTravel: "assemble", gatherEnergy: "assemble",
  exitScrambleSpeed: "shatter", exitHold: "shatter", exitDuration: "shatter",
  shatter: "starts", shatterMotion: "shatter", shatterStagger: "order",
  assemble: "starts", assembleMotion: "assemble", assembleStagger: "order",
  scrambleSpeed: "assemble", hold: "assemble", duration: "assemble", speed: "scene", gravity: "scene", tokens: "reading",
} as const;
export type Quantity = keyof typeof clocks;
export type Ramps = Partial<Record<Quantity, Ramp>>;

// A stopped clock cannot advance through the rest of its own curve.
// Keep forward motion even if the curve crosses zero.
export function forwardRate(start: number, ramp: Ramp | undefined, progress: number) {
  const floor = Math.min(.05, start, ramp?.to ?? start);
  return Math.max(floor, rampAt(start, ramp, progress));
}
