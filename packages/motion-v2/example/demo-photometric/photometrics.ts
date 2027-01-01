import {
  bearingCosine,
  captureTick,
  captureWorldPoint,
  colourRamp,
  colourTransform,
  cone,
  directionalSource,
  incidentLight,
  linearRGB,
  projectIrradiance,
  reflectAt,
  reflectBand,
  sampleField,
  sumIrradiance,
  transmit,
  unitBearing,
  type Aperture,
  type Bearing,
  type DirectionalSource,
  type Field,
  type IncidentLight,
  type Lamp,
  type LinearRGB,
  type Point,
  type Quantity,
  type ReceivedBeam,
  type RGB,
  type Tick,
} from "@promptctl/candymotion";

// [LAW:one-source-of-truth] All world geometry, photometric presets, and spectral
// material parameters live here in physical SI units (m, W/sr, W/m², 1/m, K).

export type ProfileId = "spot" | "wash" | "grazer" | "flood";
export type BaffleMode = "mirror" | "glass" | "open";

export interface FixtureSpec {
  readonly id: string;
  readonly label: string;
  readonly symbol: symbol;
  x: number;
  aimAngle: number; // Radians measured from straight down (0 = [0, -1], +right, -left)
}

export interface BaffleState {
  x: number;
  y: number;
  halfLength: number;
  angle: number; // Radians; 0 = horizontal facing upward (+y normal)
  mode: BaffleMode;
}

export interface SceneParams {
  profile: ProfileId;
  coneHalfDeg: number; // Half-angle in degrees (14..68)
  kelvin: number; // 2200..6500 K
  showWeb: boolean;
  baffle: BaffleState;
  fixtures: readonly FixtureSpec[];
  selectedPedestalId: string | null;
}

export interface PedestalSpec {
  readonly id: string;
  readonly title: string;
  readonly materialLabel: string;
  readonly x: number;
  readonly plinthWidth: number;
  readonly plinthHeight: number;
  readonly sculptureKind: "arch" | "sphere" | "column";
  readonly relativeIndex: number;
  readonly albedo: readonly [number, number, number];
}

export const ROOM = Object.freeze({
  minX: -5.8,
  maxX: 5.8,
  minY: 0.0,
  maxY: 5.3,
  railY: 4.78,
  lampY: 4.52,
  wallOffsetZ: 0.85,
  floorIor: 1.62,
  mirrorIor: 5.2,
  glassIor: 1.52,
  glassThicknessM: 0.048,
});

// Spectral Beer-Lambert absorption coefficients (1/m) for dichromatic emerald-teal glass.
// Strong red absorption + low green/blue absorption produces vivid optical filtration.
const GLASS_ABSORPTION: Readonly<Record<"r" | "g" | "b", Quantity<"1/m">>> = Object.freeze({
  r: Object.freeze({ unit: "1/m", value: 42.0 }),
  g: Object.freeze({ unit: "1/m", value: 3.4 }),
  b: Object.freeze({ unit: "1/m", value: 5.8 }),
});

export const PEDESTALS: readonly PedestalSpec[] = Object.freeze([
  {
    id: "left-arch",
    title: "Limestone Arch",
    materialLabel: "Matte limestone · n = 1.48",
    x: -3.25,
    plinthWidth: 0.94,
    plinthHeight: 0.96,
    sculptureKind: "arch",
    relativeIndex: 1.48,
    albedo: [0.84, 0.81, 0.76],
  },
  {
    id: "center-sphere",
    title: "Titanium Sphere",
    materialLabel: "Brushed titanium · n = 3.10",
    x: -0.55,
    plinthWidth: 0.98,
    plinthHeight: 1.04,
    sculptureKind: "sphere",
    relativeIndex: 3.1,
    albedo: [0.78, 0.81, 0.86],
  },
  {
    id: "right-column",
    title: "Fluted Column",
    materialLabel: "Travertine stone · n = 1.54",
    x: 2.15,
    plinthWidth: 0.94,
    plinthHeight: 0.96,
    sculptureKind: "column",
    relativeIndex: 1.54,
    albedo: [0.8, 0.77, 0.71],
  },
]);

export interface ProfileDefinition {
  readonly id: ProfileId;
  readonly label: string;
  readonly defaultHalfDeg: number;
  readonly intensityWsr: number;
  readonly lampKind: "point" | "strip" | "flood";
  readonly stripSpanM: number;
  readonly stripCount: 3;
  readonly asymmetry: number;
  readonly rippleFreq: number;
  readonly rippleDepth: number;
  readonly ambientFillWm2: number;
}

