import {
  accepted,
  claim,
  createTimedWorld,
  skipContribution,
  type Advance,
  type Elapsed,
  type InputAt,
  type Lifetime,
  type Receiving,
  type TimedEdit,
} from "@promptctl/candymotion";
import {
  assembly,
  captureLoad,
  type AssemblyFrame,
  type AssemblyInput,
  type Body,
  type BodyForce,
  type BodyId,
} from "@promptctl/candymotion/rapier";
import { ms } from "./drive.js";
import { counted, nativeCost } from "./rapier-counters.js";
import { result } from "./result.js";

const mass = 2;
const step = { unit: "simulation ms", value: 100 } as const;
const stage = Symbol("Glasswing steering");
export const signSteering = "Reserved steering";
export const beaconSteering = "Beacon steering";
export const coil = "Coil";
type Goal = number | undefined;
interface GoalReading {
  readonly unit: "m";
  readonly value: Goal;
}
const markGoal = (value: Goal): GoalReading => ({ unit: "m", value });

function captureGoal({ unit, value }: GoalReading): GoalReading {
  if (unit !== "m" || (value !== undefined && !Number.isFinite(value)))
    throw Error("Expected a finite goal in metres");
  return Object.freeze({ unit, value });
}

function load(id: BodyId, x: number): BodyForce {
  return {
    target: { id, accepts: "N" },
    at: { frame: { local: id }, x: 0, y: 0 },
    x: { unit: "N", value: x },
    y: { unit: "N", value: 0 },
  };
}

function forceToward(position: Goal, goal: Goal) {
  if (position === undefined || goal === undefined || position === goal)
    return undefined;
  return goal > position ? 4 : -4;
}

export function steerFrom<W extends symbol>(
  draft: Pick<TimedEdit<W>, "contribute">,
  port: Receiving<W, AssemblyInput>,
  id: BodyId,
  source: string,
  inputs: {
    position: InputAt<W, Goal, "accepted">;
    goal: InputAt<W, Goal, "accepted">;
  },
  choose = forceToward,
) {
  return draft.contribute(
    port,
    { source, decide: () => "repeat" },
    (amount: number) => load(id, amount),
    ["position", "goal"],
    inputs,
    (position, goal) => choose(position, goal) ?? skipContribution,
    captureLoad,
  );
}

