import {
  ballistic,
  createTimedWorld,
  directionalSource,
  emitter,
  interactingFlight,
  linearDrag,
  parallelFan,
  velocityField,
  wind,
  type GrainRows,
  type Outcome,
} from "@promptctl/candymotion";

function take<T>(outcome: Outcome<T>) {
  if (!outcome.accepted) throw Error(outcome.cause, { cause: outcome });
  return outcome.result;
}

export type Draft = -1 | 0 | 1;
export type Aim = { angle: number; reach: number };
export const stepMs = 20;
const streamTicks = 79;
const streamSize = 10;
export const steadyLimit = streamTicks * streamSize;
export const flareLimit = 432;
export const barrel = 0.85;

export function mouth({ angle }: Aim) {
  return {
    frame: "world" as const,
    x: barrel * Math.cos(angle),
    y: barrel * Math.sin(angle),
  };
}

export function forge(rows?: GrainRows) {
  const world = createTimedWorld(Symbol("Forge"), {
    unit: "simulation ms",
    value: stepMs,
  });
  const gravity = ballistic({
    frame: "world",
    x: { unit: "m/s²", value: 0 },
    y: { unit: "m/s²", value: -11 },
  });
  const ports = take(
    world.edit((d) =>
      interactingFlight(
        d,
        Symbol("Sparks"),
        gravity,
        { mass: { unit: "kg", value: 1 } },
        rows,
      ),
    ),
  );
  const sparks = take(
    emitter(world, ports, {
      lifetime: { unit: "simulation ms", value: streamTicks * stepMs },
      limit: steadyLimit,
    }),
  );
  // One flight, two budgets. A flare cannot interrupt the steady jet.
  const flash = take(
    emitter(world, ports, {
      lifetime: { unit: "simulation ms", value: 680 },
      limit: flareLimit,
    }),
  );
  const fan = Symbol("Crosswind");
  function air(direction: Draft) {
    return {
      time: "steady" as const,
      response: linearDrag({ unit: "kg/s", value: 0.85 }),
      sources:
        direction === 0
          ? []
          : [
              {
                id: fan,
                field: velocityField(
                  parallelFan(
                    directionalSource(
                      { frame: "world", x: -18 * direction, y: 0 },
                      [direction, 0],
                    ),
                    0,
                    { unit: "m", value: 40 },
                    { unit: "m/s", value: 13 },
                  ),
                ),
              },
            ],
    };
  }
  const gust = take(wind(world, ports, air(0)));
  let jet: Aim | undefined;
  let seed = 17;
  function random() {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  }
  // A stream repeats its spray pattern for each birth batch. Give each
  // pulse its own cone and speed so a stationary torch still scatters.
  function pulse(aim: Aim, flare: boolean) {
    const at = mouth(aim);
    const groups = flare ? 12 : 2;
    for (let i = 0; i < groups; i++) {
      const speed = (4 + aim.reach * 8.2) * (0.34 + random() * 0.88);
      const width = flare ? 1.22 : 0.24 + random() * 0.47;
      const count = flare ? 12 : streamSize / groups;
      const directions = Array.from({ length: count }, () => {
        const a = aim.angle + width * (random() + random() - 1);
        return [Math.cos(a), Math.sin(a)] as const;
      });
      take(
        (flare ? flash : sparks).spray(at, count, {
          aim: "world",
          directions,
          speed: { unit: "m/s", value: speed },
        }),
      );
    }
  }
  return {
    fire(aim: Aim, flare = false) {
      jet = aim;
      if (flare) pulse(aim, true);
    },
    stop() {
      jet = undefined;
    },
    blow: (direction: Draft) => take(gust.set(air(direction))),
    advance() {
      if (jet) pulse(jet, false);
      take(world.time.advance(1));
    },
    read: () => take(world.read(ports[0])),
    dispose: () => take(world.dispose()),
  };
}