export const PROFILES: Readonly<Record<ProfileId, ProfileDefinition>> = Object.freeze({
  spot: {
    id: "spot",
    label: "Gallery Spot",
    defaultHalfDeg: 28,
    intensityWsr: 245,
    lampKind: "point",
    stripSpanM: 0,
    stripCount: 3,
    asymmetry: 0,
    rippleFreq: 3.0,
    rippleDepth: 0.16,
    ambientFillWm2: 0.18,
  },
  wash: {
    id: "wash",
    label: "Museum Wash",
    defaultHalfDeg: 44,
    intensityWsr: 235,
    lampKind: "strip",
    stripSpanM: 0.42,
    stripCount: 3,
    asymmetry: 0,
    rippleFreq: 2.0,
    rippleDepth: 0.12,
    ambientFillWm2: 0.28,
  },
  grazer: {
    id: "grazer",
    label: "Asymmetric Grazer",
    defaultHalfDeg: 38,
    intensityWsr: 270,
    lampKind: "strip",
    stripSpanM: 0.34,
    stripCount: 3,
    asymmetry: 0.42,
    rippleFreq: 4.5,
    rippleDepth: 0.24,
    ambientFillWm2: 0.2,
  },
  flood: {
    id: "flood",
    label: "Wide Flood",
    defaultHalfDeg: 58,
    intensityWsr: 215,
    lampKind: "flood",
    stripSpanM: 0,
    stripCount: 3,
    asymmetry: 0,
    rippleFreq: 1.5,
    rippleDepth: 0.08,
    ambientFillWm2: 0.55,
  },
});

export function createDefaultParams(): SceneParams {
  return {
    profile: "spot",
    coneHalfDeg: PROFILES.spot.defaultHalfDeg,
    kelvin: 3200,
    showWeb: true,
    baffle: {
      x: 0.62,
      y: 2.62,
      halfLength: 0.92,
      angle: -0.34, // Tilted to slice Fixture B & bounce a dramatic Fresnel beam toward the right bay
      mode: "mirror",
    },
    fixtures: [
      { id: "left", label: "Fixture A", symbol: Symbol("fixture-a"), x: -3.25, aimAngle: 0.03 },
      { id: "center", label: "Fixture B", symbol: Symbol("fixture-b"), x: -0.45, aimAngle: 0.14 },
      { id: "right", label: "Fixture C", symbol: Symbol("fixture-c"), x: 2.25, aimAngle: -0.05 },
    ],
    selectedPedestalId: null,
  };
}

export function worldPoint(x: number, y: number): Point<"world"> {
  return captureWorldPoint({ frame: "world", x, y });
}

export function aimToBearing(aimAngle: number): Bearing {
  return unitBearing([Math.sin(aimAngle), -Math.cos(aimAngle)]);
}

// [LAW:one-source-of-truth] Colour temperature conversion uses CandyMotion's
// linear-light colourRamp and colourTransform("srgb") exclusively.
const warmToNeutral = colourRamp(
  { at: 2200, colour: linearRGB(1.0, 0.43, 0.12) },
  { at: 4000, colour: linearRGB(1.0, 0.84, 0.62) },
);
const neutralToCool = colourRamp(
  { at: 4000, colour: linearRGB(1.0, 0.84, 0.62) },
  { at: 6500, colour: linearRGB(0.84, 0.93, 1.0) },
);
const toSrgb = colourTransform("srgb").convert;

export function kelvinToLinearRGB(kelvin: number): LinearRGB {
  const clamped = Math.max(2200, Math.min(6500, kelvin));
  return clamped <= 4000 ? warmToNeutral(clamped) : neutralToCool(clamped);
}

export function encodeLinearToCss(sample: LinearRGB, alpha = 1): string {
  // Smooth filmic shoulder in linear light before CandyMotion's sRGB OETF.
  const mapped = linearRGB(
    toneMapChannel(sample.r),
    toneMapChannel(sample.g),
    toneMapChannel(sample.b),
  );
  const encoded: RGB<"srgb"> = toSrgb(mapped);
  const r = Math.round(Math.max(0, Math.min(1, encoded.r)) * 255);
  const g = Math.round(Math.max(0, Math.min(1, encoded.g)) * 255);
  const b = Math.round(Math.max(0, Math.min(1, encoded.b)) * 255);
  return alpha >= 0.999 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
}

export function encodeLinearBytes(sample: LinearRGB): readonly [number, number, number] {
  const mapped = linearRGB(
    toneMapChannel(sample.r),
    toneMapChannel(sample.g),
    toneMapChannel(sample.b),
  );
  const encoded = toSrgb(mapped);
  return [
    Math.round(Math.max(0, Math.min(1, encoded.r)) * 255),
    Math.round(Math.max(0, Math.min(1, encoded.g)) * 255),
    Math.round(Math.max(0, Math.min(1, encoded.b)) * 255),
  ];
}

function toneMapChannel(value: number): number {
  const clamped = Math.max(0, value);
  return clamped / (1 + clamped * 0.82);
}

export interface CompiledFixture {
  readonly spec: FixtureSpec;
  readonly source: DirectionalSource<"world">;
  readonly inCone: (probe: Point<"world">) => boolean;
  readonly field: Field<IncidentLight>;
  readonly minCosine: number;
  readonly apertures: readonly Point<"world">[];
  readonly webPolygon: readonly { readonly x: number; readonly y: number; readonly gain: number }[];
}

