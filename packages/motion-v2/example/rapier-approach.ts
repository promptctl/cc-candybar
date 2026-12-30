import {
  accepted,
  createTimedWorld,
  footprintCoverage,
  skipContribution,
  type Additions,
  type FootprintCoverage,
  type Location,
  type Obstacle,
  type Region,
} from "@promptctl/candymotion";
import {
  assembly,
  captureLoad,
  type Body,
  type BodyForce,
  type BodyImpulse,
} from "@promptctl/candymotion/rapier";
import { step } from "./drive.js";
import {
  aperture,
  leftShutter,
  permitsPassage,
  rectangle,
  rightShutter,
} from "./glasswing-shutters.js";
import { counted, nativeCost } from "./rapier-counters.js";
import { result } from "./result.js";

type Selection<R extends symbol> = ReadonlyArray<Obstacle<R>>;
interface ApertureReading<R extends symbol> {
  readonly shutters: Selection<R>;
  readonly coverage: FootprintCoverage<symbol>;
}
interface ApertureWork {
  queries: number;
  readings: number;
}

function apertureAt<W extends symbol, R extends symbol>(
  draft: Pick<Additions<W>, "admit" | "install" | "derive">,
  footprint: Region<R>,
  shutters: Selection<R>,
  work: ApertureWork,
) {
  function sample(shutters: Selection<R>): ApertureReading<R> {
    const captured = Object.freeze(shutters.slice());
    work.queries++;
    return Object.freeze({
      shutters: captured,
      coverage: footprintCoverage(footprint, captured),
    });
  }
  const opening = draft.admit(
    (): Location<ApertureReading<R>, Selection<R>> => {
      let current = sample(shutters);
      return {
        read: () => current,
        retain() {
          const reading = current;
          return () => reading;
        },
        prepare(next) {
          const reading = sample(next);
          return {
            read: () => reading,
            publish() {
              current = reading;
              return undefined;
            },
          };
        },
        retire: () => undefined,
      };
    },
  );
  const meter = draft.install({ id: Symbol("blockage meter"), initial: 0 });
  draft.derive(
    meter,
    (coverage: FootprintCoverage<symbol>) => {
      work.readings++;
      return coverage.blockedArea();
    },
    ["coverage"],
    { coverage: accepted(opening, (reading) => reading.coverage, Object.is) },
    (coverage) => coverage,
  );
  return [opening, meter] as const;
}

const force = 4;
export const approachSource = "Last shutter cleared";

export function approach(
  fork: Parameters<typeof counted>[0],
  { unrelated = 0, holdFinal = true, retainContact = false } = {},
) {
  const world = createTimedWorld(Symbol("wing approach"), step);
  const geometry = aperture(Symbol("proposed wing footprint"), "ends");
  const initial = geometry.obstacles.slice(0, 2);
  const selected = retainContact
    ? [
        ...initial,
        geometry.shutter(Symbol("Guide rail"), rectangle(3, 0.25, 3.5, 0.75)),
      ]
    : initial;
  const cost = nativeCost();
  const wing: Body = {
    id: Symbol("Wing"),
    x: 0,
    y: 0.5,
    shape: { kind: "box", halfWidth: 3, halfHeight: 0.5 },
    motion: { kind: "dynamic", density: 1 / 3 },
  };
  const peer: Body = {
    id: Symbol("Spare tile"),
    x: -1,
    y: -2,
    shape: { kind: "box", halfWidth: 0.5, halfHeight: 0.5 },
    motion: { kind: "dynamic", density: 1 },
  };
  const activeWork = { queries: 0, readings: 0 };
  const otherWork = { queries: 0, readings: 0 };
  let driveEvaluations = 0,
    deliveries = 0;
  const [active, meter, other, otherMeter, state, port] = result(
    world.edit(
      (draft) =>
        [
          ...apertureAt(draft, geometry.footprint, selected, activeWork),
          ...apertureAt(draft, geometry.footprint, initial, otherWork),
          ...assembly(
            draft,
            { ...fork, ...counted(fork, () => cost) },
            {
              gravity: { x: 0, y: 0 },
              bodies: [wing, peer],
            },
          ),
        ] as const,
    ),
  );
  const order = result(
    world.install({
      id: Symbol("right shutter opening"),
      initial: false,
    }),
  );
  for (let i = 0; i < unrelated; i++)
    result(world.install({ id: Symbol(), initial: i }));
  const readFrame = () => result(world.read(state));
  const wingId = readFrame().member(wing.id)!;
  const peerId = readFrame().member(peer.id)!;

  result(
    world.edit((draft) => {
      draft.contribute(
        port,
        { source: approachSource, decide: () => "once" },
        (amount: number): BodyForce => ({
          target: { id: wingId, accepts: "N" },
          at: { frame: { local: wingId }, x: 0, y: 0 },
          x: { unit: "N", value: amount },
          y: { unit: "N", value: 0 },
        }),
        ["permitted"],
        {
          permitted: accepted(active, (gate) =>
            permitsPassage(gate.coverage, "allow"),
          ),
        },
        (permitted) => {
          driveEvaluations++;
          return permitted ? force : skipContribution;
        },
        captureLoad,
      );
    }),
  );

  const needObstruction = [
    {
      role: "shutters",
      accepts: (
        reading: ApertureReading<typeof geometry.footprint.representation>,
      ) => !permitsPassage(reading.coverage, "allow"),
    },
  ] as const;
  let veto = holdFinal
    ? result(world.connect(needObstruction, { shutters: active }))
    : undefined;

  result(world.time.advance(100));
  const rested = cost.steps;
  const waiting = driveEvaluations;
  function advance(ticks = 1) {
    const elapsed = world.time.advance(ticks);
    for (const transfer of elapsed.transfers)
      if (transfer.source === approachSource) deliveries++;
    return elapsed;
  }
  function read() {
    const frame = readFrame();
    const remaining = result(world.read(active)).shutters;
    return {
      tick: world.time.tick.value,
      revision: world.revision,
      area: result(world.read(meter)),
      otherArea: result(world.read(otherMeter)),
      left: remaining.some(({ id }) => id === leftShutter),
      right: remaining.some(({ id }) => id === rightShutter),
      wing: frame.get(wingId)!,
      peer: frame.get(peerId)!,
      driveEvaluations: driveEvaluations - waiting,
      nativeSteps: cost.steps - rested,
      deliveries,
      activeQueries: activeWork.queries,
      otherQueries: otherWork.queries,
      meterReads: activeWork.readings,
      otherReads: otherWork.readings,
    };
  }
  function without(id: symbol) {
    return result(world.read(active)).shutters.filter(
      (shutter) => shutter.id !== id,
    );
  }
  function openRight() {
    const remaining = without(rightShutter);
    return world.edit((draft) => {
      draft.set(active, remaining);
      draft.set(order, true);
    });
  }
  return {
    world,
    state,
    active,
    order,
    cost,
    read,
    advance,
    openLeft: () => world.set(active, without(leftShutter)),
    openOther: () => world.set(other, []),
    kickPeer() {
      return world.edit((draft) =>
        draft.submit(
          port,
          "Spare tile",
          {
            target: { id: peerId, accepts: "N s" },
            at: { frame: { local: peerId }, x: 0, y: 0 },
            x: { unit: "N s", value: 1 },
            y: { unit: "N s", value: 0 },
          } satisfies BodyImpulse,
          captureLoad,
        ),
      );
    },
    openRight,
    retryRight() {
      if (veto) {
        result(world.withdraw(veto));
        veto = undefined;
      }
      return openRight();
    },
    dispose: () => world.dispose(),
  };
}
