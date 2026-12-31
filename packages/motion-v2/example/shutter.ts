import {
  bearingCosine,
  captureIncidentLight,
  cone,
  rayToSquare,
  projectIrradiance,
  sumIrradiance,
  type Bearing,
  type IncidentLight,
  type IncidentPath,
  type Point,
} from "@promptctl/candymotion";

type Position = Point<"world">;
type Screen = (from: Position, to: Position) => symbol | undefined;

// The detector sits at the centre of a four-metre square bench.
// A parallel beam has an upstream limit here, but no point of emission.
const halfWidth = { unit: "m", value: 2 } as const;

export function upstream(path: IncidentPath, at: Position) {
  return path.kind === "finite"
    ? path.from
    : rayToSquare(at, path.towardSource, halfWidth);
}

export function throughShutter(
  sample: IncidentLight,
  screen: Screen,
  opening?: { readonly forward: Bearing; readonly minimum: number },
) {
  const { source, at, when, paths } = captureIncidentLight(sample);
  const rays = paths.map((path) => {
    const from = upstream(path, at);
    const admitted =
      !opening ||
      cone({ at: from, forward: opening.forward }, opening.minimum)(at);
    const blockedBy = screen(from, at);
    return Object.freeze({ path, admitted, blockedBy });
  });
  return Object.freeze({ source, at, when, rays: Object.freeze(rays) });
}

export type ScreenedLight = ReturnType<typeof throughShutter>;

export function openRay(ray: ScreenedLight["rays"][number]) {
  return ray.admitted && ray.blockedBy === undefined;
}

export function readMeter(sample: ScreenedLight, face: Bearing) {
  const terms = [];
  for (const ray of sample.rays) {
    if (!openRay(ray)) continue;
    const { normal, towardSource } = ray.path;
    terms.push(projectIrradiance(normal, bearingCosine(face, towardSource)));
  }
  return sumIrradiance(terms);
}

// The alignment gauge sees the admitted aperture identities even
// without a coating or a declared surface normal.
export function aligned(sample: ScreenedLight) {
  return sample.rays.flatMap((ray) =>
    openRay(ray) && ray.path.kind === "finite" ? [ray.path.aperture] : [],
  );
}