export interface ReflectedBeamBundle {
  readonly fixtureIndex: number;
  readonly originX: number;
  readonly originY: number;
  readonly dirX: number;
  readonly dirY: number;
  readonly spreadRad: number;
  readonly reflectedIrradiance: Quantity<"W/m²">;
  readonly reflectance: number;
  readonly hitLeftX: number;
  readonly hitLeftY: number;
  readonly hitRightX: number;
  readonly hitRightY: number;
}

export interface FloorSample {
  readonly x: number;
  readonly totalWm2: number;
  readonly reflectedWm2: number;
  readonly rgb: LinearRGB;
  readonly specularRgb: LinearRGB;
}

export interface PedestalLighting {
  readonly id: string;
  readonly totalWm2: number;
  readonly reflectance: number;
  readonly topRgb: LinearRGB;
  readonly leftRgb: LinearRGB;
  readonly rightRgb: LinearRGB;
  readonly frontRgb: LinearRGB;
  readonly specularPeakAngle: number;
  readonly specularRgb: LinearRGB;
}

export interface BaffleEndpoints {
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
  readonly nx: number;
  readonly ny: number;
  readonly tx: number;
  readonly ty: number;
}

export interface ProbeReading {
  readonly x: number;
  readonly y: number;
  readonly totalWm2: number;
  readonly reflectedWm2: number;
  readonly reflectancePct: number;
  readonly occludedByBaffle: boolean;
  readonly filteredByGlass: boolean;
}

export interface PhotometricFieldSolution {
  readonly tick: Tick;
  readonly lampTint: LinearRGB;
  readonly fixtures: readonly CompiledFixture[];
  readonly baffleEnds: BaffleEndpoints;
  readonly gridCols: number;
  readonly gridRows: number;
  readonly wallPixels: Uint8ClampedArray; // RGBA bytes (gridCols * gridRows * 4)
  readonly floorSamples: readonly FloorSample[];
  readonly pedestals: ReadonlyMap<string, PedestalLighting>;
  readonly reflectedBundles: readonly ReflectedBeamBundle[];
  readonly ambientField: Field<IncidentLight>;
  readonly profile: ProfileDefinition;
}

export function baffleEndpoints(baffle: BaffleState): BaffleEndpoints {
  const tx = Math.cos(baffle.angle);
  const ty = Math.sin(baffle.angle);
  // Upward-pointing front face normal when angle = 0
  const nx = -ty;
  const ny = tx;
  return {
    ax: baffle.x - tx * baffle.halfLength,
    ay: baffle.y - ty * baffle.halfLength,
    bx: baffle.x + tx * baffle.halfLength,
    by: baffle.y + ty * baffle.halfLength,
    nx,
    ny,
    tx,
    ty,
  };
}

// [LAW:one-source-of-truth] One angular IES distribution drives both the visible
// golden photometric candela web and every irradiance calculation on walls, floor,
// pedestals, and optical baffle.
export function angularCandelaGain(
  profile: ProfileDefinition,
  cosTheta: number,
  sideSign: number,
  minCosine: number,
): number {
  if (cosTheta <= minCosine) return 0;
  const span = Math.max(1e-4, 1 - minCosine);
  const u = Math.max(0, Math.min(1, (cosTheta - minCosine) / span));
  // Smooth optical snoot rolloff
  const edgeSoft = u * u * (3 - 2 * u);
  const theta = Math.acos(Math.max(-1, Math.min(1, cosTheta)));
  const maxTheta = Math.acos(Math.max(-1, Math.min(1, minCosine)));
  const normAngle = maxTheta > 1e-4 ? theta / maxTheta : 0;

  // Multi-lobe IES candela modulation (primary core + optical lens scallop ring)
  const core = Math.pow(Math.max(0, cosTheta), profile.id === "spot" ? 3.2 : 1.35);
  const scallop = 1 - profile.rippleDepth * Math.sin(normAngle * Math.PI * profile.rippleFreq) ** 2;
  const asym = 1 + profile.asymmetry * sideSign * Math.sin(normAngle * Math.PI * 0.9);
  return Math.max(0, edgeSoft * (0.36 + 0.64 * core) * scallop * asym);
}

interface SegmentHit {
  readonly tRay: number;
  readonly tSeg: number;
  readonly x: number;
  readonly y: number;
}

function intersectRaySegment(
  ox: number,
  oy: number,
  px: number,
  py: number,
  ends: BaffleEndpoints,
): SegmentHit | null {
  const rx = px - ox;
  const ry = py - oy;
  const sx = ends.bx - ends.ax;
  const sy = ends.by - ends.ay;
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < 1e-9) return null;
  const qpx = ends.ax - ox;
  const qpy = ends.ay - oy;
  const tRay = (qpx * sy - qpy * sx) / denom;
  const tSeg = (qpx * ry - qpy * rx) / denom;
  if (tRay > 0.002 && tRay < 0.998 && tSeg >= 0 && tSeg <= 1) {
    return {
      tRay,
      tSeg,
      x: ox + tRay * rx,
      y: oy + tRay * ry,
    };
  }
  return null;
}

