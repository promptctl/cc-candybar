import { fracturePlane } from "@promptctl/candymotion";
import { close } from "./axial.js";

export function plane(
  width: number,
  thickness: number,
  strength: number,
  toughness: number,
) {
  return fracturePlane({
    width: { unit: "m", value: width },
    thickness: { unit: "m", value: thickness },
    strength: { unit: "Pa", value: strength },
    toughness: { unit: "J/m²", value: toughness },
  });
}
for (const multiplier of [1, 2]) {
  const cut = plane(0.01, 0.001 * multiplier, 28000, 0.45);
  close(cut.strength.value, 0.28 * multiplier);
  close(cut.work.value, 4.5e-6 * multiplier);
}
