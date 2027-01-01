import {
  additiveField,
  captureTick,
  fixedMoment,
  inducedMoment,
  placedVectorField,
  sampleField,
  type AdditiveSource,
  type Field,
  type Point,
  type Quantity,
  type Superposed,
  type Tick,
  type WorldVector,
} from "@promptctl/candymotion";

export type PresetId = "dipole-pair" | "quadrupole" | "helmholtz" | "halbach";

export interface CoilState {
  readonly id: symbol;
  readonly frame: symbol;
  readonly label: string;
  x: number;
  y: number;
  angle: number;
  moment: number; // A·m² (signed: negative inverts polarity)
}

export interface ProbeState {
  readonly id: symbol;
  readonly frame: symbol;
  readonly label: string;
  x: number;
  y: number;
  susceptibility: number; // A·m²/T
}

export interface Vector2 {
  readonly x: number;
  readonly y: number;
}

export interface FluxSample {
  readonly x: number;
  readonly y: number;
  readonly magnitude: number;
  readonly angle: number;
}

export interface ProbeReading {
  readonly probe: ProbeState;
  readonly externalFlux: FluxSample;
  readonly inducedAngle: number;
  readonly inducedMoment: number;
  readonly force: Vector2; // Newtons (computed via inducedMoment)
  readonly forceMagnitude: number;
}

export interface CoilReading {
  readonly coil: CoilState;
  readonly mutualForce: Vector2; // Newtons (computed via fixedMoment)
  readonly mutualForceMagnitude: number;
}

export interface MagneticFieldSnapshot {
  readonly totalField: Field<Superposed<"T"> | undefined>;
  readonly primaryField: Field<Superposed<"T"> | undefined>;
  readonly probeReadings: readonly ProbeReading[];
  readonly coilReadings: readonly CoilReading[];
  readonly tick: Tick;
}

export interface PresetDescriptor {
  readonly id: PresetId;
  readonly name: string;
  readonly subtitle: string;
  readonly coils: ReadonlyArray<{
    readonly x: number;
    readonly y: number;
    readonly angle: number;
    readonly moment: number;
  }>;
  readonly probes: ReadonlyArray<{
    readonly x: number;
    readonly y: number;
    readonly susceptibility: number;
  }>;
}

// [LAW:one-source-of-truth] All field presets live in one declarative table.
export const FIELD_PRESETS: readonly PresetDescriptor[] = [
  {
    id: "dipole-pair",
    name: "Dipole Pair",
    subtitle: "Dual coils bridging a glowing flux corridor",
    coils: [
      { x: -1.45, y: 0.04, angle: 0.2, moment: 1.15 },
      { x: 0.95, y: -0.04, angle: -0.2, moment: 1.15 },
    ],
    probes: [
      { x: -0.25, y: 0.88, susceptibility: 0.48 },
      { x: -0.25, y: -0.9, susceptibility: 0.42 },
    ],
  },
  {
    id: "quadrupole",
    name: "Quadrupole Trap",
    subtitle: "Four alternating poles forming a central magnetic null",
    coils: [
      { x: -1.45, y: 0.0, angle: 0, moment: 1.1 },
      { x: 0.95, y: 0.0, angle: Math.PI, moment: 1.1 },
      { x: -0.25, y: 1.02, angle: Math.PI / 2, moment: 1.1 },
      { x: -0.25, y: -1.02, angle: -Math.PI / 2, moment: 1.1 },
    ],
    probes: [
      { x: -0.25, y: 0.0, susceptibility: 0.5 },
      { x: 0.58, y: 0.72, susceptibility: 0.45 },
    ],
  },
  {
    id: "helmholtz",
    name: "Helmholtz Uniform",
    subtitle: "Coaxial pair tuned for a laminar central flux tunnel",
    coils: [
      { x: -1.05, y: 0.0, angle: 0, moment: 1.15 },
      { x: 0.55, y: 0.0, angle: 0, moment: 1.15 },
    ],
    probes: [
      { x: -0.25, y: 0.0, susceptibility: 0.42 },
      { x: -0.25, y: 1.12, susceptibility: 0.42 },
    ],
  },
  {
    id: "halbach",
    name: "Halbach Array",
    subtitle: "Quarter-turn dipole sequence focusing flux to one side",
    coils: [
      { x: -1.78, y: -0.08, angle: Math.PI, moment: 1.0 },
      { x: -1.02, y: -0.08, angle: -Math.PI / 2, moment: 1.0 },
      { x: -0.26, y: -0.08, angle: 0, moment: 1.0 },
      { x: 0.5, y: -0.08, angle: Math.PI / 2, moment: 1.0 },
      { x: 1.26, y: -0.08, angle: Math.PI, moment: 1.0 },
    ],
    probes: [
      { x: -0.26, y: 0.96, susceptibility: 0.48 },
      { x: -0.26, y: -1.06, susceptibility: 0.48 },
    ],
  },
];