function buildFixture(spec: FixtureSpec, profile: ProfileDefinition, minCosine: number): CompiledFixture {
  const at = worldPoint(spec.x, ROOM.lampY);
  const forward = aimToBearing(spec.aimAngle);
  const source = directionalSource(at, forward);
  const inCone = cone(source, minCosine);

  let lamp: Lamp;
  const apertures: Point<"world">[] = [];
  if (profile.lampKind === "strip") {
    // Tangent perpendicular to forward bearing for linear multi-aperture housing
    const perpX = -forward[1];
    const perpY = forward[0];
    const share = profile.intensityWsr / profile.stripCount;
    const makeAp = (idx: number, offset: number): Aperture => {
      const pt = worldPoint(spec.x + perpX * offset, ROOM.lampY + perpY * offset);
      apertures.push(pt);
      return {
        id: Symbol(`${spec.id}-ap-${idx}`),
        at: pt,
        intensity: { unit: "W/sr", value: share },
      };
    };
    const half = profile.stripSpanM * 0.5;
    lamp = {
      kind: "strip",
      id: spec.symbol,
      apertures: [makeAp(0, -half), makeAp(1, 0), makeAp(2, half)],
    };
  } else {
    apertures.push(at);
    lamp = {
      kind: "point",
      id: spec.symbol,
      at,
      intensity: { unit: "W/sr", value: profile.intensityWsr },
    };
  }

  const field = incidentLight(lamp);

  // Sample golden candela photometric web directly using CandyMotion's bearingCosine & cone
  const webSteps = 64;
  const webRadiusM = 0.86;
  const webPolygon: { x: number; y: number; gain: number }[] = [];
  const baseAngle = Math.atan2(forward[1], forward[0]);
  const maxTheta = Math.acos(Math.max(-1, Math.min(1, minCosine)));
  const spanAngle = Math.min(Math.PI * 0.94, maxTheta * 1.18);

  for (let i = 0; i <= webSteps; i++) {
    const frac = i / webSteps;
    const localTheta = -spanAngle + frac * 2 * spanAngle;
    const worldAngle = baseAngle + localTheta;
    const dir: Bearing = [Math.cos(worldAngle), Math.sin(worldAngle)];
    const probe = worldPoint(spec.x + dir[0] * 0.5, ROOM.lampY + dir[1] * 0.5);
    const cosTheta = bearingCosine(source.forward, dir);
    const inside = inCone(probe);
    const gain = inside
      ? angularCandelaGain(profile, cosTheta, Math.sign(localTheta), minCosine)
      : 0;
    const radius = 0.1 + gain * webRadiusM;
    webPolygon.push({
      x: spec.x + dir[0] * radius,
      y: ROOM.lampY + dir[1] * radius,
      gain,
    });
  }

  return {
    spec,
    source,
    inCone,
    field,
    minCosine,
    apertures,
    webPolygon,
  };
}

function spectralGlassTransmission(
  beam: Quantity<"W/m²">,
  cosInc: number,
): { readonly r: number; readonly g: number; readonly b: number; readonly reflected: Quantity<"W/m²"> } {
  // Entrance Fresnel reflection via CandyMotion reflectAt
  const entrance = reflectAt(beam, Math.max(0.05, Math.min(1, cosInc)), ROOM.glassIor);
  const insidePower = Math.max(0, entrance.incident.value - entrance.reflected.value);
  const inside: Quantity<"W/m²"> = { unit: "W/m²", value: insidePower };
  // Snell refracted interior path length grows at oblique angles
  const sinIncSq = Math.max(0, 1 - cosInc * cosInc);
  const sinTransSq = sinIncSq / (ROOM.glassIor * ROOM.glassIor);
  const cosTrans = Math.sqrt(Math.max(0.15, 1 - sinTransSq));
  const pathLength: Quantity<"m"> = { unit: "m", value: ROOM.glassThicknessM / cosTrans };

  // Per-band Beer-Lambert attenuation via CandyMotion transmit
  const tr = transmit(inside, pathLength, GLASS_ABSORPTION.r).value;
  const tg = transmit(inside, pathLength, GLASS_ABSORPTION.g).value;
  const tb = transmit(inside, pathLength, GLASS_ABSORPTION.b).value;

  // Exit Fresnel pass (symmetric factor)
  const exitFactor = 1 - entrance.reflectance;
  return {
    r: tr * exitFactor,
    g: tg * exitFactor,
    b: tb * exitFactor,
    reflected: entrance.reflected,
  };
}

