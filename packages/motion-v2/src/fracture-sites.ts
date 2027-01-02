import { bodyPointVelocity, type CentredMotion } from "./body-mass.js";
import { type Point } from "./description.js";
import { centredSampler, polyline, type PathSample } from "./path.js";
import { plateFrame, worldPoint, type Velocity } from "./placement.js";
import { capturePhysicalPoint } from "./physical-point.js";
import { Separation } from "./separation.js";

/** Shared motion is the solved carrier at handoff. Independently moving
 * surfaces require a side and the frame containing the successors. */
export type FractureMotion =
  | { readonly kind: "shared"; readonly carrier: CentredMotion }
  | {
      readonly kind: "sides";
      readonly side: "a" | "b";
      readonly frame: {
        readonly successor: (
          split: Separation,
          key: symbol,
        ) => symbol | undefined;
        readonly get: (id: symbol) => CentredMotion | undefined;
      };
    };

export interface FractureSite {
  readonly at: Point<"world">;
  readonly velocity: Velocity;
}

function capturePose(pose: CentredMotion): CentredMotion {
  const { id, x, y, angle, vx, vy, spin } = pose;
  const mass = "mass" in pose ? pose.mass : undefined;
  if (
    typeof id !== "symbol" ||
    ![x, y, angle, vx, vy, spin].every(Number.isFinite)
  )
    throw RangeError("expected finite fracture motion");
  const centre =
    mass === undefined ? undefined : capturePhysicalPoint(mass.centre);
  if (centre && centre.frame.local !== id)
    throw RangeError("expected a mass centre on the fracture body");
  return Object.freeze({
    id,
    x,
    y,
    angle,
    vx,
    vy,
    spin,
    mass: centre && Object.freeze({ centre }),
  });
}

// [LAW:one-source-of-truth] A division issues each seam once, with both
// material owners. Its traversal supplies the order and direction of travel.
export function fractureSampler<S extends symbol>(
  split: Separation<S>,
  metresPerUnit: number,
  motion: FractureMotion,
  keys?: readonly symbol[],
) {
  Separation.require(split);
  const { division } = split;
  const source = division.source;
  if (keys !== undefined && !Array.isArray(keys))
    throw RangeError("expected distinct seams of this fracture");
  const selectedKeys = keys === undefined ? undefined : new Set(keys);
  if (selectedKeys) {
    const available = new Set(division.seams.map(({ key }) => key));
    if (
      selectedKeys.size !== keys!.length ||
      [...selectedKeys].some((key) => !available.has(key))
    )
      throw RangeError("expected distinct seams of this fracture");
  }
  const chosen = division.seams.filter(
    ({ key }) => !selectedKeys || selectedKeys.has(key),
  );
  const paths = chosen.map(({ key, start, end }) =>
    polyline(
      source.representation,
      [
        { id: key, at: start },
        { id: Symbol("seam end"), at: end },
      ],
      metresPerUnit as S extends "world" ? 1 : number,
    ),
  );
  const sample = centredSampler<PathSample<S>>(paths, undefined, true);
  const seams = new Map(chosen.map((seam) => [seam.key, seam]));
  const pieces = new Map(division.parts.map((part) => [part.id, part.region]));
  const kind = motion.kind;
  const sides =
    kind === "sides" ? { side: motion.side, frame: motion.frame } : undefined;
  const side = sides?.side;
  if (sides && side !== "a" && side !== "b")
    throw RangeError("expected a selected fracture side");
  const shared = kind === "shared" ? capturePose(motion.carrier) : undefined;
  if (shared && shared.id !== split.carrier)
    throw RangeError("expected the solved carrier of this fracture");
  const selected = new Map<
    symbol,
    { pose: CentredMotion; region: typeof source }
  >();
  if (sides) {
    for (const seam of chosen) {
      const part = seam[side!];
      if (selected.has(part)) continue;
      const id = sides.frame.successor(split, split.key(part));
      const pose = id && sides.frame.get(id);
      const region = pieces.get(part);
      const captured = pose && capturePose(pose);
      if (!captured || captured.id !== id || !region)
        throw RangeError("expected the live fracture side");
      selected.set(part, { pose: captured, region });
    }
  } else if (!shared) throw RangeError("expected the shared carrier motion");
  const sharedFrame = shared && plateFrame(source, metresPerUnit);
  const frames = new Map(
    Array.from(
      selected,
      ([part, { pose, region }]) =>
        [part, { pose, frame: plateFrame(region, metresPerUnit) }] as const,
    ),
  );
  function locate(ordinal: number, count: number) {
    const {
      sample: { at, span },
      last,
    } = sample.locate(ordinal, count);
    const seam = seams.get(span.from)!;
    const selected = side && frames.get(seam[side]);
    const pose = shared ?? selected!.pose;
    const frame = sharedFrame ?? selected!.frame;
    const local = frame.on(pose.id, at);
    const world = worldPoint(pose, local);
    Object.freeze(world);
    return { at: world, last, pose, local };
  }
  function site(ordinal: number, count: number): FractureSite {
    const { at, pose, local } = locate(ordinal, count);
    const velocity = bodyPointVelocity(pose, local);
    if (![velocity.xPerSecond, velocity.yPerSecond].every(Number.isFinite))
      throw RangeError("unrepresentable fracture velocity");
    return Object.freeze({
      at,
      velocity: Object.freeze(velocity),
    });
  }
  return { locate, sample: site };
}

/** Place equal portions along unique fresh seams, carrying the selected
 * material's velocity at each mark. */
export function fractureSites<S extends symbol>(
  split: Separation<S>,
  metresPerUnit: number,
  count: number,
  motion: FractureMotion,
  keys?: readonly symbol[],
): Iterable<FractureSite> {
  if (!Number.isSafeInteger(count) || count < 0)
    throw RangeError("expected a nonnegative whole site count");
  const sample = fractureSampler(split, metresPerUnit, motion, keys);
  return Object.freeze({
    *[Symbol.iterator]() {
      for (let ordinal = 0; ordinal < count; ordinal++)
        yield sample.sample(ordinal, count);
    },
  });
}
