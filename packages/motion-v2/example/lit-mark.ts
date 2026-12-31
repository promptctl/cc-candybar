import {
  reflectBand,
  sampleField,
  type DirectionalSource,
  type Tick,
  type incidentLight,
  type ReceivedBeam,
} from "@promptctl/candymotion";
import { bands, type Band } from "./filter-bands.js";
import { throughGlass, type Caster } from "./glass-path.js";

// Sample all selected sources at the same material mark and accepted instant.
// The coating receives only the emerging beam in the selected band.
export function illuminateInk(
  spot: DirectionalSource<"world">,
  when: Tick,
  index: number,
  lamps: Iterable<ReturnType<typeof incidentLight>>,
  casters: readonly Caster[],
) {
  const beams = new Map<Band, ReceivedBeam[]>(bands.map((band) => [band, []]));
  for (const lamp of lamps) {
    const light = sampleField(lamp, spot.at, when);
    for (const ray of throughGlass(light, casters)) {
      const { path, source } = ray;
      const aperture = path.kind === "finite" ? path.aperture : undefined;
      for (const { band, emerging } of ray.bands) {
        beams.get(band)!.push({
          source,
          aperture,
          towardSource: path.towardSource,
          normal: emerging,
        });
      }
    }
  }
  return Object.freeze(
    bands.map((band) =>
      Object.freeze({
        band,
        result: reflectBand(spot.forward, index, beams.get(band)!),
      }),
    ),
  );
}
