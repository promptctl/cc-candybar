import { linearRGB, type Aperture } from "@promptctl/candymotion";
import { point, tick } from "./source-field.js";
import { closeTo, meter } from "./light-probe.js";
import { coupon, glow } from "./tip-light.js";

const tips = [
  { id: Symbol("left"), y: 0, paint: linearRGB(1, 0.5, 0.25) },
  { id: Symbol("right"), y: 3, paint: linearRGB(1, 0.5, 0.25) },
] as const;

function lamp(id: symbol, y: number, value: number) {
  return {
    id,
    at: point(1, y),
    intensity: { unit: "W/sr" as const, value },
    get decoration(): never {
      throw Error("meter read appearance");
    },
  };
}

for (const active of tips) {
  const source = lamp(active.id, active.y, 8);
  for (const tip of tips) {
    const selected = tip.id === active.id ? source : undefined;
    const light = coupon(selected, point(0, tip.y), [1, 0], tick(1));
    if (tip === active) {
      if (light?.source !== tip.id || light.incident.value !== 8)
        throw Error("wrong source");
      closeTo(light.reflected.value, 0.32, 1e-12);
    } else if (light !== undefined) throw Error("paint cast light");
    const pixel = glow(tip.paint, 3)(0);
    closeTo(pixel.r, 1);
    closeTo(pixel.g, 0.7353569830524495, 1e-12);
    closeTo(pixel.b, 0.5370987304831942, 1e-12);
  }
}
const left = tips[0];
const dark: Aperture = lamp(left.id, left.y, 0);
const reading = coupon(dark, point(0, left.y), [1, 0], tick(2));
if (
  reading?.source !== dark.id ||
  reading.reflected.value !== 0 ||
  coupon(undefined, point(0, left.y), [1, 0], tick(2)) !== undefined
)
  throw Error("lost selected zero");

// Turning just the card to 60° halves the incident light once. The
// coating still needs the direction as well as the beam-normal value.
const beam = lamp(left.id, left.y, 8);
const normal = [1, Math.sqrt(3)] as const;
const spot = point(0, left.y);
const measured = meter(spot, normal)(beam.id, beam.at, beam.intensity, tick(3));
const tilted = coupon(beam, spot, normal, tick(3))!;
closeTo(measured.irradiance.value, 4, 1e-12);
closeTo(tilted.incident.value, measured.irradiance.value, 1e-12);
closeTo(tilted.reflected.value, 0.356746851208851, 1e-12);

// A palette can lend the same row for consecutive signs.
const row = { ...left.paint };
const warm = glow(row, 4);
Object.assign(row, linearRGB(0, 0, 1));
const blue = glow(row, 4);
closeTo(warm(-2).r, 0.7353569830524495, 1e-12);
closeTo(warm(2).r, blue(2).b, 1e-12);
closeTo(blue(0).r, 0);
closeTo(blue(5).b, 0);