function computeReflectedBundles(
  fixtures: readonly CompiledFixture[],
  baffle: BaffleState,
  ends: BaffleEndpoints,
  profile: ProfileDefinition,
  tick: Tick,
): readonly ReflectedBeamBundle[] {
  if (baffle.mode === "open") return [];
  const ior = baffle.mode === "mirror" ? ROOM.mirrorIor : ROOM.glassIor;
  const bundles: ReflectedBeamBundle[] = [];

  for (let fi = 0; fi < fixtures.length; fi++) {
    const fixture = fixtures[fi];
    if (!fixture) continue;

    // Sample 5 points across the baffle to find the lit span and exact reflectBand reading
    const samples = 5;
    let firstLitT = 1;
    let lastLitT = 0;
    let litCount = 0;
    let accumReflected = 0;
    let accumReflectance = 0;
    let sumOriginX = 0;
    let sumOriginY = 0;
    let sumDirX = 0;
    let sumDirY = 0;

    for (let s = 0; s < samples; s++) {
      const t = (s + 0.5) / samples;
      const bx = ends.ax + (ends.bx - ends.ax) * t;
      const by = ends.ay + (ends.by - ends.ay) * t;
      const pt = worldPoint(bx, by);
      if (!fixture.inCone(pt)) continue;

      const sample = sampleField(fixture.field, pt, tick);
      const received: ReceivedBeam[] = [];
      let weightedGain = 0;
      for (const path of sample.paths) {
        const fromLamp: Bearing = [-path.towardSource[0], -path.towardSource[1]];
        const cosTheta = bearingCosine(fixture.source.forward, fromLamp);
        const sideSign = Math.sign(
          fixture.source.forward[0] * fromLamp[1] - fixture.source.forward[1] * fromLamp[0],
        );
        const gain = angularCandelaGain(profile, cosTheta, sideSign, fixture.minCosine);
        if (gain <= 0) continue;
        weightedGain += gain / sample.paths.length;
        received.push({
          source: sample.source,
          aperture: path.kind === "finite" ? path.aperture : undefined,
          towardSource: path.towardSource,
          normal: { unit: "W/m²", value: path.normal.value * gain },
        });
      }
      if (received.length === 0 || weightedGain <= 0.01) continue;

      // Choose the face normal facing the lamp so either side of the mirror reflects cleanly
      const centerToward: Bearing = [fixture.spec.x - bx, ROOM.lampY - by];
      const frontCos = bearingCosine([ends.nx, ends.ny], centerToward);
      const faceNormal: Bearing = frontCos >= 0 ? [ends.nx, ends.ny] : [-ends.nx, -ends.ny];
      const reflection = reflectBand(faceNormal, ior, received);
      if (!reflection || reflection.reflected.value <= 0.05) continue;

      // Exact reflection bearing: R = 2(N·L)N - L
      const unitL = unitBearing(centerToward);
      const dotNL = faceNormal[0] * unitL[0] + faceNormal[1] * unitL[1];
      const rx = 2 * dotNL * faceNormal[0] - unitL[0];
      const ry = 2 * dotNL * faceNormal[1] - unitL[1];

      firstLitT = Math.min(firstLitT, Math.max(0, t - 0.5 / samples));
      lastLitT = Math.max(lastLitT, Math.min(1, t + 0.5 / samples));
      litCount++;
      accumReflected += reflection.reflected.value;
      accumReflectance += reflection.contributions.reduce((acc, c) => acc + c.reflectance, 0) /
        reflection.contributions.length;
      sumOriginX += bx;
      sumOriginY += by;
      sumDirX += rx;
      sumDirY += ry;
    }

    if (litCount === 0) continue;
    const avgLen = Math.hypot(sumDirX, sumDirY) || 1;
    const dirX = sumDirX / avgLen;
    const dirY = sumDirY / avgLen;
    const avgReflected = accumReflected / litCount;
    const avgReflectance = accumReflectance / litCount;

    bundles.push({
      fixtureIndex: fi,
      originX: sumOriginX / litCount,
      originY: sumOriginY / litCount,
      dirX,
      dirY,
      spreadRad: Math.max(0.14, (lastLitT - firstLitT) * 0.44),
      reflectedIrradiance: { unit: "W/m²", value: avgReflected },
      reflectance: avgReflectance,
      hitLeftX: ends.ax + (ends.bx - ends.ax) * firstLitT,
      hitLeftY: ends.ay + (ends.by - ends.ay) * firstLitT,
      hitRightX: ends.ax + (ends.bx - ends.ax) * lastLitT,
      hitRightY: ends.ay + (ends.by - ends.ay) * lastLitT,
    });
  }

  return bundles;
}

function evaluateReflectedAtPoint(
  px: number,
  py: number,
  bundles: readonly ReflectedBeamBundle[],
  baffleMode: BaffleMode,
): number {
  let total = 0;
  for (const bundle of bundles) {
    const dx = px - bundle.originX;
    const dy = py - bundle.originY;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.08) continue;
    const cosAng = (dx * bundle.dirX + dy * bundle.dirY) / dist;
    const minRefCos = Math.cos(bundle.spreadRad + 0.14);
    if (cosAng <= minRefCos) continue;
    const u = (cosAng - minRefCos) / (1 - minRefCos);
    const soft = u * u * (3 - 2 * u);
    const falloff = 1 / (1 + dist * dist * 0.28);
    const scale = baffleMode === "mirror" ? 1.15 : 0.42;
    total += bundle.reflectedIrradiance.value * soft * falloff * scale;
  }
  return total;
}

