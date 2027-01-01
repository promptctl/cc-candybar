import {
  acceleratedFlight,
  ballistic,
  createTimedWorld,
  directionalSource,
  linearDrag,
  parallelFan,
  velocityField,
  wind,
} from "@promptctl/candymotion";

// A prescribed wind is sampled by the flight at the start of each interval.
export function windWorkshop() {
  const world = createTimedWorld(Symbol(), {
    unit: "simulation ms",
    value: 100,
  });
  const zero = { unit: "m/s²", value: 0 } as const;
  const flight = world.edit((d) =>
    acceleratedFlight(
      d,
      Symbol(),
      ballistic({ frame: "world", x: zero, y: zero }),
      undefined,
      { unit: "kg", value: 2 },
    ),
  );
  if (!flight.accepted) return flight;
  const sources = [-1, 1].map((direction) => ({
    id: Symbol("fan"),
    field: velocityField(
      parallelFan(
        directionalSource({ frame: "world", x: -direction, y: 0 }, [
          direction,
          0,
        ]),
        0,
        { unit: "m", value: 2 },
        { unit: "m/s", value: 4 },
      ),
    ),
  }));
  const installed = wind(world, flight.result, {
    sources,
    response: linearDrag({ unit: "kg/s", value: 1 }),
    time: "steady",
  });
  if (!installed.accepted) return installed;
  return { world, flight: flight.result, wind: installed.result, sources };
}
