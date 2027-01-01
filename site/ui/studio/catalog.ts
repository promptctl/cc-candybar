import { spin } from "./spin";
import { shadow } from "./shadow";
import { destinations } from "./links";
import type { Instrument } from "./instrument";

const scenes: Record<string, Instrument> = { spin, shadow };
export const instruments = destinations.map(({ slug }) => {
  const scene = scenes[slug];
  if (!scene) throw Error("Missing studio scene for " + slug);
  return scene;
});