interface PointEvaluation {
  readonly rgb: LinearRGB;
  readonly totalWm2: number;
  readonly reflectedWm2: number;
  readonly reflectance: number;
  readonly occluded: boolean;
  readonly filtered: boolean;
}

function evaluatePointPhotometrics(
  x: number,
  y: number,
  surfaceNormal: Bearing | null,
  surfaceIor: number,
  fixtures: readonly CompiledFixture[],
  ambientField: Field<IncidentLight>,
  baffle: BaffleState,
  ends: BaffleEndpoints,
  reflectedBundles: readonly ReflectedBeamBundle[],
  profile: ProfileDefinition,
  lampTint: LinearRGB,
  tick: Tick,
): PointEvaluation {
  const pt = worldPoint(x, y);
  const directTermsR: Quantity<"W/m²">[] = [];
  const directTermsG: Quantity<"W/m²">[] = [];
  const directTermsB: Quantity<"W/m²">[] = [];
  const surfaceBeams: ReceivedBeam[] = [];

  // Subtle ambient overhead gallery fill via CandyMotion parallel Lamp
  const ambientSample = sampleField(ambientField, pt, tick);
  const ambPath = ambientSample.paths[0];
  if (ambPath) {
    const ambProjected = surfaceNormal
      ? projectIrradiance(ambPath.normal, bearingCosine(surfaceNormal, ambPath.towardSource))
      : ambPath.normal;
    directTermsR.push({ unit: "W/m²", value: ambProjected.value * 0.72 });
    directTermsG.push({ unit: "W/m²", value: ambProjected.value * 0.8 });
    directTermsB.push({ unit: "W/m²", value: ambProjected.value * 1.0 });
  }

  let occluded = false;
  let filtered = false;

  for (const fixture of fixtures) {
    if (!fixture.inCone(pt)) continue;
    const sample = sampleField(fixture.field, pt, tick);

    for (const path of sample.paths) {
      if (path.kind !== "finite") continue;
      const hit = baffle.mode !== "open"
        ? intersectRaySegment(path.from.x, path.from.y, x, y, ends)
        : null;

      if (hit && baffle.mode === "mirror") {
        occluded = true;
        continue;
      }

      const fromLamp: Bearing = [-path.towardSource[0], -path.towardSource[1]];
      const cosTheta = bearingCosine(fixture.source.forward, fromLamp);
      const sideSign = Math.sign(
        fixture.source.forward[0] * fromLamp[1] - fixture.source.forward[1] * fromLamp[0],
      );
      const gain = angularCandelaGain(profile, cosTheta, sideSign, fixture.minCosine);
      if (gain <= 0) continue;

      // Wall scallop grazing factor (for back wall) or exact surface normal projection
      let incidenceCos: number;
      if (surfaceNormal) {
        incidenceCos = bearingCosine(surfaceNormal, path.towardSource);
      } else {
        const dx = path.from.x - x;
        const dy = path.from.y - y;
        const d3 = Math.hypot(dx, dy, ROOM.wallOffsetZ);
        incidenceCos = ROOM.wallOffsetZ / d3;
      }

      const shapedNormal: Quantity<"W/m²"> = { unit: "W/m²", value: path.normal.value * gain };
      const projected = projectIrradiance(shapedNormal, incidenceCos);
      if (projected.value <= 0) continue;

      if (hit && baffle.mode === "glass") {
        filtered = true;
        const baffleCos = Math.abs(bearingCosine([ends.nx, ends.ny], path.towardSource));
        const filteredRgb = spectralGlassTransmission(projected, baffleCos);
        directTermsR.push({ unit: "W/m²", value: filteredRgb.r * lampTint.r });
        directTermsG.push({ unit: "W/m²", value: filteredRgb.g * lampTint.g });
        directTermsB.push({ unit: "W/m²", value: filteredRgb.b * lampTint.b });
        if (surfaceNormal) {
          const avgTrans = (filteredRgb.r + filteredRgb.g + filteredRgb.b) / 3;
          surfaceBeams.push({
            source: sample.source,
            aperture: path.aperture,
            towardSource: path.towardSource,
            normal: { unit: "W/m²", value: avgTrans / Math.max(0.05, incidenceCos) },
          });
        }
      } else {
        directTermsR.push({ unit: "W/m²", value: projected.value * lampTint.r });
        directTermsG.push({ unit: "W/m²", value: projected.value * lampTint.g });
        directTermsB.push({ unit: "W/m²", value: projected.value * lampTint.b });
        if (surfaceNormal) {
          surfaceBeams.push({
            source: sample.source,
            aperture: path.aperture,
            towardSource: path.towardSource,
            normal: shapedNormal,
          });
        }
      }
    }
  }

  // Add secondary reflected light from the optical baffle
  const reflVal = evaluateReflectedAtPoint(x, y, reflectedBundles, baffle.mode);
  if (reflVal > 0) {
    directTermsR.push({ unit: "W/m²", value: reflVal * lampTint.r });
    directTermsG.push({ unit: "W/m²", value: reflVal * lampTint.g });
    directTermsB.push({ unit: "W/m²", value: reflVal * lampTint.b });
  }

  // Combine spectral bands through CandyMotion's exact sumIrradiance
  const sumR = sumIrradiance(directTermsR);
  const sumG = sumIrradiance(directTermsG);
  const sumB = sumIrradiance(directTermsB);
  const totalWm2 = 0.2126 * sumR.value + 0.7152 * sumG.value + 0.0722 * sumB.value;

  let reflectedWm2 = 0;
  let reflectance = 0;
  if (surfaceNormal && surfaceBeams.length > 0) {
    const band = reflectBand(surfaceNormal, surfaceIor, surfaceBeams);
    if (band) {
      reflectedWm2 = band.reflected.value;
      const incidentSum = band.contributions.reduce((acc, c) => acc + c.incident.value, 0);
      reflectance = incidentSum > 1e-6 ? reflectedWm2 / incidentSum : 0;
    }
  }

  return {
    rgb: linearRGB(sumR.value, sumG.value, sumB.value),
    totalWm2,
    reflectedWm2,
    reflectance,
    occluded,
    filtered,
  };
}

