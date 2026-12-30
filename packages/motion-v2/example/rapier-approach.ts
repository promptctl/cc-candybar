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
import { aperture, leftShutter, rightShutter } from "./glasswing-shutters.js";
import { counted, nativeCost } from "./rapier-counters.js";
import { result } from "./result.js";

type Selection<R extends symbol> = ReadonlyArray<Obstacle<R>>;
interface ApertureReading<R extends symbol> {
  readonly shutters: Selection<R>;
  readonly coverage: FootprintCoverage<symbol>;
}

function apertureAt<W extends symbol, R extends symbol>(
  draft: Pick<Additions<W>, "admit">,
  footprint: Region<R>,
  shutters: Selection<R>,
  measured: () => void,
) {
  function sample(shutters: Selection<R>): ApertureReading<R> {
    const captured = Object.freeze(shutters.slice());
    measured();
    return Object.freeze({
      shutters: captured,
      coverage: footprintCoverage(footprint, captured),
    });
  }
  return draft.admit((): Location<ApertureReading<R>, Selection<R>> => {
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
  });
}

const force = 4;
export const approachSource = "Last shutter cleared";

export function approach(
  fork: Parameters<typeof counted>[0],
  unrelated = 0,
  holdFinal = true,
) {
  const world = createTimedWorld(Symbol("wing approach"), step);
  const geometry = aperture(Symbol("proposed wing footprint"), "ends");
  const [left, right] = geometry.obstacles;
  function initial() {
    return [left!, right!] as const;
  }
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
  let activeQueries = 0,
    otherQueries = 0,
    meterReads = 0,
    otherReads = 0,
    driveEvaluations = 0,
    deliveries = 0;
  const [active, other, state, port] = result(
    world.edit(
      (draft) =>
        [
          apertureAt(draft, geometry.footprint, initial(), () => {
            activeQueries++;
          }),
          apertureAt(draft, geometry.footprint, initial(), () => {
            otherQueries++;
          }),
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
      id: Symbol("accepted arrival permission"),
      initial: false,
    }),
  );
  for (let i = 0; i < unrelated; i++)
    result(world.install({ id: Symbol(), initial: i }));
  const meter = result(
    world.install({ id: Symbol("active blockage meter"), initial: 0 }),
  );
  const otherMeter = result(
    world.install({ id: Symbol("other blockage meter"), initial: 0 }),
  );
  const readFrame = () => result(world.read(state));
  const wingId = readFrame().member(wing.id)!;
  const peerId = readFrame().member(peer.id)!;

  result(
    world.edit((draft) => {
      draft.derive(
        meter,
        (coverage: FootprintCoverage<symbol>) => {
          meterReads++;
          return coverage.blockedArea();
        },
        ["reading"],
        {
          reading: accepted(active, (gate) => gate.coverage, Object.is),
        },
        (reading) => reading,
      );
      draft.derive(
        otherMeter,
        (coverage: FootprintCoverage<symbol>) => {
          otherReads++;
          return coverage.blockedArea();
        },
        ["reading"],
        {
          reading: accepted(other, (gate) => gate.coverage, Object.is),
        },
        (reading) => reading,
      );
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
          permitted: accepted(
            active,
            (gate) => gate.coverage.overlapping.length === 0,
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
      ) => reading.coverage.overlapping.length !== 0,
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
      activeQueries,
      otherQueries,
      meterReads,
      otherReads,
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
      draft.set(order, remaining.length === 0);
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