export const WORLD_BOUNDS = {
  halfWidth: 3.35,
  halfHeight: 1.88,
} as const;

export const COIL_CORE_RADIUS = 0.25;
export const PROBE_CORE_RADIUS = 0.15;
export const MAX_COILS = 8;

const DIPOLE_SCALE = 0.095; // T·m³ per A·m²
const GRADIENT_STEP = 0.03; // m for finite-difference field gradient
const SATURATION_TESLA = 0.85;

export function worldPoint(x: number, y: number): Point<"world"> {
  return { frame: "world", x, y };
}

function tesla(value: number): Quantity<"T"> {
  return { unit: "T", value };
}

/**
 * Creates a divergence-free smoothed 2D magnetic dipole vector field placed in
 * world space via @promptctl/candymotion's `placedVectorField`.
 *
 * Derived from vector potential A_z = k·m·y / (x² + y² + a²)^(3/2), so
 * B = curl(A_z ẑ) = (∂A_z/∂y, -∂A_z/∂x) satisfies ∇·B = 0 everywhere and
 * produces closed, physically consistent flux loops through the coil core.
 */
function createDipoleSource(
  id: symbol,
  frame: symbol,
  origin: Point<"world">,
  angle: number,
  moment: number,
  softening: number,
): AdditiveSource<"T"> {
  const coeff = DIPOLE_SCALE * moment;
  const a2 = softening * softening;
  const field: Field<WorldVector<"T"> | undefined> = placedVectorField(
    { frame, origin, angle },
    "T",
    (at) => {
      const x2 = at.x * at.x;
      const y2 = at.y * at.y;
      const r2 = x2 + y2 + a2;
      const invR5 = 1 / (r2 * r2 * Math.sqrt(r2));
      const bx = coeff * (x2 - 2 * y2 + a2) * invR5;
      const by = coeff * (3 * at.x * at.y) * invR5;
      return {
        frame: at.frame,
        x: tesla(bx),
        y: tesla(by),
      };
    },
  );
  return { id, field };
}

const ZERO_FLUX: FluxSample = { x: 0, y: 0, magnitude: 0, angle: 0 };

export function sampleFluxAt(
  field: Field<Superposed<"T"> | undefined>,
  x: number,
  y: number,
  tick: Tick,
): FluxSample {
  const reading = sampleField(field, worldPoint(x, y), tick);
  if (!reading) return ZERO_FLUX;
  const bx = reading.value.x.value;
  const by = reading.value.y.value;
  const magnitude = Math.hypot(bx, by);
  return {
    x: bx,
    y: by,
    magnitude,
    angle: magnitude > 1e-12 ? Math.atan2(by, bx) : 0,
  };
}

export function createPresetEntities(presetId: PresetId): {
  coils: CoilState[];
  probes: ProbeState[];
} {
  const preset =
    FIELD_PRESETS.find((p) => p.id === presetId) ?? FIELD_PRESETS[0]!;
  const coils: CoilState[] = preset.coils.map((spec, idx) => ({
    id: Symbol(`coil-${idx + 1}`),
    frame: Symbol(`coil-frame-${idx + 1}`),
    label: `C${idx + 1}`,
    x: spec.x,
    y: spec.y,
    angle: spec.angle,
    moment: spec.moment,
  }));
  const probes: ProbeState[] = preset.probes.map((spec, idx) => ({
    id: Symbol(`probe-${idx + 1}`),
    frame: Symbol(`probe-frame-${idx + 1}`),
    label: `Fe-${idx + 1}`,
    x: spec.x,
    y: spec.y,
    susceptibility: spec.susceptibility,
  }));
  return { coils, probes };
}

export function createCoil(
  index: number,
  x: number,
  y: number,
  angle = 0,
  moment = 1.1,
): CoilState {
  return {
    id: Symbol(`coil-${index}`),
    frame: Symbol(`coil-frame-${index}`),
    label: `C${index}`,
    x,
    y,
    angle,
    moment,
  };
}

/**
 * Evaluates the full magnetic field architecture through @promptctl/candymotion:
 * 1. Each coil constructs a `placedVectorField` dipole.
 * 2. Primary coils superpose via `additiveField("T", coilSources)`.
 * 3. Each coil's mutual gradient force is computed via `fixedMoment`.
 * 4. Enabled ferromagnetic probes sample the primary field via `sampleField`,
 *    compute gradient force via `inducedMoment`, align their induced dipole,
 *    and emit a secondary `placedVectorField` into the total `additiveField`.
 */
