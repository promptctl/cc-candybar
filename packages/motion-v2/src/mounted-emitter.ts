import type { Lifetime, Local, Reading, Receiving } from "./access.js";
import { bodyPointVelocity } from "./body-mass.js";
import { finishContribution, skipContribution } from "./contribution.js";
import { useReading, useTime, type TimedEdit } from "./declaration.js";
import type { Point, Quantity } from "./description.js";
import { emitter, type Emitter } from "./emitter.js";
import { flightBursts } from "./flight.js";
import { orientSpray, type GrainBurst } from "./grain-burst.js";
import { checkBirth, sourceOf } from "./grain-source.js";
import { current, type InputAt } from "./input.js";
import type { createTimedWorld } from "./membership.js";
import type { Outcome } from "./outcome.js";
import { capturePhysicalPoint } from "./physical-point.js";
import { worldPoint } from "./placement.js";
import type { Frame, Pose } from "./rigid.js";
import type { BodyId } from "./roster.js";
import { captureSpray, type CapturedSpray, type Spray } from "./spray.js";
import { mountedStream, type GrainStream, type StreamMount } from "./stream.js";

type World<W extends symbol> = Pick<
  ReturnType<typeof createTimedWorld<W>>,
  "edit" | "read" | "inspect" | "time"
>;
type Mark<S extends symbol> = Point<{ readonly local: BodyId<S> }>;
type MountPose<S extends symbol> = Pick<
  Pose<BodyId<S>>,
  "id" | "x" | "y" | "angle" | "vx" | "vy" | "spin"
> & {
  readonly mass: { readonly centre: Mark<S> } | undefined;
};

export interface MountedEmitter<W extends symbol, S extends symbol> {
  readonly spray: (
    at: Mark<S>,
    count: number,
    pattern: Spray,
  ) => Outcome<Lifetime<W> | undefined>;
  readonly sprayStream: (
    at: Mark<S>,
    rate: Quantity<"1/s">,
    pattern: Spray,
  ) => Outcome<GrainStream>;
}

function place<S extends symbol>(
  sample: Pose<BodyId<S>>,
  at: Mark<S>,
  pattern: CapturedSpray,
  count: number,
): GrainBurst {
  const pose = mountPose(sample, at.frame.local);
  // The original local mark retains the offset even at distant world coordinates.
  return {
    kind: "burst",
    at: worldPoint(pose, at),
    count,
    ...orientSpray(pattern, pose.angle),
    carried: bodyPointVelocity(pose, at),
  };
}

// [LAW:parse-dont-validate] Admit only the motion used by a launch. A
// provider may return a different value on every property access.
function mountPose<S extends symbol>(
  pose: Pose<BodyId<S>>,
  body: BodyId<S>,
): MountPose<S> {
  const { id, x, y, angle, vx, vy, spin, mass } = pose;
  if (id !== body || ![x, y, angle, vx, vy, spin].every(Number.isFinite))
    throw RangeError("expected a finite pose on this body");
  let centre: Mark<S> | undefined;
  if (mass !== undefined) {
    centre = capturePhysicalPoint(mass.centre);
    if (centre.frame.local !== body)
      throw RangeError("expected a mass centre on this body");
  }
  return { id, x, y, angle, vx, vy, spin, mass: centre && { centre } };
}

function readMount<S extends symbol>(
  frame: Pick<Frame<S>, "get">,
  body: BodyId<S>,
) {
  const pose = frame.get(body);
  return pose === undefined ? undefined : mountPose(pose, body);
}

// Long lived callbacks own captured values, outside the caller's activation.
function mountSource<W extends symbol, S extends symbol>(
  pose: InputAt<W, Pose<BodyId<S>> | undefined, "current">,
  alive: InputAt<W, boolean, "current">,
  mark: Mark<S>,
  pattern: CapturedSpray,
): StreamMount<W, Pose<BodyId<S>> | undefined> {
  return {
    pose,
    alive,
    place: (solved, count) =>
      solved ? place(solved, mark, pattern, count) : skipContribution,
  };
}

function pendingBurst<W extends symbol, S extends symbol>(
  d: TimedEdit<W>,
  bursts: Receiving<W, GrainBurst>,
  pose: InputAt<W, Pose<BodyId<S>> | undefined, "current">,
  mark: Mark<S>,
  pattern: CapturedSpray,
  count: number,
) {
  return d.contribute(
    bursts,
    { source: "Mounted grain burst", decide: () => "finish" },
    (burst: GrainBurst) => burst,
    ["pose"],
    { pose },
    (solved) =>
      solved ? place(solved, mark, pattern, count) : finishContribution,
    (burst) => burst,
  );
}

