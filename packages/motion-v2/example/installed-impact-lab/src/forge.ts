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
export const lifetimes = Array.from({ length: 12 }, (_, i) => (i + 1) * 200);
export const defaultLife = 1600;
export const defaultSpread = 54;
const plume = pattern(2, 5, defaultLife / stepMs);
const burst = pattern(12, 12, defaultLife / stepMs, 3);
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
    const sources = lifetimes.map((ms) =>
      take(
        emitter(world, ports, {
          limit: pattern.limit,
          lifetime: { unit: "simulation ms", value: ms },
        }),
      ),
    );
    return (aim: Aim) => {
      const source = sources[setting]!;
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
  let setting = lifetimes.indexOf(defaultLife);
  let halfAngle = (defaultSpread * Math.PI) / 360;
  const spray = nozzle(
    {
      ...plume,
      limit: (lifetimes.at(-1)! / stepMs) * plume.groups * plume.count,
    },
    () => halfAngle * (0.5 + random()),
  );
  const flash = nozzle(burst, () => halfAngle * 2.5);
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
    tune(lifeMs: number, spreadDegrees: number) {
      const choice = lifetimes.indexOf(lifeMs);
      if (choice < 0 || !(spreadDegrees > 0 && spreadDegrees <= 120))
        throw RangeError("Unsupported lifetime or cone");
      setting = choice;
      halfAngle = (spreadDegrees * Math.PI) / 360;
    },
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

// World coordinates of the illustrated floor relative to the swivel.
export const floorY = -0.39;
export function landing(from: { x: number; y: number }, x: number, y: number) {
  if (from.y <= floorY || y > floorY) return undefined;
  return from.x + (x - from.x) * ((from.y - floorY) / (from.y - y));
}
