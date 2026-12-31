import {
  captureTick,
  directionalSource,
  reflectBand,
  sampleField,
  sameWorldPoint,
  type DirectionalSource,
  type Tick,
  type Field,
  type IncidentLight,
  type ReceivedBeam,
} from "@promptctl/candymotion";
import { bands, type Band } from "./filter-bands.js";
import { throughGlass, type Caster } from "./glass-path.js";

// Capture one spot and one instant before asking any source for its paths.
export function illuminateInk(
  spot: DirectionalSource<"world">,
  when: Tick,
  index: number,
  lamps: Iterable<Field<IncidentLight>>,
  casters: readonly Caster[],
) {
  const { at, forward } = directionalSource(spot.at, spot.forward);
  const stamp = captureTick(when);
  const beams = new Map<Band, ReceivedBeam[]>(bands.map((band) => [band, []]));
  for (const lamp of lamps) {
    const {
      at: measured,
      when: time,
      paths,
      source,
    } = sampleField(lamp, at, stamp);
    if (
      captureTick(time).value !== stamp.value ||
      !sameWorldPoint(measured, at)
    )
      throw RangeError("illumination belongs to a different point or tick");
    for (const { path, bands: transmitted } of throughGlass(
      { at, when: stamp, paths, source },
      casters,
    )) {
      const aperture = path.kind === "finite" ? path.aperture : undefined;
      for (const { band, emerging } of transmitted) {
        beams.get(band)!.push({
          source,
          aperture,
          towardSource: path.towardSource,
          normal: emerging,
        });
      }
    }
  }
  const readings = bands.map((band) =>
    Object.freeze({
      band,
      result: reflectBand(forward, index, beams.get(band)!),
    }),
  );
  return Object.freeze({
    at,
    forward,
    when: stamp,
    readings: Object.freeze(readings),
  });
}
