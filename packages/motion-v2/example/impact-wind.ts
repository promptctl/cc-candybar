import {
  acceleratedFlight,
  ballistic,
  createTimedWorld,
  directionalSource,
  flight,
  linearDrag,
  parallelFan,
  stockedFlight,
  velocityField,
  wind,
  type Outcome,
} from "@promptctl/candymotion";

declare const console: { log(label: string, value: unknown): void };

function take<T>(outcome: Outcome<T>): T {
  if (!outcome.accepted) throw Error(outcome.cause);
  return outcome.result;
}

// A prescribed wind is sampled by the flight at the start of each interval.
export function windWorkshop() {
  const world = createTimedWorld(Symbol(), {
    unit: "simulation ms",
    value: 100,
  });
  const zero = { unit: "m/s²", value: 0 } as const;
  const flight = take(
    world.edit((d) =>
      acceleratedFlight(
        d,
        Symbol(),
        ballistic({ frame: "world", x: zero, y: zero }),
        undefined,
        { unit: "kg", value: 2 },
      ),
    ),
  );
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
  const installed = take(
    wind(world, flight, {
      sources,
      response: linearDrag({ unit: "kg/s", value: 1 }),
      time: "steady",
    }),
  );
  return { world, flight, wind: installed, sources };
}

// Run this file to compare the bed with a nozzle moved out of the workshop.
const workshop = windWorkshop();
const { world, flight: ports, wind: installed, sources } = workshop;
const at = { frame: "world", x: 0, y: 0 } as const;
const still = { frame: "world", xPerSecond: 0, yPerSecond: 0 } as const;
take(
  world.set(ports[0], {
    kind: "emit",
    grains: [
      { number: 0, at, velocity: { ...still, xPerSecond: 2 } },
      { number: 1, at, velocity: still },
    ],
  }),
);
const first = take(world.read(ports[0]));
const moving = first.member(0)!,
  resting = first.member(1)!;
const initial = world.time.advance(1);
take(initial);
const bed = take(world.read(ports[0]));
console.log("Opposing fans", {
  movingForce: bed.wind?.(moving)?.force.x.value, // -2 N
  restingForce: bed.wind?.(resting)?.force.x.value, // 0 N
  movingVelocity: bed.velocity(moving)?.xPerSecond, // 1.9 m/s
  loads: initial.transfers.length,
});
const nozzle = {
  id: sources[0]!.id,
  field: velocityField(
    parallelFan(
      directionalSource({ frame: "world", x: 10, y: 0 }, [-1, 0]),
      0,
      { unit: "m", value: 2 },
      { unit: "m/s", value: 4 },
    ),
  ),
};
take(
  installed.set({
    sources: [nozzle, sources[1]!],
    response: linearDrag({ unit: "kg/s", value: 1 }),
    time: "steady",
  }),
);
take(world.time.advance(1));
const moved = take(world.read(ports[0]));
console.log("Nozzle moved", {
  restingForce: moved.wind?.(resting)?.force.x.value, // +4 N
  restingVelocity: moved.velocity(resting)?.xPerSecond, // 0.2 m/s
});
take(world.dispose());

// The same three ports can describe a massless flight. Wind requires mass.
function typeChecks() {
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 100 });
  const zero = { unit: "m/s²", value: 0 } as const;
  const law = ballistic({ frame: "world", x: zero, y: zero });
  const options = {
    sources: [],
    response: linearDrag({ unit: "kg/s", value: 1 }),
    time: "steady",
  } as const;
  const passive = take(w.edit((d) => flight(d, Symbol(), law)));
  const massive = take(
    w.edit((d) =>
      flight(d, Symbol(), law, undefined, { unit: "kg", value: 1 }),
    ),
  );
  const driven = take(w.edit((d) => acceleratedFlight(d, Symbol(), law)));
  const stock = take(
    w.edit((d) =>
      stockedFlight(d, Symbol(), law, undefined, { unit: "kg", value: 1 }),
    ),
  );
  // @ts-expect-error A passive flight has no mass or acceleration inlet.
  wind(w, passive, options);
  // @ts-expect-error A passive massive flight has no acceleration inlet.
  wind(w, massive, options);
  // @ts-expect-error A driven flight without mass cannot receive wind.
  wind(w, driven, options);
  // @ts-expect-error Stocked passive flight has no acceleration inlet.
  wind(w, stock, options);
}
void typeChecks;
