import {
  createTimedWorld,
  worldPoint,
  type Step,
} from "@promptctl/candymotion";
import {
  assemblyWithReception,
  bodyPointVelocity,
  captureLoad,
  captureReception,
  reception,
  type AssemblyFrame,
  type InertialBox,
  type BodyImpulse,
  type loadRapier,
} from "@promptctl/candymotion/rapier";
import { ms } from "./drive.js";
import { result } from "./result.js";

export type CollectionTrial = "offset" | "early" | "retry" | "outlet";
export type StrikePoint = "centre" | "mark";
export const collectorShape = {
  kind: "box",
  halfWidth: 0.05,
  halfHeight: 0.25,
} as const;
const step: Step = { unit: "simulation ms", value: 100 };

export function parcelCollection(
  fork: Awaited<ReturnType<typeof loadRapier>>,
  trial: CollectionTrial,
) {
  const world = createTimedWorld(Symbol("parcel collection"), step);
  const parcel = Symbol("Parcel");
  const keeper = Symbol("Collector");
  function body(id: symbol, x: number, y: number, vx: number): InertialBox {
    return {
      id,
      x,
      y,
      shape: collectorShape,
      sensor: true,
      motion: {
        kind: "dynamic with mass",
        massProperties: { mass: 1, inertia: 0.25 },
        vx,
      },
    };
  }
  const [state, loads, receptions] = result(
    world.edit((draft) =>
      assemblyWithReception(draft, fork, {
        gravity: { x: 0, y: 0 },
        solverIterations: 4,
        bodies: [
          body(parcel, trial === "early" ? -0.2 : -0.3, 0.2, 2),
          body(keeper, 0, 0, 0),
        ],
      }),
    ),
  );
  const frame = () => result(world.read(state));
  const donorId = frame().member(parcel)!;
  const keeperId = frame().member(keeper)!;
  const mark = { frame: { local: keeperId }, x: 0, y: 0 };
  const request = reception({
    parcel: donorId,
    pickup: keeperId,
    action: trial === "outlet" ? { kind: "outlet" } : { kind: "collect" },
  });
  result(
    world.edit((draft) =>
      draft.submit(receptions, "Route parcel", request, captureReception),
    ),
  );
  const holdDonor = [
    {
      role: "donor",
      accepts: (proposed: AssemblyFrame) => !!proposed.get(donorId),
    },
  ] as const;
  let hold =
    trial === "retry"
      ? result(world.connect(holdDonor, { donor: state }))
      : undefined;
  let received: ReturnType<ReturnType<typeof frame>["reception"]>;
  let strikeAt: StrikePoint | undefined;

  function receive() {
    const report = world.time.elapse(ms(world.time.backlog ? 0 : step.value));
    if (report.accepted) received = frame().reception(request) ?? received;
    return report;
  }

  function retry() {
    if (!hold || !world.time.backlog)
      throw RangeError("the retry requires a refused collection");
    result(world.withdraw(hold));
    hold = undefined;
    return receive();
  }

  // [LAW:one-source-of-truth] Place the applied impulse from the accepted
  // frame on each shot, including after a remainder has turned the mark.
  function strike(which: StrikePoint) {
    if (strikeAt || received?.kind !== "collected")
      throw RangeError("a collected parcel is required before a strike");
    const pose = frame().get(keeperId)!;
    const at = worldPoint(pose, which === "centre" ? pose.mass!.centre : mark);
    const edit = world.edit((draft) =>
      draft.submit(
        loads,
        "Strike collector",
        {
          target: { id: keeperId, accepts: "N s" },
          at,
          x: { unit: "N s", value: 2 },
          y: { unit: "N s", value: 0 },
        } satisfies BodyImpulse,
        captureLoad,
      ),
    );
    if (!edit.accepted) return edit;
    strikeAt = which;
    return receive();
  }

  function read() {
    const current = frame();
    const collector = current.get(keeperId)!;
    const mass = collector.mass!;
    return {
      collector,
      mass,
      centre: worldPoint(collector, mass.centre),
      mark: worldPoint(collector, mark),
      markSpeed: bodyPointVelocity(collector, mark),
      parcel: current.get(donorId),
      received,
      tick: world.time.tick.value,
      revision: world.revision,
      backlog: world.time.backlog,
      canRetry: !!hold && world.time.backlog > 0,
      strikeAt,
    };
  }
  return { receive, retry, strike, read, dispose: () => world.dispose() };
}
