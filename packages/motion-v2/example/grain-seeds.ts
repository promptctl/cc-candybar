import { ballistic, type Launch } from "@promptctl/candymotion";
import { emission } from "./grain-rows.js";
export function constant(y: number, x = 0) {
  return ballistic({
    frame: "world",
    x: { unit: "m/s²", value: x },
    y: { unit: "m/s²", value: y },
  });
}
export function launch(
  number: number,
  xPerSecond: number,
  yPerSecond = 0,
): Launch {
  return {
    ...emission(number, 0),
    velocity: { frame: "world", xPerSecond, yPerSecond },
  };
}
