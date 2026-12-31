import type { Point, Quantity, Tick } from "./description.js";
import { fieldContext, type Field } from "./field.js";
import { irradiance } from "./irradiance.js";
import { captureWorldPoint } from "./physical-point.js";
import { inverseSquare, radialPath } from "./radial-field.js";
import { readBearing, type Bearing } from "./source.js";

/** A named point of emission. An aperture's intensity is its own share. */
export interface Aperture {
  readonly id: symbol;
  readonly at: Point<"world">;
  readonly intensity: Quantity<"W/sr">;
}

export type Lamp =
  | (Aperture & { readonly kind: "point" })
  | {
      readonly kind: "strip";
      readonly id: symbol;
      readonly apertures: readonly [Aperture, Aperture, ...Aperture[]];
    }
  | {
      readonly kind: "parallel";
      readonly id: symbol;
      /** Direction of travel from the light to the receiver. */
      readonly direction: Bearing;
      readonly normal: Quantity<"W/m²">;
    };

/** Normal irradiance precedes the receiver's projection and material response. */
export type IncidentPath = {
  readonly normal: Quantity<"W/m²">;
  readonly towardSource: Bearing;
} & (
  | {
      readonly kind: "finite";
      readonly from: Point<"world">;
      readonly aperture: symbol;
    }
  | { readonly kind: "parallel" }
);

export interface IncidentLight {
  readonly source: symbol;
  readonly at: Point<"world">;
  readonly when: Tick;
  readonly paths: readonly IncidentPath[];
}

function capturePath(path: IncidentPath): IncidentPath {
  const kind = path.kind;
  const towardSource = Object.freeze(readBearing(path.towardSource));
  const normal = Object.freeze({
    unit: "W/m²" as const,
    value: irradiance(path.normal),
  });
  switch (kind) {
    case "parallel":
      return Object.freeze({ kind, towardSource, normal });
    case "finite": {
      const aperture = path.aperture;
      if (typeof aperture !== "symbol")
        throw RangeError("expected an aperture identity");
      const from = Object.freeze(captureWorldPoint(path.from));
      return Object.freeze({ kind, aperture, from, towardSource, normal });
    }
    default:
      throw RangeError("unknown incident path");
  }
}

/** Detach a measured field before the provider reuses an aperture row. */
export function captureIncidentLight(sample: IncidentLight): IncidentLight {
  const source = sample.source;
  if (typeof source !== "symbol") throw RangeError("expected a lamp identity");
  const { at, when } = fieldContext(sample.at, sample.when);
  const rows = sample.paths;
  const count = rows.length;
  if (!Number.isSafeInteger(count) || count < 0)
    throw RangeError("invalid path count");
  const paths: IncidentPath[] = [];
  for (let i = 0; i < count; i++) {
    const path = rows[i];
    if (!path) throw RangeError("missing incident path");
    paths.push(capturePath(path));
  }
  return Object.freeze({ source, at, when, paths: Object.freeze(paths) });
}

function apertureField(
  id: symbol,
  aperture: Pick<Aperture, "at" | "intensity">,
) {
  const from = Object.freeze(captureWorldPoint(aperture.at));
  const law = inverseSquare(aperture.intensity);
  return (at: Point<"world">, when: Tick): IncidentPath => {
    const { x, y, distance } = radialPath(at, from);
    return Object.freeze({
      kind: "finite",
      aperture: id,
      from,
      towardSource: Object.freeze([x, y] as const),
      normal: Object.freeze(law(distance, when)),
    });
  };
}

function lampPaths(source: symbol, lamp: Lamp) {
  switch (lamp.kind) {
    case "point":
      return [apertureField(source, lamp)];
    case "strip": {
      const rows = lamp.apertures;
      const count = rows.length;
      if (!Number.isSafeInteger(count) || count < 2)
        throw RangeError("a strip requires at least two apertures");
      const ids = new Set<symbol>();
      const fields = [];
      for (let i = 0; i < count; i++) {
        const row = rows[i];
        if (!row) throw RangeError("missing aperture");
        const id = row.id;
        if (typeof id !== "symbol" || ids.has(id))
          throw RangeError("expected distinct aperture identities");
        ids.add(id);
        fields.push(apertureField(id, row));
      }
      return fields;
    }
    case "parallel": {
      const [x, y] = readBearing(lamp.direction);
      const value = irradiance(lamp.normal);
      const path: IncidentPath = Object.freeze({
        kind: "parallel",
        towardSource: Object.freeze([-x, -y] as const),
        normal: Object.freeze({ unit: "W/m²", value }),
      });
      return [() => path];
    }
    default:
      throw RangeError("unknown lamp geometry");
  }
}

/** Sample one band at a world point without requiring a surface or a camera. */
export function incidentLight(lamp: Lamp): Field<IncidentLight> {
  const source = lamp.id;
  if (typeof source !== "symbol") throw RangeError("expected a lamp identity");
  const paths = lampPaths(source, lamp);
  return Object.freeze<Field<IncidentLight>>({
    sample(point, time) {
      const { at, when } = fieldContext(point, time);
      return Object.freeze({
        source,
        at,
        when,
        paths: Object.freeze(paths.map((sample) => sample(at, when))),
      });
    },
  });
}