function bindMounted<W extends symbol, P extends symbol, S extends symbol>(
  world: World<W>,
  grains: Emitter<NoInfer<W>, P>["grains"],
  assembly: Reading<NoInfer<W>, Pick<Frame<S>, "get">>,
  body: BodyId<NoInfer<S>>,
): Outcome<MountedEmitter<W, S>> {
  // Read each capability once. The validated pair is also the pair we use.
  if (!grains || typeof grains !== "object") {
    const inspection = world.inspect();
    if (!inspection.accepted) return inspection;
    return {
      accepted: false,
      cause: "incompatible endpoint",
      target: world,
      role: "flight",
      revision: inspection.revision,
    };
  }
  const { state, launches } = grains;
  const paired = emitter(world, [state, launches]);
  if (!paired.accepted) return paired;
  const reading = world.read(assembly);
  if (!reading.accepted) return reading;
  // [LAW:composability] A mount changes placement, retaining the bound source.
  const source =
    sourceOf(grains, state, launches) ??
    sourceOf(paired.result.grains, state, launches)!;
  const bursts = flightBursts(launches, source);
  const present = readMount(reading.result, body);
  // A provider can edit or dispose the world while resolving the pose.
  const live = world.inspect();
  if (!live.accepted) return live;
  if (live.revision !== reading.revision)
    return {
      accepted: false,
      cause: "provider refused",
      target: assembly,
      error: Error("mount changed during binding"),
      revision: live.revision,
    };
  if (!bursts || !present)
    return {
      accepted: false,
      cause: "provider refused",
      target: body,
      error: RangeError("expected a live mount and flight"),
      revision: reading.revision,
    };

  function capture(at: Mark<S>, spray: Spray) {
    const mark = capturePhysicalPoint(at);
    if (mark.frame.local !== body)
      throw RangeError("expected a mark on this body");
    Object.freeze(mark.frame);
    const pattern = captureSpray(spray);
    return { mark, pattern };
  }
  // Pose changes alone do not schedule a launch. A due pulse reads the
  // current pose; the separate alive input owns stream retirement.
  const pose = current(
    assembly,
    (frame) => frame.get(body),
    () => true,
  );
  const alive = current(assembly, (frame) => !!frame.get(body));
  const mount = Object.freeze<MountedEmitter<W, S>>({
    spray(at, count, spray) {
      const installed = world.edit((d): Array<Local<Lifetime<W>>> => {
        d[useReading](assembly);
        const live = world.read(assembly);
        const solved = live.accepted && readMount(live.result, body);
        if (!solved) throw RangeError("expected a live mount");
        const { mark, pattern } = capture(at, spray);
        if (!Number.isSafeInteger(count) || count < 0)
          throw RangeError("expected a nonnegative whole grain count");
        if (!count) return [];
        const { tick, step } = d[useTime]();
        checkBirth(source, tick.value + 1, step);
        return [pendingBurst<W, S>(d, bursts, pose, mark, pattern, count)];
      });
      return installed.accepted
        ? { ...installed, result: installed.result[0] }
        : installed;
    },
    sprayStream(at, rate, spray) {
      return mountedStream<W, Pose<BodyId<S>> | undefined>(
        world,
        bursts,
        source,
        rate,
        (d) => {
          d[useReading](assembly);
          const live = world.read(assembly);
          if (!live.accepted || !readMount(live.result, body))
            throw RangeError("expected a live mount");
          const { mark, pattern } = capture(at, spray);
          return mountSource<W, S>(pose, alive, mark, pattern);
        },
      );
    },
  });
  return { ...reading, result: mount };
}

/** Bind launches to one live body identity in the same world as the flight. */
export function mountedEmitter<
  W extends symbol,
  P extends symbol,
  S extends symbol,
>(
  world: World<W>,
  grains: Emitter<NoInfer<W>, P>["grains"],
  assembly: Reading<NoInfer<W>, Pick<Frame<S>, "get">>,
  body: BodyId<NoInfer<S>>,
): Outcome<MountedEmitter<W, S>> {
  try {
    return bindMounted(world, grains, assembly, body);
  } catch (error) {
    const inspection = world.inspect();
    if (!inspection.accepted) return inspection;
    return {
      accepted: false,
      cause: "provider refused",
      target: assembly,
      error,
      revision: inspection.revision,
    };
  }
}
