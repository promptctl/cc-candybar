import {
  bearingCosine,
  directionalSource,
  linearRGB,
  perspective,
  projectIrradiance,
  sumIrradiance,
  type DirectionalSource,
  type LinearRGB,
  type Quantity,
} from "@promptctl/candymotion";

// Two uniform lamps shine along -X. Each spectral row is borrowed, in W/m².
export interface Spectrum {
  readonly red: number;
  readonly green: number;
  readonly blue: number;
}

export function printReading(
  spot: DirectionalSource<"world">,
  lamps: Iterable<Spectrum>,
) {
  const mark = directionalSource(spot.at, spot.forward);
  const cosine = bearingCosine(mark.forward, [1, 0]);
  const beam = (value: number) =>
    projectIrradiance({ unit: "W/m²", value }, cosine);
  const red = [],
    green = [],
    blue = [];
  for (const row of lamps) {
    red.push(beam(row.red));
    green.push(beam(row.green));
    blue.push(beam(row.blue));
  }
  // This matte stock reflects half the red, a quarter of the green and all blue.
  // 1 W/m² exitance maps to one scene-linear channel unit.
  const scene = linearRGB(
    sumIrradiance(red).value * 0.5,
    sumIrradiance(green).value * 0.25,
    sumIrradiance(blue).value,
  );
  return Object.freeze({ mark, scene });
}

export interface ProofView {
  readonly stops: number;
  readonly pan: number;
  readonly scale: number;
  readonly clipRight: number;
}

export function sameView(a: ProofView, b: ProofView) {
  return (
    a.stops === b.stops &&
    a.pan === b.pan &&
    a.scale === b.scale &&
    a.clipRight === b.clipRight
  );
}

const tone = (value: number) => value / (1 + value);
function expose(scene: LinearRGB, stops: number) {
  const gain = 2 ** stops;
  const lit = linearRGB(scene.r * gain, scene.g * gain, scene.b * gain);
  return {
    scene,
    gain,
    lit,
    mapped: linearRGB(tone(lit.r), tone(lit.g), tone(lit.b)),
  };
}

export function projectPrint(
  frame: symbol,
  reading: ReturnType<typeof printReading>,
  view: ProofView,
) {
  const { pan, scale, clipRight, stops } = view;
  // The backing store is integral. Project against the pixels we allocate.
  const px = (value: number): Quantity<"px"> => ({ unit: "px", value });
  const width = px(Math.round(80 * scale)),
    height = px(Math.round(64 * scale));
  const camera = perspective(frame, [pan, 0, 0], {
    width,
    height,
    focalLength: px(16 * scale),
  });
  const { x, y } = reading.mark.at;
  const origin = camera.project([x, y, 1]);
  return {
    ...expose(reading.scene, stops),
    origin: origin ? { x: origin.x, y: origin.y } : null,
    width: width.value,
    height: height.value,
    scale,
    clipRight: clipRight * scale,
  };
}
export type PrintProjection = ReturnType<typeof projectPrint>;
