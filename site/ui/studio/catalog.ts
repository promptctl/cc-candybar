import { spin } from "./spin";
import { shadow } from "./shadow";
import { destinations } from "./links";
import type { Instrument } from "./instrument";

const scenes: Instrument[] = [spin, shadow];
export const instruments = destinations.map(({ slug }) => {
  const scene = scenes.find(instrument => instrument.slug === slug);
  if (!scene) throw Error("Missing studio scene for " + slug);
  return scene;
});
