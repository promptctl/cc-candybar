import {
  accepted,
  beginFront,
  bonded,
  connectedRoute,
  createTimedWorld,
  pointVelocity,
  regionId,
  skipContribution,
  worldPoint,
  type MaterialFront,
  type MeasuredBridge,
  type Quantity,
  type Step,
  type Tick,
} from "@promptctl/candymotion";
import {
  actuation,
  assembly,
  captureLoad,
  type Actuation,
  type AssemblyFrame,
  type Body,
  type BodyForce,
  type BodyImpulse,
  type loadRapier,
} from "@promptctl/candymotion/rapier";
import { ms, step } from "./drive.js";
import { result } from "./result.js";

export type FrontTrial = "fast" | "slow" | "edit-40" | "edit-90" | "interrupt";
const speed = (value: number): Quantity<"mm/s"> => ({ unit: "mm/s", value });
const mm = (value: number): Quantity<"mm"> => ({ unit: "mm", value });
const tick = (value: number): Tick => ({ unit: "simulation tick", value });
const elapsed = (at: number): Step => ({
  unit: "simulation ms",
  value: at * step.value,
});

interface ScheduledFront {
  readonly kind: "moving";
  readonly front: MaterialFront;
  readonly rate: Quantity<"mm/s">;
  readonly opening: Tick;
  readonly token: symbol;
}
interface InterruptedFront {
  readonly kind: "interrupted";
  readonly progress: Quantity<"mm">;
}
interface PressPlan {
  readonly stock: ReturnType<typeof bonded>;
  readonly front: ScheduledFront | InterruptedFront;
}

function schedule(
  front: MaterialFront,
  rate: Quantity<"mm/s">,
): ScheduledFront {
  const opening = front.due(step);
  if (!opening) throw RangeError("the opening requires a connected route");
  return Object.freeze({
    kind: "moving",
    front,
    rate,
    opening,
    token: Symbol("front appointment"),
  });
}

const releaseSource = "Cut reaches the stencil support";
const pickupTime = tick(15);

