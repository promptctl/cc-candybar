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
export const lifeStep = 200;
export const lifetimes = Array.from(
  { length: 12 },
  (_, i) => (i + 1) * lifeStep,
);
export const defaultLife = 1600;
export const defaultSpread = 54;
const plume = { groups: 2, count: 5 };
const burst = { groups: 12, count: 12 };
export const steadyLimit = (ms: number) =>
  (plume.groups * plume.count * ms) / stepMs;
// Leave room for a tap every 160 ms throughout the chosen lifetime.
export const flareLimit = (ms: number) =>
  burst.groups * burst.count * Math.max(3, Math.ceil(ms / 160));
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
  function nozzle(
    ms: number,
    pattern: typeof plume,
    limit: number,
    spread: () => number,
  ) {
    const source = take(
      emitter(world, ports, {
        limit,
        lifetime: { unit: "simulation ms", value: ms },
      }),
    );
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
  // A source owns the lifetime of its births. Switch the pair for future
  // pulses while the same flight keeps the old grains and their wind.
  let halfAngle = (defaultSpread * Math.PI) / 360;
  const presets = new Map(
    lifetimes.map((ms) => [
      ms,
      {
        spray: nozzle(
          ms,
          plume,
          steadyLimit(ms),
          () => halfAngle * (0.5 + random()),
        ),
        flash: nozzle(ms, burst, flareLimit(ms), () => halfAngle * 2.5),
      },
    ]),
  );
  let selected = presets.get(defaultLife)!;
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
      const choice = presets.get(lifeMs);
      if (!choice || !(spreadDegrees > 0 && spreadDegrees <= 120))
        throw RangeError("Unsupported lifetime or cone");
      selected = choice;
      halfAngle = (spreadDegrees * Math.PI) / 360;
    },
    fire(aim: Aim, flare = false) {
      jet = aim;
      if (flare) selected.flash(aim);
    },
    stop() {
      jet = undefined;
    },
    blow: (direction: Draft) => take(gust.set(air(direction))),
    advance() {
      if (jet) selected.spray(jet);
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
