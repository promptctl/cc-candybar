import { inUnit, type Point, type Quantity, type Tick } from "./description.js";
import { fieldContext, type Field } from "./field.js";
import { captureWorldPoint } from "./physical-point.js";
import { rotatedOffset } from "./planar.js";
import { inverseSquare } from "./radial-field.js";
import { checkBearing, type Bearing } from "./source.js";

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

function apertureField(
  id: symbol,
  aperture: Pick<Aperture, "at" | "intensity">,
) {
  const from = Object.freeze(captureWorldPoint(aperture.at));
  const law = inverseSquare(aperture.intensity);
  return (at: Point<"world">, when: Tick): IncidentPath => {
    const { x, y } = rotatedOffset("world", at, from, { cos: 1, sin: 0 });
    const normal = law({ unit: "m", value: Math.hypot(x, y) }, when);
    return Object.freeze({
      kind: "finite",
      aperture: id,
      from,
      towardSource: Object.freeze([x, y] as const),
      normal: Object.freeze(normal),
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
      const [x, y] = lamp.direction;
      checkBearing(x, y);
      const value = inUnit("W/m²", lamp.normal);
      if (value < 0) throw RangeError("expected non-negative irradiance");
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
