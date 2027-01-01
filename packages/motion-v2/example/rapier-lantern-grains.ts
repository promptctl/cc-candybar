import {
  Region,
  accepted,
  captureLaunch,
  captureStockBirth,
  createTimedWorld,
  current,
  flight,
  skipContribution,
  stockedFlight,
  type ComputedReceiving,
  type Flight,
  type GrainEdit,
  type GrainImpulse,
  type GrainRows,
  type Launch,
  type Outcome,
  type Receiving,
  type Reference,
  type TransferEnd,
  type Point,
  type StockBirth,
} from "@promptctl/candymotion";
import {
  assemblyWithStock,
  captureReception,
  offerStockToGrains,
  reception,
  type AssemblyFrame,
  type AssemblyInput,
  type Body,
  type BodyEdit,
  type BodyId,
  type GrainLayout,
  type StockHandoff,
  type StockDeparture,
  type loadRapier,
} from "@promptctl/candymotion/rapier";
import { constant, launch } from "./grain-seeds.js";
import { result } from "./result.js";

type Fork = Awaited<ReturnType<typeof loadRapier>>;
interface TrialOptions {
  readonly angle?: number;
  readonly position?: Point<"world">;
  readonly vx?: number;
  readonly spin?: number;
  readonly rows?: GrainRows;
  readonly kilograms?: number;
  readonly collected?: boolean;
}

interface MeasuredHandoff extends StockHandoff<symbol, symbol> {
  readonly counter: Reference<symbol, number>;
}
interface GrainScene {
  readonly world: ReturnType<typeof createTimedWorld<symbol>>;
  readonly rigid: Reference<symbol, AssemblyFrame, BodyEdit>;
  readonly loads: Receiving<symbol, AssemblyInput>;
  readonly grains: Reference<symbol, Flight, GrainEdit<symbol, Launch>>;
  readonly births: Receiving<symbol, Launch>;
  readonly pair: TransferEnd<symbol, GrainImpulse>;
  readonly credits: ComputedReceiving<symbol, StockBirth, Flight>;
  readonly departure: ComputedReceiving<symbol, StockDeparture, AssemblyFrame>;
  readonly peer: Reference<symbol, Flight, GrainEdit<symbol, Launch>>;
  readonly peerPair: TransferEnd<symbol, GrainImpulse>;
  readonly donor: BodyId;
  readonly sibling: BodyId;
  readonly ready: Reference<symbol, boolean>;
  readonly native: () => AssemblyFrame;
  readonly read: () => Flight;
  readonly arm: (
    axis?: GrainLayout["axis"],
    substitute?: boolean,
  ) => Outcome<MeasuredHandoff>;
}
interface ArmedHandoff extends GrainScene, MeasuredHandoff {}

const q100 = { unit: "simulation ms", value: 100 } as const;
const planar = { unit: "kg", value: 1 } as const;
const point = (x: number, y: number) => ({ frame: "world" as const, x, y });
const at = (number: number, x: number, y: number, vx: number): Launch => ({
  ...launch(number, vx),
  at: point(x, y),
});
const stockNames = [101, 102] as const;