export function movingFront(
  fork: Awaited<ReturnType<typeof loadRapier>>,
  trial: FrontTrial,
  refuseOpening: boolean,
) {
  const world = createTimedWorld(Symbol("travelling cut"), step);
  const [a, b, c, d, coatA, coatB] = [
    regionId(),
    regionId(),
    regionId(),
    regionId(),
    regionId(),
    regionId(),
  ] as const;
  const middle = Symbol("U base");
  const bridges = [
    { key: Symbol("First wall"), a, b, length: mm(4.5) },
    { key: middle, a: b, b: c, length: mm(1) },
    { key: Symbol("Last wall"), a: c, b: d, length: mm(4.5) },
    { key: Symbol("Coating branch"), a: coatA, b: coatB, length: mm(6) },
  ] as const;
  const lengths = new Map<symbol, Quantity<"mm">>(
    bridges.map(({ key, length }) => [key, length]),
  );
  const stock = bonded([a, b, c, d, coatA, coatB], bridges);
  const interruption = stock.bonds.find(({ key }) => key === middle)!.id;

  function remaining(value: PressPlan["stock"]): MeasuredBridge[] {
    return value.bonds.map(({ a, b, key }) => ({
      a,
      b,
      length: lengths.get(key)!,
    }));
  }
  const route = connectedRoute(a, d, remaining(stock));
  const coating = connectedRoute(coatA, coatB, remaining(stock));
  const coatFront = beginFront(coating, elapsed(0), speed(50));
  const coatTime = coatFront.due(step)!;
  const initialRate = speed(trial === "slow" ? 50 : 100);
  const initial = schedule(
    beginFront(route, elapsed(0), initialRate),
    initialRate,
  );

  const support = Symbol("Support");
  const stencil = Symbol("Stencil");
  const neighbour = Symbol("Neighbour");
  const holding = Symbol("Stencil mount");
  const holdingOther = Symbol("Neighbour mount");
  function carried(id: symbol, x: number): Body {
    return {
      id,
      x,
      y: 0,
      sensor: true,
      shape: { kind: "box", halfWidth: 0.05, halfHeight: 0.05 },
      motion: { kind: "dynamic", density: 100, vx: 12 },
    };
  }
  const [state, loads] = result(
    world.edit((draft) =>
      assembly(draft, fork, {
        gravity: { x: 0, y: 0 },
        bodies: [
          carried(support, 0),
          carried(stencil, 0.1),
          carried(neighbour, -0.12),
        ],
      }),
    ),
  );
  const frame = () => result(world.read(state));
  const supportId = frame().member(support)!;
  const stencilId = frame().member(stencil)!;
  const neighbourId = frame().member(neighbour)!;
  const supportMark = { frame: { local: supportId }, x: 0, y: 0 };
  const stencilMark = { frame: { local: stencilId }, x: -0.05, y: 0 };
  result(
    world.set(state, {
      kind: "fasten",
      key: holding,
      a: { ...supportMark, x: 0.05 },
      b: stencilMark,
      angle: 0,
      contacts: false,
    }),
  );
  result(
    world.set(state, {
      kind: "fasten",
      key: holdingOther,
      a: { ...supportMark, x: -0.05 },
      b: { frame: { local: neighbourId }, x: 0.07, y: 0 },
      angle: 0,
      contacts: false,
    }),
  );
  const attachment = frame().connection(holding)!;
  const noImpulse: BodyForce = {
    target: { id: stencilId, accepts: "N" },
    at: stencilMark,
    x: { unit: "N", value: 0 },
    y: { unit: "N", value: 0 },
  };
  const release = actuation(noImpulse, attachment);
  const plan = result(
    world.install<PressPlan>(
      {
        id: Symbol("Front and material route"),
        initial: Object.freeze({ stock, front: initial }),
      },
      (value) => value,
    ),
  );
  const armed = result(
    world.install<symbol | undefined>({
      id: Symbol("Prepared appointment"),
      initial: undefined,
    }),
  );
  const prepareTick = (scheduled: ScheduledFront) =>
    tick(scheduled.opening.value - 1);
  const [oldArm] = result(
    world.edit(
      (draft) =>
        [
          draft.at(
            prepareTick(initial),
            "Prepare stencil opening",
            armed,
            () => initial.token,
          ),
          draft.emitAt(coatTime, "Independent coating", "coating"),
          draft.emitAt(pickupTime, "Independent pickup passes", "pickup"),
          draft.contribute(
            loads,
            { source: releaseSource, decide: () => "once" },
            (command: Actuation) => command,
            [0, 1],
            [
              accepted(plan, ({ front }) =>
                front.kind === "moving" ? front.token : undefined,
              ),
              accepted(armed),
            ],
            (chosen, prepared) =>
              chosen !== undefined && chosen === prepared
                ? release
                : skipContribution,
            captureLoad,
          ),
        ] as const,
    ),
  );
  let arm: typeof oldArm | undefined = oldArm;
  const mounted = [
    {
      role: "mount",
      accepts: (proposed: AssemblyFrame) => !!proposed.connection(holding),
    },
  ] as const;
  let veto = refuseOpening
    ? result(world.connect(mounted, { mount: state }))
    : undefined;
  const changeTick =
    trial === "edit-90"
      ? 9
      : trial === "edit-40" || trial === "interrupt"
        ? 4
        : undefined;
  let retimed = false;
  let openedAt: number | undefined;
  let coatedAt: number | undefined;
  let pickupAt: number | undefined;
  let releaseCount = 0;

  function applyRateEdit() {
    const acceptedPlan = result(world.read(plan));
    const now = world.time.tick.value;
    const before = acceptedPlan.front;
    if (before.kind !== "moving")
      throw RangeError("the front has already stopped");
    const afterStock =
      trial === "interrupt"
        ? acceptedPlan.stock.without(interruption)
        : acceptedPlan.stock;
    const next: PressPlan["front"] =
      afterStock !== acceptedPlan.stock &&
      connectedRoute(a, d, remaining(afterStock)).length === undefined
        ? { kind: "interrupted", progress: before.front.progress(elapsed(now)) }
        : schedule(before.front.retime(elapsed(now), speed(50)), speed(50));

    // [LAW:no-ambient-temporal-coupling] The new token replaces both a future
    // appointment and a preparation that has already reached the receiver.
    const [nextArm] = result(
      world.edit((draft) => {
        if (arm && now < prepareTick(before).value) draft.withdraw(arm);
        draft.set(
          plan,
          Object.freeze({ stock: afterStock, front: Object.freeze(next) }),
        );
        return next.kind === "moving"
          ? ([
              draft.at(
                prepareTick(next),
                "Prepare revised opening",
                armed,
                () => next.token,
              ),
            ] as const)
          : ([] as const);
      }),
    );
    arm = nextArm;
    retimed = true;
  }

  function record(report: ReturnType<typeof world.time.elapse>) {
    for (const transfer of report.transfers) {
      if (transfer.source !== releaseSource) continue;
      releaseCount++;
      openedAt = elapsed(transfer.interval.end.value).value;
    }
    for (const notice of report.occurrences) {
      if (notice.payload === "coating")
        coatedAt = elapsed(notice.tick.value).value;
      if (notice.payload === "pickup")
        pickupAt = elapsed(notice.tick.value).value;
    }
    return report;
  }

  function advance(nextEvent = false) {
    const now = world.time.tick.value;
    const { front } = result(world.read(plan));
    const candidates = [
      !retimed ? changeTick : undefined,
      front.kind === "moving" ? front.opening.value : undefined,
      coatTime.value,
      pickupTime.value,
    ];
    const next = Math.min(
      ...candidates.filter(
        (value): value is number => value !== undefined && value > now,
      ),
    );
    const count = nextEvent && Number.isFinite(next) ? next - now : 1;
    const report = record(world.time.elapse(ms(count * step.value)));
    if (!retimed && report.tick.value === changeTick) applyRateEdit();
    return report;
  }

  function retry() {
    if (!veto || !world.time.backlog)
      throw RangeError("the retry requires a refused opening");
    result(world.withdraw(veto));
    veto = undefined;
    return record(world.time.elapse(ms(0)));
  }

  function strike() {
    if (frame().connection(holding))
      throw RangeError("open the stencil before striking the support");
    const input: BodyImpulse = {
      target: { id: supportId, accepts: "N s" },
      at: supportMark,
      x: { unit: "N s", value: 2 },
      y: { unit: "N s", value: 0 },
    };
    result(
      world.edit((draft) =>
        draft.submit(loads, "Strike support", input, captureLoad),
      ),
    );
    return advance();
  }

  function read() {
    const scene = frame();
    const { front } = result(world.read(plan));
    const stencilPose = scene.get(stencilId)!;
    const current = world.time.tick.value;
    return {
      time: elapsed(current).value,
      revision: world.revision,
      backlog: world.time.backlog,
      canRetry: !!veto && world.time.backlog > 0,
      openedAt,
      coatedAt,
      pickupAt,
      releaseCount,
      mounted: !!scene.connection(holding),
      neighbourMounted: !!scene.connection(holdingOther),
      stencil: stencilPose,
      support: scene.get(supportId)!,
      neighbour: scene.get(neighbourId)!,
      mark: worldPoint(stencilPose, stencilMark),
      markSpeed: pointVelocity(stencilPose, stencilMark).xPerSecond,
      progress:
        front.kind === "moving"
          ? front.front.progress(elapsed(current)).value
          : front.progress.value,
      interrupted: front.kind === "interrupted",
      opening:
        front.kind === "moving"
          ? elapsed(front.opening.value).value
          : undefined,
      rate: front.kind === "moving" ? front.rate.value : undefined,
      prepared:
        front.kind === "moving" &&
        result(world.read(armed)) === front.token &&
        openedAt === undefined,
    };
  }
  return { advance, retry, strike, read, dispose: () => world.dispose() };
}
