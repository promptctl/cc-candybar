import { pictures } from "./pictures.js";
import {
  createTimedWorld,
  type Tick,
  type Sample,
} from "@promptctl/candymotion";
import {
  boxes,
  type BodyId,
  type Frame,
  type Pose,
} from "@promptctl/candymotion/rapier";
import { playback } from "./host.js";
import { step } from "./drive.js";
import {
  block,
  floor,
  supported,
  strike,
  copyStrike,
} from "./rapier-fixture.js";
import { result } from "./result.js";

export interface Picture {
  readonly tick: number;
  readonly revision: number;
  readonly box: Pose<BodyId>;
  readonly support: Pose<BodyId>;
}
function picture(
  body: BodyId,
  base: BodyId,
  { tick, revision, result: frame }: Sample<Frame> & { tick: Tick },
): Picture {
  return {
    tick: tick.value,
    revision,
    box: frame.get(body)!,
    support: frame.get(base)!,
  };
}
export function clearance({ box, support }: Picture) {
  const [shape, base] = supported.bodies;
  return (
    box.y -
    Math.abs(Math.cos(box.angle)) * shape.halfHeight -
    Math.abs(Math.sin(box.angle)) * shape.halfWidth -
    (support.y + base.halfHeight)
  );
}

// For the supported drop, record the first upward change in velocity
// after the lower edge reaches the floor. This is a motion observation.
export function flight() {
  let previous: Picture | undefined;
  let falling = true;
  let response: number | undefined;
  return {
    record(shot: Picture) {
      if (previous) {
        if (previous.box.sleeping && !shot.box.sleeping) falling = true;
        if (
          falling &&
          clearance(previous) <= 0 &&
          previous.box.vy < 0 &&
          shot.box.vy > previous.box.vy
        ) {
          response = shot.tick;
          falling = false;
        }
      }
      previous = shot;
    },
    get response() {
      return response;
    },
  };
}

export function installation(fork: Parameters<typeof boxes>[1]) {
  const world = createTimedWorld(Symbol(), step);
  const [poses, solver] = result(world.edit((d) => boxes(d, fork, supported)));
  return { world, poses, solver };
}

// The host accounts for elapsed time before accepting any live input.
// A display can attach to the readings without taking over the clock.
export function stage(
  { world, poses, solver }: ReturnType<typeof installation>,
  start: number,
) {
  const control = playback(world.time, start);
  const { member } = result(world.read(poses));
  const body = member(block)!,
    base = member(floor)!;
  const frames = pictures(world, poses, (sample) =>
    picture(body, base, sample),
  );
  return {
    ...control,
    ...frames,
    shapes: supported.bodies,
    strike: control.input(() => {
      const { box } = frames.read();
      result(
        world.edit((d) =>
          d.submit(
            solver,
            "strike",
            strike(box.id, box.x, box.y, 8),
            copyStrike,
          ),
        ),
      );
    }),
    dispose() {
      result(world.dispose());
    },
  };
}
export { loadRapier } from "@promptctl/candymotion/rapier";
export { supported } from "./rapier-fixture.js";
