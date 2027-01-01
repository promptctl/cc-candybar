import { ensureContrast, parseHexColor } from "@promptctl/rich-js";
import { TEXT_MIN_CONTRAST } from "../themes/decor.js";

// [LAW:one-source-of-truth] Both hosts light their meters and activity
// readings with the same lamp. Keep the palette stable as the light moves.
export const readingLamp = {
  height: 0.018,
  flow: 0.00035,
  parked: 0.00025,
  fill: 0.0003,
};

// A white Lambertian spotlight adds at most I/(π h²) times the surface
// luminance. Leave room for that gain on the darker colour even if the
// brighter one clips. Keep the ground unless ink alone cannot clear it.
const peak = Math.max(readingLamp.flow, readingLamp.parked, readingLamp.fill);
const floor =
  TEXT_MIN_CONTRAST * (1 + peak / (Math.PI * readingLamp.height ** 2));

export function litColors(color: string, background: string) {
  const paper = parseHexColor(background);
  const ink = ensureContrast(parseHexColor(color), paper, floor);
  return {
    foreground: ink.hex,
    background: ensureContrast(paper, ink, floor).hex,
  };
}
