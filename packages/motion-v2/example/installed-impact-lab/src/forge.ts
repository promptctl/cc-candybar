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
export type Aim = { readonly angle: number; readonly reach: number };
export const stepMs = 20;
function pattern(
  groups: number,
  count: number,
  ticks: number,
  concurrent: number = ticks,
) {
  return {
    groups,
    count,
    lifetime: { unit: "simulation ms" as const, value: ticks * stepMs },
    limit: groups * count * concurrent,
  };
}
const plume = pattern(2, 5, 79);
const burst = pattern(12, 12, 34, 3);
export const steadyLimit = plume.limit;
export const flareLimit = burst.limit;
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
  // One flight, two budgets. A flare cannot interrupt the steady jet.
  function nozzle(pattern: typeof plume, spread: () => number) {
    const source = take(emitter(world, ports, pattern));
    return (aim: Aim) => {
      const at = mouth(aim);
      const { groups, count } = pattern;
      for (let i = 0; i < groups; i++) {
        const speed = (4 + aim.reach * 8.2) * (0.34 + random() * 0.88);
        const width = spread();
        const directions = Array.from({ length: count }, () => {
          const a = aim.angle + width * (random() + random() - 1);
          return [Math.cos(a), Math.sin(a)] as const;
        });
        take(
          source.spray(at, count, {
            aim: "world",
            directions,
            speed: { unit: "m/s", value: speed },
          }),
        );
      }
    };
  }
  // Vary the cone between pulses even while the nozzle is still.
  const spray = nozzle(plume, () => 0.24 + random() * 0.47);
  const flash = nozzle(burst, () => 1.22);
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
  return {
    fire(aim: Aim, flare = false) {
      jet = aim;
      if (flare) flash(aim);
    },
    stop() {
      jet = undefined;
    },
    blow: (direction: Draft) => take(gust.set(air(direction))),
    advance() {
      if (jet) spray(jet);
      take(world.time.advance(1));
    },
    read: () => take(world.read(ports[0])),
    get elapsedMs() {
      return world.time.tick.value * stepMs;
    },
    dispose: () => take(world.dispose()),
  };
}
