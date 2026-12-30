import {
  accepted,
  skipContribution,
  type Advance,
} from "@promptctl/candymotion";
import {
  captureLoad,
  loadRapier,
  type AssemblyFrame,
  type BodyForce,
  type BodyId,
  type BodyImpulse,
  type Pose,
} from "@promptctl/candymotion/rapier";
import { ms } from "./drive.js";
import {
  beaconSteering,
  coil,
  signSteering,
  steerFrom,
  steering,
} from "./rapier-steering.js";
import { result } from "./result.js";

const fork = await loadRapier();
function same(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    throw Error(
      `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
}
function near(actual: number, expected: number) {
  if (Math.abs(actual - expected) > 1e-6)
    throw Error(`expected ${expected}, got ${actual}`);
}
function pose({ x, y, angle, vx, vy, spin, sleeping }: Pose<symbol>) {
  return [x, y, angle, vx, vy, spin, sleeping];
}
function livePair(trial: ReturnType<typeof steering>) {
  const reading = trial.read();
  const { sign, beacon, signMomentum, beaconMomentum } = reading;
  if (
    !sign ||
    !beacon ||
    signMomentum === undefined ||
    beaconMomentum === undefined
  )
    throw Error("expected two live steering pieces");
  return { ...reading, sign, beacon, signMomentum, beaconMomentum };
}
function snapshot(trial: ReturnType<typeof steering>) {
  const current = livePair(trial);
  return [
    pose(current.sign),
    pose(current.beacon),
    current.tick,
    current.signGoal,
    current.beaconGoal,
    current.receipts,
  ];
}
function impulse(id: BodyId, x: number): BodyImpulse {
  return {
    target: { id, accepts: "N s" },
    at: { frame: { local: id }, x: 0, y: 0 },
    x: { unit: "N s", value: x },
    y: { unit: "N s", value: 0 },
  };
}
function signedForce(
  outcome: Advance,
  source: string,
  id: BodyId,
  newtons: number,
) {
  const selected = outcome.transfers.filter(
    (transfer) => transfer.source === source,
  );
  same(selected.length, 1);
  const load = selected[0]!.amount as BodyForce;
  if (
    load.target.id !== id ||
    load.target.accepts !== "N" ||
    load.x.unit !== "N"
  )
    throw Error(
      "the continuous load reached the wrong member or had the wrong unit",
    );
  same([load.x.value, load.y.value], [newtons, 0]);
}

{
  const trial = steering(fork, "goals", { goals: [undefined, undefined] });
  const outline = (metres: number) =>
    Object.freeze({
      metres,
      get paint(): never {
        throw Error("steering read the outline's ink");
      },
    });
  const mark = result(
    trial.world.install(
      { id: Symbol("Authored mark"), initial: outline(2) },
      { exact: (data) => data },
    ),
  );
  result(
    trial.world.edit(
      (draft) =>
        [
          steerFrom(draft, trial.port, trial.beaconId, "Stencil mark", {
            position: accepted(
              trial.state,
              (frame) => frame.get(trial.beaconId)?.x,
            ),
            goal: accepted(mark, ({ metres }) => metres),
          }),
        ] as const,
    ),
  );
  const first = trial.advance();
  result(first);
  signedForce(first, "Stencil mark", trial.beaconId, 4);
  near(livePair(trial).beacon.x, 0.1125);
  result(trial.world.set(mark, outline(-2)));
  const second = trial.advance();
  result(second);
  signedForce(second, "Stencil mark", trial.beaconId, -4);
  same(
    second.transfers.map(({ source }) => source),
    ["Stencil mark"],
  );
  result(trial.dispose());
}

for (const swap of [false, true]) {
  const trial = steering(fork);
  const parked = trial.frame();
  const accepted = trial.read();
  const booking = result(trial.world.claimAt(trial.piece));
  if (
    !booking?.endpoints.some(
      ({ role, exclusive, endpoint }) =>
        role === "seat" && exclusive && endpoint === trial.firstSeat,
    ) ||
    result(trial.world.read(trial.piece)) !== trial.signId
  )
    throw Error("the sign does not use the actual reserved target");
  if (swap) result(trial.swapGoals());
  if (
    trial.frame() !== parked ||
    trial.cost.steps ||
    accepted.signMomentum !== 2 ||
    accepted.beaconMomentum !== 2
  )
    throw Error("a goal edit reset motion");
  const before = trial.read();
  same(
    [
      before.signGoal,
      before.beaconGoal,
      before.signMomentum,
      before.beaconMomentum,
    ],
    swap ? [-2, 2, 2, 2] : [2, -2, 2, 2],
  );
  const step = trial.advance();
  result(step);
  signedForce(step, signSteering, trial.signId, swap ? -4 : 4);
  signedForce(step, beaconSteering, trial.beaconId, swap ? 4 : -4);
  const next = livePair(trial);
  near(next.sign.x, swap ? 0.0875 : 0.1125);
  near(next.beacon.x, swap ? 0.1125 : 0.0875);
  near(next.signMomentum, swap ? 1.6 : 2.4);
  near(next.beaconMomentum, swap ? 2.4 : 1.6);
  same([next.steps, next.sign.spin, next.beacon.spin], [1, 0, 0]);
  const retained = trial.frame();
  result(trial.retireSignGoal());
  if (trial.frame() !== retained || result(trial.world.claimAt(trial.piece)))
    throw Error("retiring a goal changed the accepted physical state");
  const coast = trial.advance();
  result(coast);
  if (coast.transfers.some(({ source }) => source === signSteering))
    throw Error("the retired goal still applies a force");
  const after = livePair(trial);
  same(after.sign.vx, next.sign.vx);
  near(after.sign.x, next.sign.x + next.sign.vx / 10);
  result(trial.dispose());
}

{
  const trial = steering(fork, "goals", { goals: [undefined, undefined] });
  const before = trial.read();
  const queued = trial.world.edit((draft) => {
    draft.submit(trial.port, coil, impulse(trial.signId, 0.4), captureLoad);
    draft.submit(
      trial.port,
      "Reverse impulse",
      impulse(trial.beaconId, -0.4),
      captureLoad,
    );
  });
  result(queued);
  result(trial.advance());
  const after = livePair(trial);
  near(after.sign.x, 0.12);
  near(after.beacon.x, 0.08);
  near(after.signMomentum, 2.4);
  near(after.beaconMomentum, 1.6);
  same([before.steps, after.steps], [0, 1]);
  same(after.receipts, []);
  result(trial.dispose());
}

{
  const trial = steering(fork, "goals", { goals: [0.05, -2] });
  const alternate = steering(fork, "goals", { goals: [0.05, -2] });
  result(alternate.world.set(alternate.beaconTarget, { unit: "m", value: 2 }));
  signedForce(trial.advance(), signSteering, trial.signId, 4);
  result(alternate.advance());
  same(pose(livePair(trial).sign), pose(livePair(alternate).sign));
  if (livePair(trial).beacon.x === livePair(alternate).beacon.x)
    throw Error("the separate beacon did not decide its own force");
  signedForce(trial.advance(), signSteering, trial.signId, -4);
  same(trial.read().signGoal, 0.05);
  result(trial.dispose());
  result(alternate.dispose());
}

{
  const trial = steering(fork);
  const before = trial.frame();
  result(trial.moveBooking());
  const reservation = result(trial.world.claimAt(trial.piece));
  if (
    trial.frame() !== before ||
    !reservation?.endpoints.some(
      ({ role, endpoint }) => role === "seat" && endpoint === trial.secondSeat,
    )
  )
    throw Error(
      "the booking change did not retain the body and select the new seat",
    );
  same(trial.read().signGoal, -2);
  result(trial.world.set(trial.firstSeat, { unit: "m", value: 50 }));
  signedForce(trial.advance(), signSteering, trial.signId, -4);
  const accepted = trial.frame();
  const removal = trial.world.set(trial.state, {
    kind: "remove",
    id: trial.signId,
  });
  if (
    removal.accepted ||
    removal.cause !== "incompatible endpoint" ||
    trial.frame() !== accepted
  )
    throw Error("the live booking lost its required member");
  result(trial.retireSignGoal());
  result(trial.world.set(trial.state, { kind: "remove", id: trial.signId }));
  result(
    trial.world.set(trial.state, {
      kind: "add",
      body: {
        id: trial.signKey,
        x: 5,
        y: 0,
        shape: { kind: "box", halfWidth: 1, halfHeight: 0.5 },
        motion: { kind: "dynamic", density: 1 },
      },
    }),
  );
  const fresh = trial.frame().member(trial.signKey);
  if (!fresh || fresh === trial.signId || trial.frame().get(trial.signId))
    throw Error("reused description changed the historical body identity");
  const stale = trial.world.edit((draft) =>
    draft.submit(trial.port, "Stale", impulse(trial.signId, 1), captureLoad),
  );
  if (stale.accepted) throw Error("a command followed the former body name");
  result(trial.advance());
  same(trial.frame().get(fresh)?.vx, 0);
  const afterReuse = trial.read();
  same(
    [afterReuse.sign, afterReuse.signGoal, afterReuse.signMomentum],
    [undefined, undefined, undefined],
  );
  if (!afterReuse.beacon) throw Error("the other piece disappeared");
  result(trial.world.set(trial.state, { kind: "remove", id: trial.beaconId }));
  const afterRetirement = trial.read();
  same(
    [afterRetirement.beacon, afterRetirement.beaconMomentum],
    [undefined, undefined],
  );
  const continued = trial.advance();
  result(continued);
  same(continued.transfers, []);
  result(trial.dispose());
}

for (const unrelated of [0, 32, 64]) {
  const quiet = steering(fork, "goals", {
    goals: [0, undefined],
    speed: 0,
    unrelated,
  });
  result(quiet.advance(100));
  const resting = quiet.read();
  if (quiet.wake) throw Error("the unforced scene is still due");
  result(quiet.advance(36_000));
  const now = quiet.read();
  same(
    [now.steps, now.evaluations, now.receipts],
    [resting.steps, resting.evaluations, []],
  );
  const copied = {
    unit: "m" as const,
    value: 0,
    get paint(): never {
      throw Error("steering selected paint");
    },
  };
  result(quiet.world.set(quiet.firstSeat, copied));
  if (quiet.wake) throw Error("an equal physical goal requested work");
  result(
    quiet.world.edit((draft) =>
      draft.submit(
        quiet.port,
        "Peer strike",
        impulse(quiet.beaconId, 2),
        captureLoad,
      ),
    ),
  );
  const peer = quiet.advance();
  result(peer);
  const moved = livePair(quiet);
  same(
    [
      moved.sign.x,
      moved.sign.vx,
      moved.beacon.vx,
      moved.evaluations,
      moved.steps,
    ],
    [0, 0, 1, resting.evaluations, resting.steps + 1],
  );
  same(
    peer.transfers.map(({ source }) => source),
    ["Peer strike"],
  );
  result(quiet.dispose());

  const tried = steering(fork, "coil", { unrelated });
  const clean = steering(fork, "coil", { goals: [-2, undefined], unrelated });
  const start = tried.frame();
  const refused = tried.attemptCoil();
  if (
    refused.accepted ||
    refused.cause !== "incompatible endpoint" ||
    tried.frame() !== start
  )
    throw Error(
      "the real combined trial failed to retain the old accepted frame",
    );
  near(tried.attemptedX!, 0.11875);
  same(
    [
      tried.read().owed,
      tried.read().remainder,
      refused.completed,
      refused.transfers.length,
    ],
    [1, "5", 0, 0],
  );
  const beforeRetry = tried.read().steps;
  const retry = tried.correctGoalAndRetry();
  result(retry);
  result(clean.attemptCoil());
  result(clean.releaseFence());
  const accepted = livePair(tried);
  same(
    [
      accepted.steps - beforeRetry,
      accepted.owed,
      accepted.remainder,
      accepted.tick,
    ],
    [1, 0, "5", 1],
  );
  near(accepted.sign.x, 0.09375);
  near(accepted.signMomentum, 1.8);
  same(accepted.receipts, [
    { source: signSteering, newtons: -4 },
    { source: coil, newtons: 2 },
  ]);
  same(snapshot(tried), snapshot(clean));
  for (const branch of [tried, clean]) result(branch.elapse(ms(95)));
  same(snapshot(tried), snapshot(clean));
  const unavailable = tried.world.checkpoint({
    guarantee: "exact",
    version: "steering owner",
  });
  if (
    unavailable.accepted ||
    unavailable.cause !== "continuation unavailable" ||
    unavailable.target !== tried.port
  )
    throw Error("an exact checkpoint lost its unsupported numerical owner");
  result(tried.dispose());
  result(clean.dispose());
}

for (const stage of ["early", "late"] as const) {
  const trial = steering(fork);
  const clean = steering(fork);
  const refusal =
    stage === "early"
      ? result(
          trial.world.edit(
            (draft) =>
              [
                draft.contribute(
                  trial.port,
                  { source: "Early guard", decide: () => "once" },
                  (load: BodyForce) => load,
                  ["x"],
                  { x: accepted(trial.state, (f) => f.get(trial.signId)!.x) },
                  (x) => {
                    if (x > 0) throw Error("withhold the next input");
                    return skipContribution;
                  },
                  captureLoad,
                ),
              ] as const,
          ),
        )[0]
      : result(
          trial.world.connect(
            [
              {
                role: "slider",
                accepts: (reading: AssemblyFrame) =>
                  reading.get(trial.signId)!.x <= 0.23,
              },
            ] as const,
            { slider: trial.state },
          ),
        );
  const attempted = trial.elapse(ms(205));
  if (
    attempted.accepted ||
    attempted.completed !== 1 ||
    attempted.tick.value !== 1
  )
    throw Error("the refused second interval lost its accepted prefix");
  const prefix = trial.read();
  same(
    [prefix.owed, prefix.remainder, prefix.steps, attempted.transfers.length],
    [1, "5", stage === "early" ? 1 : 2, 2],
  );
  result(clean.advance());
  same(snapshot(trial), snapshot(clean));
  if (stage === "early") result(trial.world.withdraw(refusal));
  result(trial.setSignGoal(-2));
  result(clean.setSignGoal(-2));
  result(trial.elapse(ms(0)));
  result(clean.advance());
  same(snapshot(trial), snapshot(clean));
  if (stage === "late") result(trial.world.withdraw(refusal));
  result(trial.dispose());
  result(clean.dispose());
}

for (const publishFirst of [false, true]) {
  class FailingWorld extends fork.World {
    private steps = 0;
    override step(
      ...args: Parameters<InstanceType<typeof fork.World>["step"]>
    ) {
      if (++this.steps === 2)
        throw new WebAssembly.RuntimeError("lost second native step");
      return super.step(...args);
    }
  }
  const trial = steering({ ...fork, World: FailingWorld });
  const reference = steering(fork);
  const boundary = { unit: "simulation tick", value: 1 } as const;
  for (const branch of [trial, reference]) {
    if (publishFirst) result(branch.moveBooking());
    const seat = publishFirst ? branch.secondSeat : branch.firstSeat;
    result(
      branch.world.edit((draft) => {
        draft.at(boundary, "Move reserved seat", seat, () => ({
          unit: "m" as const,
          value: -1,
        }));
        draft.at(boundary, "Move free beacon", branch.beaconTarget, () => ({
          unit: "m" as const,
          value: 3,
        }));
      }),
    );
  }
  result(reference.elapse(ms(105)));
  same([reference.read().signGoal, reference.read().beaconGoal], [-1, 3]);
  if (publishFirst) result(trial.elapse(ms(100)));
  const declined = trial.elapse(ms(publishFirst ? 105 : 205));
  if (
    declined.accepted ||
    declined.cause !== "numerical fault" ||
    declined.completed !== (publishFirst ? 0 : 1)
  )
    throw Error("expected a terminal fault after one accepted tick");
  same(snapshot(trial), snapshot(reference));
  same(
    [trial.read().owed, trial.read().remainder, trial.read().steps],
    [1, "5", 2],
  );
  result(trial.dispose());
  result(reference.dispose());
}

const rates = ["normal", "slow", "switch"] as const;
const paced = rates.map((rate) => {
  const trial = steering(fork);
  result(trial.swapGoals());
  if (rate === "normal") result(trial.elapse(ms(100)));
  else {
    if (rate === "switch") result(trial.elapse(ms(40)));
    result(trial.setRate(0.045));
    const waiting = trial.elapse(ms(rate === "switch" ? 1333 : 2222));
    result(waiting);
    same(waiting.completed, 0);
    result(trial.elapse(ms(1)));
  }
  const sample = snapshot(trial);
  result(trial.dispose());
  return sample;
});
same(paced[0], paced[1]);
same(paced[0], paced[2]);