export function buildMagneticSnapshot(
  coils: readonly CoilState[],
  probes: readonly ProbeState[],
  strengthScale: number,
  includeProbes: boolean,
  tickValue = 0,
): MagneticFieldSnapshot {
  const tick = captureTick({ unit: "simulation tick", value: tickValue });

  const coilSources: AdditiveSource<"T">[] = coils.map((coil) =>
    createDipoleSource(
      coil.id,
      coil.frame,
      worldPoint(coil.x, coil.y),
      coil.angle,
      coil.moment * strengthScale,
      COIL_CORE_RADIUS,
    ),
  );

  const primaryField = additiveField("T", coilSources);

  // Compute mutual magnetic dipole force on each coil using `fixedMoment`.
  const coilReadings: CoilReading[] = coils.map((coil, idx) => {
    if (coilSources.length <= 1) {
      return {
        coil,
        mutualForce: { x: 0, y: 0 },
        mutualForceMagnitude: 0,
      };
    }
    const others = coilSources.filter((_, otherIdx) => otherIdx !== idx);
    const externalField = additiveField("T", others);
    const mx = Math.cos(coil.angle);
    const my = Math.sin(coil.angle);

    // Directional projection B_m = m̂ · B_ext at central difference offsets
    const project = (px: number, py: number) => {
      const s = sampleFluxAt(externalField, px, py, tick);
      return s.x * mx + s.y * my;
    };
    const gradX =
      (project(coil.x + GRADIENT_STEP, coil.y) -
        project(coil.x - GRADIENT_STEP, coil.y)) /
      (2 * GRADIENT_STEP);
    const gradY =
      (project(coil.x, coil.y + GRADIENT_STEP) -
        project(coil.x, coil.y - GRADIENT_STEP)) /
      (2 * GRADIENT_STEP);

    const forceLaw = fixedMoment({
      unit: "A·m²",
      value: coil.moment * strengthScale,
    });
    const fx = forceLaw({ unit: "T/m", value: gradX }).value;
    const fy = forceLaw({ unit: "T/m", value: gradY }).value;
    return {
      coil,
      mutualForce: { x: fx, y: fy },
      mutualForceMagnitude: Math.hypot(fx, fy),
    };
  });

  const probeReadings: ProbeReading[] = [];
  const secondarySources: AdditiveSource<"T">[] = [];

  if (includeProbes) {
    for (const probe of probes) {
      const externalFlux = sampleFluxAt(primaryField, probe.x, probe.y, tick);
      const bPlusX = sampleFluxAt(
        primaryField,
        probe.x + GRADIENT_STEP,
        probe.y,
        tick,
      ).magnitude;
      const bMinusX = sampleFluxAt(
        primaryField,
        probe.x - GRADIENT_STEP,
        probe.y,
        tick,
      ).magnitude;
      const bPlusY = sampleFluxAt(
        primaryField,
        probe.x,
        probe.y + GRADIENT_STEP,
        tick,
      ).magnitude;
      const bMinusY = sampleFluxAt(
        primaryField,
        probe.x,
        probe.y - GRADIENT_STEP,
        tick,
      ).magnitude;

      const dBdx = (bPlusX - bMinusX) / (2 * GRADIENT_STEP);
      const dBdy = (bPlusY - bMinusY) / (2 * GRADIENT_STEP);

      // Compute ferromagnetic gradient attraction through @promptctl/candymotion `inducedMoment`.
      const responseLaw = inducedMoment({
        unit: "A·m²/T",
        value: probe.susceptibility,
      });
      const fluxQty: Quantity<"T"> = {
        unit: "T",
        value: externalFlux.magnitude,
      };
      const fx = responseLaw(fluxQty, { unit: "T/m", value: dBdx }).value;
      const fy = responseLaw(fluxQty, { unit: "T/m", value: dBdy }).value;

      // Soft ferromagnetic saturation for the probe's secondary dipole field
      const saturatedFlux =
        SATURATION_TESLA * Math.tanh(externalFlux.magnitude / SATURATION_TESLA);
      const inducedM = probe.susceptibility * saturatedFlux * 0.65;

      probeReadings.push({
        probe,
        externalFlux,
        inducedAngle: externalFlux.angle,
        inducedMoment: inducedM,
        force: { x: fx, y: fy },
        forceMagnitude: Math.hypot(fx, fy),
      });

      if (inducedM > 1e-4) {
        secondarySources.push(
          createDipoleSource(
            probe.id,
            probe.frame,
            worldPoint(probe.x, probe.y),
            externalFlux.angle,
            inducedM,
            PROBE_CORE_RADIUS * 1.15,
          ),
        );
      }
    }
  }

  const totalField = additiveField("T", [...coilSources, ...secondarySources]);

  return {
    totalField,
    primaryField,
    probeReadings,
    coilReadings,
    tick,
  };
}