export function grainScene(
  fork: Fork,
  {
    angle = -0.19983358681201935,
    position = point(26, -12),
    vx = 3,
    spin = 2,
    rows,
    kilograms = 1,
    collected = false,
  }: TrialOptions = {},
): GrainScene {
  const world = createTimedWorld(Symbol("measured grain transfer"), q100);
  const stockKey = Symbol("selected stock");
  const parcelKey = Symbol("incoming parcel");
  const siblingKey = Symbol("surviving sheet");
  const material = Symbol("sheet material");
  const m = (x: number, y: number): Point<typeof material> => ({
    frame: material,
    x,
    y,
  });
  const region = new Region(material, [[m(0, 0), m(2, 0), m(2, 1), m(0, 1)]]);
  const sheet = {
    id: stockKey,
    x: position.x,
    y: position.y,
    angle,
    sensor: true,
    shape: { kind: "plate", region, metresPerUnit: 1 },
    motion: { kind: "dynamic", density: 1, vx, spin },
  } satisfies Body;
  const sibling = {
    ...sheet,
    id: siblingKey,
    x: 7,
    y: 8,
    angle: 0.3,
    motion: { ...sheet.motion, vx: 1, spin: 0.2 },
  } satisfies Body;
  const box = (id: symbol, x: number, y: number, vx: number): Body => ({
    id,
    x,
    y,
    sensor: true,
    shape: { kind: "box", halfWidth: 0.25, halfHeight: 0.25 },
    motion: { kind: "dynamic", density: 4, vx },
  });
  const bodies = collected
    ? [box(parcelKey, -0.3, 0.125, 2), box(stockKey, 0.3, 0, 0), sibling]
    : [sheet, sibling];
  const grainScope: symbol = Symbol("stock grains");
  const peerScope: symbol = Symbol("resting grains");
  const [
    rigid,
    loads,
    receptions,
    ,
    departure,
    grains,
    births,
    pair,
    credits,
    peer,
    ,
    peerPair,
    ready,
  ] = result(
    world.edit(
      (d) =>
        [
          ...assemblyWithStock(d, fork, { gravity: { x: 0, y: 0 }, bodies }),
          ...stockedFlight(d, grainScope, constant(0), rows, {
            ...planar,
            value: kilograms,
          }),
          ...flight(d, peerScope, constant(0), undefined, planar),
          d.install({ id: Symbol("second grain route"), initial: true }),
        ] as const,
    ),
  );
  const native = () => result(world.read(rigid));
  const donor = native().member(stockKey)!;
  const surviving = native().member(siblingKey)!;
  if (collected) {
    const collect = reception({
      parcel: native().member(parcelKey)!,
      pickup: donor,
      action: { kind: "collect" },
    });
    result(
      world.edit((d) =>
        d.submit(
          receptions,
          "Off-centre collection",
          collect,
          captureReception,
        ),
      ),
    );
    result(world.time.advance(1));
    if (native().reception(collect)?.kind !== "collected")
      throw Error("expected actual off-centre collection");
  }
  result(
    world.edit((d) => {
      d.set(grains, { kind: "emit", grains: [at(90, 20, 9, 1)] });
      d.set(peer, { kind: "emit", grains: [at(0, 12, -2, 0)] });
    }),
  );
  const read = () => result(world.read(grains));

  function arm(
    axis: GrainLayout["axis"] = [1, 0],
    substitute = false,
  ): Outcome<MeasuredHandoff> {
    const offered = offerStockToGrains(
      world,
      { accepted: native(), id: donor, departure },
      { accepted: read(), credit: credits },
      { numbers: stockNames, axis },
      (d, offer) => {
        for (const side of [0, 1] as const)
          d.contribute(
            credits,
            {
              source: side === 0 ? "Left stock birth" : "Right stock birth",
              decide: () => "once",
            },
            (value: StockBirth) => value,
            ["offer", "ready"],
            { offer: offer(side), ready: accepted(ready) },
            (offer, active, interval) =>
              offer?.interval === interval && (side === 0 || active)
                ? offer
                : skipContribution,
            captureStockBirth,
          );
        if (substitute)
          d.contribute(
            births,
            {
              source: "Unrelated launch with reused number",
              decide: () => "once",
            },
            (number: number) => at(number, -50, -50, 0),
            ["offer", "ready"],
            { offer: offer(0), ready: accepted(ready) },
            (offer, active, interval) =>
              !active && offer?.interval === interval
                ? stockNames[1]
                : skipContribution,
            captureLaunch,
          );
      },
    );
    if (!offered.accepted) return offered;
    const { record, withdraw } = offered.result;
    const counted = world.edit((d) => {
      const kilograms = d.install({ id: Symbol("counted stock"), initial: 0 });
      const measurement = d.derive(
        kilograms,
        (value: number) => value,
        ["record"],
        {
          record: current(
            record,
            (record) =>
              record?.shares.reduce(
                (sum, share) => sum + share.mass.value,
                0,
              ) ?? 0,
          ),
        },
        (value) => value,
      );
      return [kilograms, measurement] as const;
    });
    const [counter, measurement] = result(counted);
    return {
      ...offered,
      revision: counted.revision,
      result: {
        record,
        counter,
        withdraw(draft) {
          withdraw(draft);
          return draft.withdraw(measurement);
        },
      },
    };
  }

  return {
    world,
    rigid,
    loads,
    grains,
    births,
    pair,
    credits,
    departure,
    peer,
    peerPair,
    donor,
    sibling: surviving,
    ready,
    native,
    read,
    arm,
  };
}

export function grainHandoff(fork: Fork, options?: TrialOptions): ArmedHandoff {
  const scene = grainScene(fork, options);
  const armed = scene.arm();
  if (!armed.accepted) {
    result(scene.world.dispose());
    throw ("error" in armed && armed.error) || Error(armed.cause);
  }
  return { ...scene, ...result(armed) };
}
