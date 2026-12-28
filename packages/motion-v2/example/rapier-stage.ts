import {
  accepted,
  createTimedWorld,
  type Tick,
  type Sample,
} from "@promptctl/candymotion";
import { boxes, type Frame, type Pose } from "@promptctl/candymotion/rapier";
import { step, ms } from "./drive.js";
import {
  block,
  floor,
  supported,
  strike,
  copyStrike,
} from "./rapier-fixture.js";
import { result } from "./result.js";
export { host } from "./host.js";

export interface Picture {
  readonly tick: number;
  readonly revision: number;
  readonly box: Pose;
  readonly support: Pose;
}
function picture({
  tick,
  revision,
  result: frame,
}: Sample<Frame> & { tick: Tick }): Picture {
  return {
    tick: tick.value,
    revision,
    box: frame.get(block)!,
    support: frame.get(floor)!,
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
  // Quantize host instants once, before subtraction. Differences of
  // fractional JS milliseconds can put an input on the preceding tick.
  const micros = (now: number) => Math.round(now * 1000);
  let through = micros(start);
  const time = world.time;
  function read() {
    const sample = world.read(poses);
    if (!sample.accepted) throw Error(sample.cause);
    return picture(sample);
  }
  function advance(now: number) {
    const at = micros(now);
    const elapsed = ms((at - through) / 1000);
    const outcome = time.elapse(elapsed);
    through = at;
    return outcome;
  }
  return {
    read,
    advance,
    time,
    strike(now: number) {
      result(advance(now));
      const { box } = read();
      result(
        world.edit((d) =>
          d.submit(solver, "strike", strike(box.x, box.y, 8), copyStrike),
        ),
      );
    },
    speed(now: number, rate: number) {
      result(advance(now));
      result(time.setRate(rate));
    },
    observe(draw: (shot: Picture) => void) {
      return result(
        world.watch(
          [accepted(poses, (f) => f, Object.is)],
          (f) => f,
          (s) => draw(picture(s)),
        ),
      );
    },
    dispose() {
      result(world.dispose());
    },
  };
}
export { loadRapier } from "@promptctl/candymotion/rapier";
export { supported } from "./rapier-fixture.js";