const AMBIENT_ID = Symbol("gallery-ambient-sky");

export function solvePhotometrics(params: SceneParams): PhotometricFieldSolution {
  const tick = captureTick({ unit: "simulation tick", value: 1 });
  const profile = PROFILES[params.profile];
  const minCosine = Math.cos((params.coneHalfDeg * Math.PI) / 180);
  const lampTint = kelvinToLinearRGB(params.kelvin);
  const ends = baffleEndpoints(params.baffle);

  const fixtures = params.fixtures.map((spec) => buildFixture(spec, profile, minCosine));
  const ambientField = incidentLight({
    kind: "parallel",
    id: AMBIENT_ID,
    direction: [0, -1],
    normal: { unit: "W/m²", value: profile.ambientFillWm2 },
  });

  const reflectedBundles = computeReflectedBundles(fixtures, params.baffle, ends, profile, tick);

  // Back-wall irradiance lightmap evaluated via CandyMotion APIs.
  // Sized for snappy 60fps interaction while bilinearly upscaled for lush wall scallops.
  const gridCols = 58;
  const gridRows = 32;
  const wallPixels = new Uint8ClampedArray(gridCols * gridRows * 4);
  const exposure = 0.052;

  for (let row = 0; row < gridRows; row++) {
    // Row 0 = ceiling (maxY), row gridRows-1 = floor (minY)
    const v = (row + 0.5) / gridRows;
    const wy = ROOM.maxY - v * (ROOM.maxY - ROOM.minY);
    for (let col = 0; col < gridCols; col++) {
      const u = (col + 0.5) / gridCols;
      const wx = ROOM.minX + u * (ROOM.maxX - ROOM.minX);
      const result = evaluatePointPhotometrics(
        wx,
        wy,
        null,
        1.5,
        fixtures,
        ambientField,
        params.baffle,
        ends,
        reflectedBundles,
        profile,
        lampTint,
        tick,
      );

      // Subtle architectural wall base hue + photometric linear irradiance
      const linearWall = linearRGB(
        0.008 + result.rgb.r * exposure,
        0.01 + result.rgb.g * exposure,
        0.015 + result.rgb.b * exposure,
      );
      const [r, g, b] = encodeLinearBytes(linearWall);
      const idx = (row * gridCols + col) * 4;
      wallPixels[idx] = r;
      wallPixels[idx + 1] = g;
      wallPixels[idx + 2] = b;
      wallPixels[idx + 3] = 255;
    }
  }

  // Floor irradiance + Fresnel reflection strip evaluated with reflectBand([0, 1], floorIor, beams)
  const floorCount = 68;
  const floorSamples: FloorSample[] = [];
  const floorNormal: Bearing = [0, 1];
  for (let i = 0; i < floorCount; i++) {
    const u = (i + 0.5) / floorCount;
    const fx = ROOM.minX + u * (ROOM.maxX - ROOM.minX);
    const ev = evaluatePointPhotometrics(
      fx,
      0.04,
      floorNormal,
      ROOM.floorIor,
      fixtures,
      ambientField,
      params.baffle,
      ends,
      reflectedBundles,
      profile,
      lampTint,
      tick,
    );
    const specBoost = ev.reflectedWm2 * 0.24;
    floorSamples.push({
      x: fx,
      totalWm2: ev.totalWm2,
      reflectedWm2: ev.reflectedWm2,
      rgb: linearRGB(ev.rgb.r * 0.042, ev.rgb.g * 0.042, ev.rgb.b * 0.042),
      specularRgb: linearRGB(
        specBoost * lampTint.r,
        specBoost * lampTint.g,
        specBoost * lampTint.b,
      ),
    });
  }

  // Pedestal & sculpture multi-face irradiance & Fresnel highlights
  const pedestals = new Map<string, PedestalLighting>();
  for (const ped of PEDESTALS) {
    const topY = ped.plinthHeight + 0.55;
    const midY = ped.plinthHeight + 0.25;
    const topEv = evaluatePointPhotometrics(
      ped.x,
      topY,
      [0, 1],
      ped.relativeIndex,
      fixtures,
      ambientField,
      params.baffle,
      ends,
      reflectedBundles,
      profile,
      lampTint,
      tick,
    );
    const leftEv = evaluatePointPhotometrics(
      ped.x - ped.plinthWidth * 0.48,
      midY,
      [-0.86, 0.5],
      ped.relativeIndex,
      fixtures,
      ambientField,
      params.baffle,
      ends,
      reflectedBundles,
      profile,
      lampTint,
      tick,
    );
    const rightEv = evaluatePointPhotometrics(
      ped.x + ped.plinthWidth * 0.48,
      midY,
      [0.86, 0.5],
      ped.relativeIndex,
      fixtures,
      ambientField,
      params.baffle,
      ends,
      reflectedBundles,
      profile,
      lampTint,
      tick,
    );
    const frontEv = evaluatePointPhotometrics(
      ped.x,
      ped.plinthHeight * 0.65,
      [0, 0.65],
      ped.relativeIndex,
      fixtures,
      ambientField,
      params.baffle,
      ends,
      reflectedBundles,
      profile,
      lampTint,
      tick,
    );

    // Direction of strongest incident light for brushed-titanium specular highlight
    let peakAngle = -Math.PI / 2;
    let peakPower = -1;
    for (const fixture of fixtures) {
      const dx = fixture.spec.x - ped.x;
      const dy = ROOM.lampY - topY;
      const d = Math.hypot(dx, dy);
      const est = profile.intensityWsr / (d * d + 0.1);
      if (est > peakPower) {
        peakPower = est;
        peakAngle = Math.atan2(dy, dx);
      }
    }

    const totalWm2 = Math.max(topEv.totalWm2, (leftEv.totalWm2 + rightEv.totalWm2) * 0.5);
    const specScale = topEv.reflectedWm2 * 0.28;
    pedestals.set(ped.id, {
      id: ped.id,
      totalWm2,
      reflectance: topEv.reflectance,
      topRgb: linearRGB(
        topEv.rgb.r * 0.055 * ped.albedo[0],
        topEv.rgb.g * 0.055 * ped.albedo[1],
        topEv.rgb.b * 0.055 * ped.albedo[2],
      ),
      leftRgb: linearRGB(
        leftEv.rgb.r * 0.05 * ped.albedo[0],
        leftEv.rgb.g * 0.05 * ped.albedo[1],
        leftEv.rgb.b * 0.05 * ped.albedo[2],
      ),
      rightRgb: linearRGB(
        rightEv.rgb.r * 0.05 * ped.albedo[0],
        rightEv.rgb.g * 0.05 * ped.albedo[1],
        rightEv.rgb.b * 0.05 * ped.albedo[2],
      ),
      frontRgb: linearRGB(
        frontEv.rgb.r * 0.048 * ped.albedo[0],
        frontEv.rgb.g * 0.048 * ped.albedo[1],
        frontEv.rgb.b * 0.048 * ped.albedo[2],
      ),
      specularPeakAngle: peakAngle,
      specularRgb: linearRGB(
        specScale * lampTint.r,
        specScale * lampTint.g,
        specScale * lampTint.b,
      ),
    });
  }

  return {
    tick,
    lampTint,
    fixtures,
    baffleEnds: ends,
    gridCols,
    gridRows,
    wallPixels,
    floorSamples,
    pedestals,
    reflectedBundles,
    ambientField,
    profile,
  };
}

export function probePoint(
  solution: PhotometricFieldSolution,
  params: SceneParams,
  worldX: number,
  worldY: number,
): ProbeReading {
  // Clamp slightly below rail so inverseSquare never hits r = 0
  const x = Math.max(ROOM.minX + 0.05, Math.min(ROOM.maxX - 0.05, worldX));
  const y = Math.max(0.05, Math.min(ROOM.lampY - 0.16, worldY));
  const ev = evaluatePointPhotometrics(
    x,
    y,
    [0, 1],
    ROOM.floorIor,
    solution.fixtures,
    solution.ambientField,
    params.baffle,
    solution.baffleEnds,
    solution.reflectedBundles,
    solution.profile,
    solution.lampTint,
    solution.tick,
  );
  return {
    x,
    y,
    totalWm2: ev.totalWm2,
    reflectedWm2: ev.reflectedWm2,
    reflectancePct: ev.reflectance * 100,
    occludedByBaffle: ev.occluded,
    filteredByGlass: ev.filtered,
  };
}
