import {
  bearingCosine,
  cone,
  pointAlongBearing,
  projectIrradiance,
  type Bearing,
  type IncidentLight,
  type Point,
} from "@promptctl/candymotion";

type Position = Point<"world">;
type Screen = (from: Position, to: Position) => symbol | undefined;

// All casters on this bench are within two metres of the detector.
// A parallel beam has an upstream limit here, but no point of emission.
const bench = { unit: "m", value: 2 } as const;

export function throughShutter(
  { source, at, when, paths }: IncidentLight,
  screen: Screen,
  aperture?: { readonly forward: Bearing; readonly minimum: number },
) {
  const rays = paths.map((path) => {
    const from =
      path.kind === "finite"
        ? path.from
        : pointAlongBearing(at, path.towardSource, bench);
    const admitted =
      !aperture ||
      cone({ at: from, forward: aperture.forward }, aperture.minimum)(at);
    const blockedBy = screen(from, at);
    return Object.freeze({ path, admitted, blockedBy });
  });
  return Object.freeze({ source, at, when, rays: Object.freeze(rays) });
}

export type Exposure = ReturnType<typeof throughShutter>;

export function openRay(ray: Exposure["rays"][number]) {
  return ray.admitted && ray.blockedBy === undefined;
}

export function readMeter(sample: Exposure, face: Bearing) {
  let value = 0;
  for (const ray of sample.rays) {
    if (!openRay(ray)) continue;
    const { normal, towardSource } = ray.path;
    value += projectIrradiance(normal, bearingCosine(face, towardSource)).value;
  }
  return { unit: "W/m²" as const, value };
}

// The alignment gauge sees the admitted aperture identities even
// without a coating or a declared surface normal.
export function aligned(sample: Exposure) {
  return sample.rays.flatMap((ray) =>
    openRay(ray) && ray.path.kind === "finite" ? [ray.path.aperture] : [],
  );
}