export function steering(
  fork: Parameters<typeof counted>[0],
  mode: "goals" | "coil" = "goals",
  {
    goals = [2, mode === "goals" ? -2 : undefined],
    speed = 1,
    unrelated = 0,
  }: { goals?: readonly [Goal, Goal]; speed?: number; unrelated?: number } = {},
) {
  const world = createTimedWorld(stage, step);
  const cost = nativeCost();
  function slider(name: string, y: number): Body {
    return {
      id: Symbol(name),
      x: 0,
      y,
      shape: { kind: "box", halfWidth: 1, halfHeight: 0.5 },
      motion: { kind: "dynamic", density: 1, vx: speed },
    };
  }

  const sign = slider("Reserved sign", 0);
  const beacon = slider("Free beacon tile", 3);
  const [state, port] = result(
    world.edit((draft) =>
      assembly(
        draft,
        { ...fork, ...counted(fork, () => cost) },
        {
          gravity: { x: 0, y: 0 },
          bodies: [sign, beacon],
        },
      ),
    ),
  );
  const frame = () => result(world.read(state));
  const signId = frame().member(sign.id)!;
  const beaconId = frame().member(beacon.id)!;

  const [piece, firstSeat, secondSeat, beaconTarget] = result(
    world.edit(
      (draft) =>
        [
          draft.slot({ id: Symbol("Sign member"), initial: signId }),
          draft.slot<GoalReading>(
            { id: Symbol("First seat"), initial: markGoal(goals[0]) },
            captureGoal,
          ),
          draft.slot<GoalReading>(
            { id: Symbol("Second seat"), initial: markGoal(-2) },
            captureGoal,
          ),
          draft.install<GoalReading>(
            { id: Symbol("Free beacon"), initial: markGoal(goals[1]) },
            captureGoal,
          ),
        ] as const,
    ),
  );
  for (let i = 0; i < unrelated; i++)
    result(world.install({ id: Symbol(), initial: i }));
  let signEvaluations = 0,
    beaconEvaluations = 0;
  type Draft = Pick<TimedEdit<typeof stage>, "connect" | "contribute">;
  type Target = typeof firstSeat | typeof beaconTarget;

  function drive(
    draft: Pick<Draft, "contribute">,
    id: BodyId,
    target: Target,
    source: string,
    evaluated: () => void,
  ) {
    return steerFrom(
      draft,
      port,
      id,
      source,
      {
        position: accepted(state, (reading) => reading.get(id)?.x),
        goal: accepted(target, (reading) => reading.value),
      },
      (position, goal) => {
        evaluated();
        return forceToward(position, goal);
      },
    );
  }

  function declareSign(draft: Draft, seat: typeof firstSeat) {
    const booking = draft.connect(
      [
        { ...claim("piece"), accepts: (id: BodyId) => id === signId },
        claim("seat"),
        {
          role: "assembly",
          accepts: (reading: AssemblyFrame) =>
            reading.get(signId) !== undefined,
        },
      ] as const,
      { piece, seat, assembly: state },
    );
    const motor = drive(draft, signId, seat, signSteering, () => {
      signEvaluations++;
    });
    return [booking, motor] as const;
  }

  const [booking, motor] = result(
    world.edit((draft) => {
      const signUse = declareSign(draft, firstSeat);
      drive(draft, beaconId, beaconTarget, beaconSteering, () => {
        beaconEvaluations++;
      });
      return signUse;
    }),
  );
  let signUse: { booking: typeof booking; motor: typeof motor } | undefined = {
    booking,
    motor,
  };
  let publishedSeat: typeof firstSeat | undefined = firstSeat;
  function chosenSeat() {
    const reservation = world.claimAt(piece);
    if (!reservation.accepted) {
      if (reservation.cause === "inactive reference") publishedSeat = undefined;
      return undefined;
    }
    const seat = reservation.result?.endpoints.find(
      (end) => end.role === "seat" && end.exclusive,
    )?.endpoint;
    publishedSeat = [firstSeat, secondSeat].find(
      (candidate) => candidate === seat,
    );
    return publishedSeat;
  }
  const inactive = (target: object) =>
    ({
      accepted: false,
      cause: "inactive reference",
      target,
      revision: world.revision,
    }) as const;

  let fence: Lifetime<typeof stage> | undefined;
  let attemptedX: number | undefined;
  if (mode === "coil") {
    [fence] = result(
      world.edit((draft) => {
        draft.submit(port, coil, load(signId, 2), captureLoad);
        return [
          draft.connect(
            [
              {
                role: "slider",
                accepts(reading: AssemblyFrame) {
                  attemptedX = reading.get(signId)?.x;
                  return attemptedX !== undefined && attemptedX <= 0.11;
                },
              },
            ] as const,
            { slider: state },
          ),
        ] as const;
      }),
    );
  }

  // A late fault can stop reads after an earlier interval already committed.
  let publishedFrame = frame();
  const motion = result(
    world.watch(
      [accepted(state, (current) => current, Object.is)],
      (current) => current,
      ({ result: acceptedFrame }) => {
        publishedFrame = acceptedFrame;
      },
    ),
  );
  // A goal may publish at a deadline between two native intervals.
  const publishedGoals = new Map<Target, Goal>();
  const goalWatches = [firstSeat, secondSeat, beaconTarget].map((target) =>
    result(
      world.watch(
        [accepted(target, (reading) => reading.value)],
        (goal) => goal,
        ({ result: goal }) => {
          publishedGoals.set(target, goal);
        },
      ),
    ),
  );
  function readGoals() {
    chosenSeat();
    const beacon = world.read(beaconTarget);
    if (!beacon.accepted && beacon.cause === "inactive reference")
      publishedGoals.delete(beaconTarget);
    return {
      signGoal: publishedSeat && publishedGoals.get(publishedSeat),
      beaconGoal: publishedGoals.get(beaconTarget),
    };
  }

  let receipts: readonly { source: string; newtons: number }[] = [];
  function account(advance: () => Advance) {
    readGoals();
    const outcome = advance();
    if (!outcome.completed) return outcome;
    receipts = outcome.transfers.flatMap((transfer) => {
      if (transfer.kind !== "contribution" || transfer.to !== port) return [];
      const applied = transfer.amount as AssemblyInput;
      if (
        !("target" in applied) ||
        applied.target.accepts !== "N" ||
        applied.x.unit !== "N"
      )
        return [];
      return [{ source: transfer.source, newtons: applied.x.value }];
    });
    return outcome;
  }
  function elapse(elapsed: Elapsed = ms(0)) {
    return account(() => world.time.elapse(elapsed));
  }
  function setSignGoal(goal: Goal) {
    const seat = chosenSeat();
    return seat ? world.set(seat, markGoal(goal)) : inactive(piece);
  }
  function releaseFence() {
    if (!fence) return inactive(state);
    const released = world.withdraw(fence);
    if (released.accepted) fence = undefined;
    return released;
  }

  return {
    world,
    state,
    port,
    time: world.time,
    get wake() {
      return world.time.wake;
    },
    frame,
    signKey: sign.id,
    signId,
    beaconId,
    piece,
    firstSeat,
    secondSeat,
    beaconTarget,
    cost,
    get attemptedX() {
      return attemptedX;
    },
    read() {
      const sign = publishedFrame.get(signId);
      const beacon = publishedFrame.get(beaconId);
      return {
        tick: world.time.tick.value,
        revision: world.revision,
        sign,
        beacon,
        ...readGoals(),
        signMomentum: sign && mass * sign.vx,
        beaconMomentum: beacon && mass * beacon.vx,
        steps: cost.steps,
        evaluations: [signEvaluations, beaconEvaluations] as const,
        owed: world.time.backlog,
        remainder: world.time.remainder.decimal,
        rate: world.time.rate,
        receipts,
      };
    },
    elapse,
    advance(ticks = 1) {
      return account(() => world.time.advance(ticks));
    },
    setRate(rate: number, elapsed: Elapsed = ms(0)) {
      return account(() => world.time.setRate(rate, elapsed));
    },
    swapGoals() {
      const seat = chosenSeat();
      if (!seat) return inactive(piece);
      const a = result(world.read(seat));
      const b = result(world.read(beaconTarget));
      return world.edit((draft) => {
        draft.set(seat, b);
        draft.set(beaconTarget, a);
      });
    },
    setSignGoal,
    moveBooking() {
      const before = chosenSeat();
      const old = signUse;
      if (!before || !old) return inactive(piece);
      const after = before === firstSeat ? secondSeat : firstSeat;
      const edited = world.edit((draft) => {
        draft.withdraw(old.booking);
        draft.withdraw(old.motor);
        return declareSign(draft, after);
      });
      if (edited.accepted) {
        signUse = { booking: edited.result[0], motor: edited.result[1] };
        chosenSeat();
      }
      return edited;
    },
    retireSignGoal() {
      const seat = chosenSeat();
      const old = signUse;
      if (!seat || !old) return inactive(piece);
      const edited = world.edit((draft) => {
        draft.withdraw(old.motor);
        draft.withdraw(old.booking);
        draft.withdraw(seat);
      });
      if (edited.accepted) {
        signUse = undefined;
        chosenSeat();
      }
      return edited;
    },
    attemptCoil() {
      return elapse(ms(105 / world.time.rate));
    },
    correctGoalAndRetry() {
      const edited = setSignGoal(-2);
      if (!edited.accepted) return edited;
      const accepted = elapse(ms(0));
      if (accepted.accepted && accepted.completed) releaseFence();
      return accepted;
    },
    releaseFence,
    dispose() {
      motion.unsubscribe();
      for (const watch of goalWatches) watch.unsubscribe();
      return world.dispose();
    },
  };
}
