import { inUnit, type Quantity } from "./description.js";

/** Cohesive law with an optional plastic plateau before softening. */
export interface CohesiveLaw {
  readonly modulus: Quantity<"Pa">;
  readonly shearModulus: Quantity<"Pa">;
  readonly strength: Quantity<"Pa">;
  /** Permanent opening before softening. Its work is included in fractureEnergy. */
  readonly plasticOpening?: Quantity<"m">;
  readonly fractureEnergy: Quantity<"J/m²">;
  /** Residual strain energy available per unit volume after a crack arrives. */
  readonly storedEnergyDensity?: Quantity<"J/m³">;
}

export interface PhysicalMaterial extends CohesiveLaw {
  readonly density: Quantity<"kg/m³">;
}

// Capture mass and volume from the same readings before invoking the
// supplied pulse profile or a wall provider.
export function measureSheet(
  { density }: Pick<PhysicalMaterial, "density">,
  thickness: Quantity<"m">,
) {
  const rho = inUnit("kg/m³", density),
    h = inUnit("m", thickness);
  if (!(rho > 0 && h > 0 && Number.isFinite(rho * h) && rho * h > 0))
    throw RangeError("expected positive sheet mass per area");
  return { density: rho, thickness: h, massPerArea: rho * h };
}

/** Mass of one square metre. Thickness belongs to the object. */
export function surfaceDensity(
  material: Pick<PhysicalMaterial, "density">,
  thickness: Quantity<"m">,
) {
  return measureSheet(material, thickness).massPerArea;
}

function sample(
  density: number,
  modulus: number,
  shear: number,
  strength: number,
  work: number,
  plastic?: number,
): PhysicalMaterial {
  function q<U extends string>(unit: U, value: number) {
    return Object.freeze({ unit, value });
  }
  return Object.freeze({
    density: q("kg/m³", density),
    modulus: q("Pa", modulus),
    shearModulus: q("Pa", shear),
    strength: q("Pa", strength),
    fractureEnergy: q("J/m²", work),
    ...(plastic === undefined ? {} : { plasticOpening: q("m", plastic) }),
  });
}

// Illustrative effective properties for a coarse simulation. Densities are
// representative. The wall moduli and strengths are deliberately softened
// for visible deformation at interactive speeds, not engineering data.
export const physicalMaterials = Object.freeze({
  stone: sample(2700, 22000000, 8700000, 305000, 1580),
  glass: sample(2500, 36000000, 14400000, 290000, 730),
  aluminum: sample(2700, 24500000, 9200000, 310000, 6850, 0.015),
  titanium: sample(4430, 39500000, 14500000, 540000, 11800, 0.016),
  wood: sample(680, 14000000, 4100000, 252000, 1810),
  carbonFiber: sample(1560, 31000000, 7200000, 470000, 3900),
});
