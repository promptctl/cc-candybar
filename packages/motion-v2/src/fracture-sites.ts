import { bodyPointVelocity } from "./body-mass.js";
import { type Point } from "./description.js";
import { centredSampler, polyline, type PathSample } from "./path.js";
import { plateFrame, worldPoint, type Velocity } from "./placement.js";
import { capturePhysicalPoint } from "./physical-point.js";
import type { AssemblyFrame, Pose } from "./rigid.js";
import { Separation } from "./separation.js";

/** Shared motion is the solved carrier at handoff. Independently moving
 * surfaces require a side and the frame containing the successors. */
export type FractureMotion =
  | { readonly kind: "shared"; readonly carrier: Pose }
  | {
      readonly kind: "sides";
      readonly side: "a" | "b";
      readonly frame: Pick<AssemblyFrame, "member" | "get">;
    };

export interface FractureSite {
  readonly at: Point<"world">;
  readonly velocity: Velocity;
}

function capturePose(pose: Pose): Pose {
  const { id, x, y, angle, vx, vy, spin, sleeping, mass } = pose;
  return Object.freeze({
    id,
    x,
    y,
    angle,
    vx,
    vy,
    spin,
    sleeping,
    mass:
      mass &&
      Object.freeze({
        mass: mass.mass,
        inertia: mass.inertia,
        centre: capturePhysicalPoint(mass.centre),
      }),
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
  const selectedKeys = keys && new Set(keys);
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
  const sample = centredSampler<PathSample<S>>(paths);
  const seams = new Map(chosen.map((seam) => [seam.key, seam]));
  const pieces = new Map(division.parts.map((part) => [part.id, part.region]));
  const side = motion.kind === "sides" ? motion.side : undefined;
  if (motion.kind === "sides" && side !== "a" && side !== "b")
    throw RangeError("expected a selected fracture side");
  const shared =
    motion.kind === "shared" ? capturePose(motion.carrier) : undefined;
  if (shared && shared.id !== split.carrier)
    throw RangeError("expected the solved carrier of this fracture");
  const selected = new Map<symbol, { pose: Pose; region: typeof source }>();
  if (motion.kind === "sides") {
    for (const seam of chosen) {
      const part = seam[side!];
      if (selected.has(part)) continue;
      const id = motion.frame.member(split.key(part));
      const pose = id && motion.frame.get(id);
      const region = pieces.get(part);
      if (!pose || !region) throw RangeError("expected a live fracture side");
      selected.set(part, { pose: capturePose(pose), region });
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
  return (ordinal: number, count: number): FractureSite => {
    const { at, span } = sample(ordinal, count);
    const seam = seams.get(span.from)!;
    const selected = side && frames.get(seam[side]);
    const pose = shared ?? selected!.pose;
    const frame = sharedFrame ?? selected!.frame;
    const local = frame.on(pose.id, at);
    const world = worldPoint(pose, local);
    Object.freeze(world);
    return Object.freeze({
      at: world,
      velocity: Object.freeze(bodyPointVelocity(pose, local)),
    });
  };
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
        yield sample(ordinal, count);
    },
  });
}
